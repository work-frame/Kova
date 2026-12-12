/** Gate G6 (docs/checkout-and-orders.md): BIGINT money columns and safe number handling. */
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db, pool } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { koboFromDb } from '../src/shared/money.js';
import { app, authed, closeConnections, login, makeUser, resetDatabase } from './helpers.js';
import { makeCategory, makeProduct, makeRates, makeStore } from './fixtures.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

/** The approved audit: every money value in kobo (section 11 of the design). */
const MONEY_COLUMNS: [string, string][] = [
  ['product_variants', 'price_kobo'], ['product_variants', 'compare_at_kobo'], ['products', 'min_price_kobo'],
  ['cart_items', 'price_seen_kobo'], ['shipping_rates', 'price_kobo'], ['shipping_rates', 'free_over_kobo'],
  ['coupons', 'value'], ['coupons', 'min_subtotal_kobo'], ['coupon_redemptions', 'discount_kobo'],
  ['orders', 'subtotal_kobo'], ['orders', 'discount_kobo'], ['orders', 'shipping_kobo'], ['orders', 'vat_kobo'],
  ['orders', 'total_kobo'], ['seller_orders', 'subtotal_kobo'], ['seller_orders', 'commission_kobo'],
  ['order_items', 'unit_price_kobo'], ['order_items', 'line_total_kobo'], ['payments', 'amount_kobo'],
];
const ABOVE_INT32_KOBO = 3_000_000_000; // ₦30,000,000: above the old 32-bit limit of ₦21,474,836.47

describe('schema', () => {
  it('stores every audited money column as BIGINT', async () => {
    const { rows } = await pool.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public'`);
    const type = new Map(rows.map((r) => [`${r.table_name}.${r.column_name}`, r.data_type]));
    for (const [table, column] of MONEY_COLUMNS) expect(type.get(`${table}.${column}`), `${table}.${column}`).toBe('bigint');
    // and nothing named *_kobo was missed
    const narrow = rows.filter((r) => r.column_name.endsWith('_kobo') && r.data_type !== 'bigint');
    expect(narrow).toEqual([]);
  });

  it('keeps non-money columns as integer (rates, quantities, counts)', async () => {
    const { rows } = await pool.query<{ k: string; data_type: string }>(
      `SELECT table_name || '.' || column_name AS k, data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND (column_name LIKE '%\\_bps' OR column_name IN ('quantity', 'stock', 'max_uses', 'used_count', 'sales_count'))`);
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) expect(r.data_type, r.k).toBe('integer');
  });

  it('keeps the money CHECK constraints working on large values', async () => {
    const { store } = await makeStore('Big Store');
    const cat = await makeCategory();
    const { variants } = await makeProduct(store.id, cat.id, 'gold-watch', [{ price: 30_000_000 }]);
    await expect(db.update(s.productVariants).set({ priceKobo: 0 }).where(eq(s.productVariants.id, variants[0].id))).rejects.toThrow();
    const buyer = await makeUser();
    const order = {
      orderNumber: 'KV-BIG', userId: buyer.id, idempotencyKey: 'big', shipFirstName: 'A', shipLastName: 'O', shipPhone: '+234',
      shipEmail: 'a@t.ng', shipAddressLine1: 'x', shipCity: 'Ikeja', shipState: 'Lagos', shipCountry: 'Nigeria',
      shippingRateCode: 'standard', shippingRateName: 'Standard', vatRateBps: 750, reservedUntil: new Date(),
      subtotalKobo: 30_000_000_000, discountKobo: 0, shippingKobo: 500_000, vatKobo: 2_250_000_000,
    };
    // total doesn't add up: refused even with values far above the old limit
    await expect(db.insert(s.orders).values({ ...order, totalKobo: 1 })).rejects.toThrow();
  });
});

describe('reading and writing large values', () => {
  it('round-trips an order above ₦21.4 million exactly', async () => {
    const buyer = await makeUser();
    const total = 30_000_000_000 + 500_000 + 2_250_000_000; // ₦322,505,000
    const [row] = await db.insert(s.orders).values({
      orderNumber: 'KV-BIG', userId: buyer.id, idempotencyKey: 'big', shipFirstName: 'A', shipLastName: 'O', shipPhone: '+234',
      shipEmail: 'a@t.ng', shipAddressLine1: 'x', shipCity: 'Ikeja', shipState: 'Lagos', shipCountry: 'Nigeria',
      shippingRateCode: 'standard', shippingRateName: 'Standard', vatRateBps: 750, reservedUntil: new Date(),
      subtotalKobo: 30_000_000_000, discountKobo: 0, shippingKobo: 500_000, vatKobo: 2_250_000_000, totalKobo: total,
    }).returning();
    const [back] = await db.select().from(s.orders).where(eq(s.orders.id, row.id));
    expect(back.totalKobo).toBe(32_250_500_000);
    expect(typeof back.totalKobo).toBe('number');
    const { rows } = await pool.query(`SELECT total_kobo, total_kobo * 2 AS doubled FROM orders WHERE id = $1`, [row.id]);
    expect(rows[0]).toEqual({ total_kobo: 32_250_500_000, doubled: 64_501_000_000 }); // raw driver reads are guarded too
  });

  it('shows a ₦30 million product with exact naira prices in the catalogue and filters', async () => {
    const { store } = await makeStore('Big Store');
    const cat = await makeCategory();
    await makeProduct(store.id, cat.id, 'gold-watch', [{ price: 30_000_000 }]);
    const get = (p: string) => request(app).get(`/api/v1${p}`).set('X-Forwarded-For', '198.51.100.9');
    const product = (await get('/products/gold-watch')).body.data;
    expect(product.price).toBe(30_000_000);
    expect(product.variants[0].price).toBe(30_000_000);
    const filters = (await get('/products/filters')).body.data;
    expect(filters.priceRange).toEqual({ min: 30_000_000, max: 30_000_000 }); // min()/max() of BIGINT come back as numbers
  });

  it('totals a bag of 10 × ₦30 million exactly, VAT included', async () => {
    await makeRates();
    const { store } = await makeStore('Big Store');
    const cat = await makeCategory();
    const { variants } = await makeProduct(store.id, cat.id, 'gold-watch', [{ price: 30_000_000, stock: 20 }]);
    const u = await makeUser();
    const { token } = await login(u.email);
    const res = await request(app).post('/api/v1/bag/items').set(authed(token)).send({ variantId: variants[0].id, quantity: 10 });
    expect(res.status).toBe(201);
    expect(res.body.data.summary).toMatchObject({
      subtotal: 300_000_000, shippingCost: 0, taxAmount: 22_500_000, total: 322_500_000,
    });
    expect(res.body.data.items[0].lineTotal).toBe(300_000_000);
  });
});

describe('safe-integer guard (koboFromDb)', () => {
  it('accepts exact integers up to 2^53 - 1', () => {
    expect(koboFromDb('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
    expect(koboFromDb('-42')).toBe(-42);
    expect(koboFromDb(ABOVE_INT32_KOBO)).toBe(ABOVE_INT32_KOBO);
    expect(koboFromDb(10n)).toBe(10);
  });

  it('refuses values JavaScript would round, and anything that is not a whole number', () => {
    for (const bad of ['9007199254740992', '12345678901234567890', '1.5', 'abc', '', 1.5, Number.NaN, 2 ** 53]) {
      expect(() => koboFromDb(bad), String(bad)).toThrow(RangeError);
    }
  });

  it('is applied to every BIGINT the database returns', async () => {
    const ok = await db.execute(sql`SELECT 9007199254740991::bigint AS v`);
    expect(ok.rows[0].v).toBe(Number.MAX_SAFE_INTEGER);
    const err = await db.execute(sql`SELECT 9007199254740992::bigint AS v`).then(() => null, (e: unknown) => e);
    const root = (err as { cause?: unknown })?.cause ?? err; // Drizzle wraps driver errors; the guard's error is the cause
    expect(root).toBeInstanceOf(RangeError);
    await expect(pool.query('SELECT 9007199254740992::bigint AS v')).rejects.toThrow(RangeError); // raw driver too
    const counted = await db.execute(sql`SELECT count(*) AS n FROM users`); // count(*) is BIGINT too
    expect(typeof counted.rows[0].n).toBe('number');
  });
});
