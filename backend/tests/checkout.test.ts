/**
 * Checkout and orders (approved design, docs/checkout-and-orders.md). Gates G2 (service-level concurrency)
 * and G5 (checkout integration) for the parts built in step 3.
 */
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { sweepExpiredOrders } from '../src/modules/orders/expiry.service.js';
import { app, authed, closeConnections, login, makeUser, resetDatabase } from './helpers.js';
import { makeCategory, makeCoupon, makeProduct, makeRates, makeStore } from './fixtures.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

let ip = 0;
const lagos = { firstName: 'Ada', lastName: 'Obi', phone: '+234 803 123 4567', addressLine1: '22 Akin Adesola Street', city: 'Victoria Island', state: 'Lagos', country: 'Nigeria' };

async function shopper(userOverrides: Partial<typeof s.users.$inferInsert> = {}) {
  const u = userOverrides.email ? (await db.select().from(s.users).where(eq(s.users.email, userOverrides.email)))[0] : await makeUser(userOverrides);
  const { token } = await login(u.email, undefined, { ip: `203.0.${Math.floor(ip / 200)}.${(ip++ % 200) + 1}` });
  const h = authed(token);
  const addr = await request(app).post('/api/v1/account/addresses').set(h).send(lagos);
  return { u, h, addressId: addr.body.data.id as string };
}

const api = (h: Record<string, string>) => ({
  get: (p: string) => request(app).get(`/api/v1${p}`).set(h),
  post: (p: string, body?: object, extra: Record<string, string> = {}) => request(app).post(`/api/v1${p}`).set(h).set(extra).send(body ?? {}),
  put: (p: string, body: object) => request(app).put(`/api/v1${p}`).set(h).send(body),
});

async function marketplace() {
  await makeRates();
  await db.insert(s.shippingRates).values({ code: 'priority', name: 'Same-Day Lagos', carrierLabel: 'Rider', etaLabel: 'Today', zone: 'DOMESTIC', priceKobo: 1_500_000, allowedStates: ['Lagos'], sortOrder: 2 });
  const cat = await makeCategory();
  const studio = await makeStore('KOVA Studio');
  const ikoyi = await makeStore('Ikoyi Leather');
  const pack = await makeProduct(studio.store.id, cat.id, 'monolith-pack', [{ price: 200_000, stock: 40, color: 'obsidian' }]);
  const jacket = await makeProduct(ikoyi.store.id, cat.id, 'field-jacket', [{ price: 85_000, stock: 5, size: 'm' }]);
  const rare = await makeProduct(ikoyi.store.id, cat.id, 'last-one', [{ price: 50_000, stock: 1 }]);
  return { cat, studio, ikoyi, pack, jacket, rare, packV: pack.variants[0].id, jacketV: jacket.variants[0].id, rareV: rare.variants[0].id };
}

/** Add to the bag, read the total the customer sees, check out with it */
async function fillBag(h: Record<string, string>, lines: [string, number][]) {
  for (const [variantId, quantity] of lines) {
    const r = await api(h).post('/bag/items', { variantId, quantity });
    if (r.status !== 201) throw new Error(`add failed: ${r.status} ${JSON.stringify(r.body)}`);
  }
  return (await api(h).get('/bag')).body.data.summary.total as number;
}
const checkout = (h: Record<string, string>, body: object, key: string = randomUUID()) =>
  api(h).post('/checkout', body, { 'Idempotency-Key': key });

describe('placing an order', () => {
  it('turns a two-store bag into one order with a store order each, holds stock, and empties the bag', async () => {
    const m = await marketplace();
    const c = await shopper();
    const total = await fillBag(c.h, [[m.packV, 2], [m.jacketV, 2]]);
    const res = await checkout(c.h, { addressId: c.addressId, expectedTotal: total });
    expect(res.status).toBe(201);
    const o = res.body.data;
    expect(o).toMatchObject({
      status: 'awaiting_payment', subtotal: 570_000, shippingCost: 5_000, total, canCancel: true,
      shippingAddress: { city: 'Victoria Island', state: 'Lagos', country: 'Nigeria', email: c.u.email },
      shippingMethod: { id: 'standard', name: 'Standard Delivery' },
    });
    expect(o.orderNumber).toMatch(/^KV-\d{6}-[2-9A-HJ-NP-Z]{6}$/);
    // free delivery is per store: KOVA Studio (₦400,000) qualifies, Ikoyi Leather (₦170,000) pays ₦5,000
    const groups = o.groups.map((g: { seller: { name: string }; shipping: number; total: number }) => [g.seller.name, g.shipping, g.total]);
    expect(groups).toEqual([['Ikoyi Leather', 5_000, 170_000 + 5_000 + 12_750], ['KOVA Studio', 0, 430_000]]);
    expect(groups[0][2] + groups[1][2]).toBe(total);
    expect(o.items.map((i: { seller: { name: string } }) => i.seller.name)).toEqual(['Ikoyi Leather', 'KOVA Studio']);
    expect(new Date(o.payBy).getTime() - Date.now()).toBeGreaterThan(29 * 60_000);

    const [row] = await db.select().from(s.orders).where(eq(s.orders.orderNumber, o.orderNumber));
    expect(row.status).toBe('PENDING_PAYMENT');
    expect(await db.$count(s.sellerOrders, eq(s.sellerOrders.orderId, row.id))).toBe(2);
    const holds = await db.select().from(s.stockReservations).where(eq(s.stockReservations.orderId, row.id));
    expect(holds.map((h) => [h.quantity, h.status])).toEqual(expect.arrayContaining([[2, 'ACTIVE'], [2, 'ACTIVE']]));
    expect(await db.$count(s.outboxEvents, and(eq(s.outboxEvents.type, 'order.created'), eq(s.outboxEvents.aggregateId, row.id)))).toBe(1);
    const [key] = await db.select().from(s.idempotencyKeys).where(eq(s.idempotencyKeys.orderId, row.id));
    expect(key.expiresAt).toBeNull();
    expect((await api(c.h).get('/bag')).body.data.items).toEqual([]);

    // stock is held, not sold: stock column unchanged, available reduced everywhere
    const [jv] = await db.select().from(s.productVariants).where(eq(s.productVariants.id, m.jacketV));
    expect(jv.stock).toBe(5);
    const product = (await request(app).get('/api/v1/products/field-jacket').set('X-Forwarded-For', '198.51.100.50')).body.data;
    expect(product.variants[0]).toMatchObject({ stock: 3, inStock: true });
    const other = await shopper();
    expect((await api(other.h).post('/bag/items', { variantId: m.jacketV, quantity: 4 })).body.code).toBe('INSUFFICIENT_STOCK');
  });

  it('never exposes commission, self-purchase flags, keys or store ids', async () => {
    const m = await marketplace();
    const c = await shopper();
    const total = await fillBag(c.h, [[m.packV, 1]]);
    const body = JSON.stringify((await checkout(c.h, { addressId: c.addressId, expectedTotal: total })).body);
    for (const leak of ['commission', 'SelfPurchase', 'self_purchase', 'idempotency', m.studio.store.id, m.studio.owner.email, 'sellerId']) {
      expect(body, leak).not.toContain(leak);
    }
  });

  it('flags a store owner buying from their own store, without telling the browser', async () => {
    const m = await marketplace();
    const owner = await shopper({ email: m.studio.owner.email });
    const total = await fillBag(owner.h, [[m.packV, 1], [m.jacketV, 1]]);
    const res = await checkout(owner.h, { addressId: owner.addressId, expectedTotal: total });
    expect(res.status).toBe(201);
    const rows = await db.select().from(s.sellerOrders);
    expect(rows.find((r) => r.sellerId === m.studio.store.id)!.isSelfPurchase).toBe(true);
    expect(rows.find((r) => r.sellerId === m.ikoyi.store.id)!.isSelfPurchase).toBe(false);
  });

  it('snapshots items so later product edits do not rewrite the order', async () => {
    const m = await marketplace();
    const c = await shopper();
    const total = await fillBag(c.h, [[m.packV, 1]]);
    const { orderNumber } = (await checkout(c.h, { addressId: c.addressId, expectedTotal: total })).body.data;
    await db.update(s.products).set({ name: 'Renamed' }).where(eq(s.products.id, m.pack.product.id));
    await db.update(s.productVariants).set({ priceKobo: 99_900_000 }).where(eq(s.productVariants.id, m.packV));
    const o = (await api(c.h).get(`/orders/${orderNumber}`)).body.data;
    expect(o.items[0]).toMatchObject({ name: 'monolith pack', unitPrice: 200_000, colorName: 'OBSIDIAN', colorHex: '#123456' });
  });

  it('handles an order above ₦21.4 million exactly', async () => {
    await makeRates();
    const cat = await makeCategory();
    const { store } = await makeStore('Big Store');
    const { variants } = await makeProduct(store.id, cat.id, 'gold-watch', [{ price: 30_000_000, stock: 20 }]);
    const c = await shopper();
    const total = await fillBag(c.h, [[variants[0].id, 10]]);
    const res = await checkout(c.h, { addressId: c.addressId, expectedTotal: total });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ subtotal: 300_000_000, taxAmount: 22_500_000, total: 322_500_000 });
  });
});

describe('idempotency (section 6)', () => {
  it('returns the same order for the same key, refuses a different request, and requires a key', async () => {
    const m = await marketplace();
    const c = await shopper();
    const total = await fillBag(c.h, [[m.packV, 1]]);
    const key = randomUUID();
    const first = await checkout(c.h, { addressId: c.addressId, expectedTotal: total }, key);
    const again = await checkout(c.h, { addressId: c.addressId, expectedTotal: total }, key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(first.body.data.id);
    expect((await checkout(c.h, { addressId: c.addressId, expectedTotal: total + 1 }, key)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await api(c.h).post('/checkout', { addressId: c.addressId, expectedTotal: total })).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await checkout(c.h, { addressId: c.addressId, expectedTotal: total }, 'not-a-uuid')).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    // a different key finds the bag empty instead of creating a second order
    expect((await checkout(c.h, { addressId: c.addressId, expectedTotal: total })).body.code).toBe('BAG_EMPTY');
    expect(await db.$count(s.orders)).toBe(1);
  });

  it('creates one order when the same key arrives 5 times at once', async () => {
    const m = await marketplace();
    const c = await shopper();
    const total = await fillBag(c.h, [[m.packV, 1]]);
    const key = randomUUID();
    const res = await Promise.all(Array.from({ length: 5 }, () => checkout(c.h, { addressId: c.addressId, expectedTotal: total }, key)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(res.map((r) => r.body.data.id)).size).toBe(1);
    expect(await db.$count(s.orders)).toBe(1);
  });

  it('returns the order as it is now when retried after a cancellation', async () => {
    const m = await marketplace();
    const c = await shopper();
    const total = await fillBag(c.h, [[m.packV, 1]]);
    const key = randomUUID();
    const { orderNumber } = (await checkout(c.h, { addressId: c.addressId, expectedTotal: total }, key)).body.data;
    await api(c.h).post(`/orders/${orderNumber}/cancel`);
    const retry = await checkout(c.h, { addressId: c.addressId, expectedTotal: total }, key);
    expect(retry.status).toBe(200);
    expect(retry.body.data.status).toBe('cancelled');
  });
});

describe('concurrency (gate G2)', () => {
  it('sells the last unit to exactly one of 10 customers checking out at once', async () => {
    const m = await marketplace();
    const buyers = await Promise.all(Array.from({ length: 10 }, () => shopper()));
    const totals = await Promise.all(buyers.map((b) => fillBag(b.h, [[m.rareV, 1]])));
    const res = await Promise.all(buyers.map((b, i) => checkout(b.h, { addressId: b.addressId, expectedTotal: totals[i] })));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(res.filter((r) => r.status === 409).map((r) => r.body.code)).toEqual(Array(9).fill('OUT_OF_STOCK'));
    expect(await db.$count(s.stockReservations, eq(s.stockReservations.variantId, m.rareV))).toBe(1);
    const [v] = await db.select().from(s.productVariants).where(eq(s.productVariants.id, m.rareV));
    expect(v.stock).toBe(1); // held, never negative, never sold twice
  });

  it('sells exactly 5 units to 8 customers wanting one each', async () => {
    const m = await marketplace();
    const buyers = await Promise.all(Array.from({ length: 8 }, () => shopper()));
    const totals = await Promise.all(buyers.map((b) => fillBag(b.h, [[m.jacketV, 1]])));
    const res = await Promise.all(buyers.map((b, i) => checkout(b.h, { addressId: b.addressId, expectedTotal: totals[i] })));
    expect(res.filter((r) => r.status === 201)).toHaveLength(5);
    expect(res.filter((r) => r.status === 409)).toHaveLength(3);
  });

  it('gives the last use of a coupon to exactly one of 5 customers', async () => {
    const m = await marketplace();
    await makeCoupon({ code: 'LAST1', value: 10, maxUses: 1 });
    const buyers = await Promise.all(Array.from({ length: 5 }, () => shopper()));
    const totals: number[] = [];
    for (const b of buyers) {
      await fillBag(b.h, [[m.packV, 1]]);
      expect((await api(b.h).put('/bag/coupon', { code: 'LAST1' })).status).toBe(200);
      totals.push((await api(b.h).get('/bag')).body.data.summary.total);
    }
    const res = await Promise.all(buyers.map((b, i) => checkout(b.h, { addressId: b.addressId, expectedTotal: totals[i] })));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(res.filter((r) => r.status === 409).map((r) => r.body.code)).toEqual(Array(4).fill('COUPON_EXHAUSTED'));
    expect(await db.$count(s.couponRedemptions)).toBe(1);
  });

  it('two stores ordered in opposite bag orders by two customers at once never deadlock', async () => {
    const m = await marketplace();
    const [x, y] = [await shopper(), await shopper()];
    const tx = await fillBag(x.h, [[m.packV, 1], [m.jacketV, 1]]);
    const ty = await fillBag(y.h, [[m.jacketV, 1], [m.packV, 1]]);
    const res = await Promise.all([checkout(x.h, { addressId: x.addressId, expectedTotal: tx }), checkout(y.h, { addressId: y.addressId, expectedTotal: ty })]);
    expect(res.map((r) => r.status)).toEqual([201, 201]);
  });
});

describe('refusals (check phase)', () => {
  it('refuses when the total changed since the customer looked, and returns the new breakdown', async () => {
    const m = await marketplace();
    const c = await shopper();
    const total = await fillBag(c.h, [[m.jacketV, 1]]);
    await db.update(s.shippingRates).set({ priceKobo: 700_000 }).where(eq(s.shippingRates.code, 'standard'));
    const res = await checkout(c.h, { addressId: c.addressId, expectedTotal: total });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('TOTAL_CHANGED');
    expect(res.body.bag.summary.shippingCost).toBe(7_000);
    expect(await db.$count(s.orders)).toBe(0);
    expect((await api(c.h).get('/bag')).body.data.items).toHaveLength(1); // bag untouched
  });

  it('refuses unacknowledged price changes and unavailable items, with the bag', async () => {
    const m = await marketplace();
    const c = await shopper();
    const total = await fillBag(c.h, [[m.jacketV, 1]]);
    await db.update(s.productVariants).set({ priceKobo: 9_000_000 }).where(eq(s.productVariants.id, m.jacketV));
    const changed = await checkout(c.h, { addressId: c.addressId, expectedTotal: total });
    expect(changed.body.code).toBe('BAG_NEEDS_ATTENTION');
    expect(changed.body.bag.items[0].status).toBe('price_changed');
    await db.update(s.sellers).set({ status: 'SUSPENDED' }).where(eq(s.sellers.id, m.ikoyi.store.id));
    const gone = await checkout(c.h, { addressId: c.addressId, expectedTotal: total });
    expect(gone.body.code).toBe('BAG_NEEDS_ATTENTION');
    expect(gone.body.bag.items[0].status).toBe('unavailable');
  });

  it('refuses same-day delivery outside Lagos, and a destination that differs from the bag', async () => {
    const m = await marketplace();
    const c = await shopper();
    await fillBag(c.h, [[m.packV, 1]]);
    await api(c.h).put('/bag/delivery', { method: 'priority' });
    const total = (await api(c.h).get('/bag')).body.data.summary.total;
    const abuja = { ...lagos, city: 'Wuse', state: 'FCT' };
    const res = await checkout(c.h, { address: abuja, saveAddress: false, expectedTotal: total });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('DELIVERY_METHOD_UNAVAILABLE');
    const ghana = await checkout(c.h, { address: { ...lagos, city: 'Accra', state: 'Greater Accra', country: 'Ghana' }, saveAddress: false, expectedTotal: total });
    expect(ghana.body.code).toBe('DESTINATION_CHANGED');
    expect((await checkout(c.h, { addressId: c.addressId, expectedTotal: total })).status).toBe(201); // Lagos is fine
  });

  it("refuses another customer's address, extra fields, and an empty bag", async () => {
    const m = await marketplace();
    const [c, other] = [await shopper(), await shopper()];
    const total = await fillBag(c.h, [[m.packV, 1]]);
    expect((await checkout(c.h, { addressId: other.addressId, expectedTotal: total })).body.code).toBe('ADDRESS_NOT_FOUND');
    for (const extra of [{ items: [{ variantId: m.packV, quantity: 1 }] }, { total: 1 }, { promoCode: 'X' }]) {
      expect((await checkout(c.h, { addressId: c.addressId, expectedTotal: total, ...extra })).status).toBe(422);
    }
    expect((await checkout(c.h, { address: lagos, expectedTotal: total })).status).toBe(422); // saveAddress required
    expect((await checkout(other.h, { addressId: other.addressId, expectedTotal: 0 })).body.code).toBe('BAG_EMPTY');
  });

  it('saves a new address only when the customer agrees', async () => {
    const m = await marketplace();
    const c = await shopper();
    const ikeja = { ...lagos, addressLine1: '5 Allen Avenue', city: 'Ikeja' };
    let total = await fillBag(c.h, [[m.packV, 1]]);
    expect((await checkout(c.h, { address: ikeja, saveAddress: false, expectedTotal: total })).status).toBe(201);
    expect(await db.$count(s.addresses, eq(s.addresses.userId, c.u.id))).toBe(1);
    total = await fillBag(c.h, [[m.packV, 1]]);
    expect((await checkout(c.h, { address: ikeja, saveAddress: true, expectedTotal: total })).status).toBe(201);
    expect(await db.$count(s.addresses, eq(s.addresses.userId, c.u.id))).toBe(2);
  });
});

describe('holds, cancellation and expiry', () => {
  async function orderWithLastUnit() {
    const m = await marketplace();
    const c = await shopper();
    await makeCoupon({ code: 'ONCE', value: 10, maxUsesPerUser: 1 });
    await fillBag(c.h, [[m.rareV, 1]]);
    await api(c.h).put('/bag/coupon', { code: 'ONCE' });
    const total = (await api(c.h).get('/bag')).body.data.summary.total;
    const res = await checkout(c.h, { addressId: c.addressId, expectedTotal: total });
    expect(res.status).toBe(201);
    return { m, c, order: res.body.data };
  }
  const expireNow = (orderNumber: string) => db.execute(sql`
    WITH o AS (UPDATE orders SET reserved_until = clock_timestamp() - interval '1 second' WHERE order_number = ${orderNumber} RETURNING id)
    UPDATE stock_reservations SET expires_at = clock_timestamp() - interval '1 second' WHERE order_id IN (SELECT id FROM o)`);

  it('frees stock the moment a hold expires, before any cleanup runs', async () => {
    const { m, order } = await orderWithLastUnit();
    const late = await shopper();
    expect((await api(late.h).post('/bag/items', { variantId: m.rareV })).body.code).toBe('SOLD_OUT');
    await expireNow(order.orderNumber);
    const total = await fillBag(late.h, [[m.rareV, 1]]); // available again, no cleanup has run
    expect((await checkout(late.h, { addressId: late.addressId, expectedTotal: total })).status).toBe(201);
  });

  it('cancels an unpaid order: stock and coupon use come back, and cancelling twice is harmless', async () => {
    const { m, c, order } = await orderWithLastUnit();
    // the once-per-customer coupon is in use while the order is pending
    await fillBag(c.h, [[m.packV, 1]]);
    expect((await api(c.h).put('/bag/coupon', { code: 'ONCE' })).body.code).toBe('COUPON_ALREADY_USED');

    const res = await api(c.h).post(`/orders/${order.orderNumber}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'cancelled', cancelReason: 'customer', canCancel: false });
    expect((await api(c.h).post(`/orders/${order.orderNumber}/cancel`)).status).toBe(200);
    const [row] = await db.select().from(s.orders).where(eq(s.orders.orderNumber, order.orderNumber));
    expect((await db.select().from(s.stockReservations).where(eq(s.stockReservations.orderId, row.id)))[0].status).toBe('RELEASED');
    expect((await db.select().from(s.couponRedemptions).where(eq(s.couponRedemptions.orderId, row.id)))[0].status).toBe('RELEASED');
    expect(await db.$count(s.outboxEvents, eq(s.outboxEvents.type, 'order.cancelled'))).toBe(1);
    expect((await api(c.h).put('/bag/coupon', { code: 'ONCE' })).status).toBe(200); // coupon use returned
    const late = await shopper();
    expect((await api(late.h).post('/bag/items', { variantId: m.rareV })).status).toBe(201); // stock returned
  });

  it('tidies expired orders exactly once, even with two sweeps running at the same time', async () => {
    const m = await marketplace();
    const numbers: string[] = [];
    for (let i = 0; i < 5; i++) {
      const c = await shopper();
      const total = await fillBag(c.h, [[m.packV, 1]]);
      numbers.push((await checkout(c.h, { addressId: c.addressId, expectedTotal: total })).body.data.orderNumber);
    }
    for (const n of numbers) await expireNow(n);
    const [a, b] = await Promise.all([sweepExpiredOrders(), sweepExpiredOrders()]);
    expect(a + b).toBe(5);
    expect(await sweepExpiredOrders()).toBe(0);
    expect(await db.$count(s.orders, and(eq(s.orders.status, 'CANCELLED'), eq(s.orders.cancelReason, 'payment_timeout')))).toBe(5);
    expect(await db.$count(s.outboxEvents, eq(s.outboxEvents.type, 'order.expired'))).toBe(5);
    expect(await db.$count(s.stockReservations, eq(s.stockReservations.status, 'ACTIVE'))).toBe(0);
  });

  it('shows an expired order as cancelled when read, even if the sweep has not run', async () => {
    const { c, order } = await orderWithLastUnit();
    await expireNow(order.orderNumber);
    const o = (await api(c.h).get(`/orders/${order.orderNumber}`)).body.data;
    expect(o).toMatchObject({ status: 'cancelled', cancelReason: 'payment_timeout' });
  });

  it('puts a cancelled order back in the bag at current prices and says what could not be added', async () => {
    const { m, c, order } = await orderWithLastUnit();
    await api(c.h).post(`/orders/${order.orderNumber}/cancel`);
    await db.update(s.productVariants).set({ priceKobo: 6_000_000 }).where(eq(s.productVariants.id, m.rareV));
    const res = await api(c.h).post(`/orders/${order.orderNumber}/reorder`);
    expect(res.status).toBe(200);
    expect(res.body.data.bag.items[0]).toMatchObject({ unitPrice: 60_000, status: 'ok' });
    expect(res.body.data.notAdded).toEqual([]);
    await api(c.h).post('/bag/items', { variantId: m.rareV }); // already holding the only unit in the bag (not reserved)
    await db.update(s.productVariants).set({ stock: 0 }).where(eq(s.productVariants.id, m.rareV));
    const again = await api(c.h).post(`/orders/${order.orderNumber}/reorder`);
    expect(again.body.data.notAdded[0]).toMatchObject({ reason: 'SOLD_OUT' });
  });
});

describe('order history and access', () => {
  it("lists and shows only the customer's own orders", async () => {
    const m = await marketplace();
    const [c, other] = [await shopper(), await shopper()];
    const total = await fillBag(c.h, [[m.packV, 1]]);
    const { orderNumber } = (await checkout(c.h, { addressId: c.addressId, expectedTotal: total })).body.data;
    const list = (await api(c.h).get('/orders')).body.data;
    expect(list).toMatchObject({ total: 1, page: 1, totalPages: 1 });
    expect(list.items[0].orderNumber).toBe(orderNumber);
    expect((await api(other.h).get('/orders')).body.data.total).toBe(0);
    expect((await api(other.h).get(`/orders/${orderNumber}`)).status).toBe(404);
    expect((await api(other.h).post(`/orders/${orderNumber}/cancel`)).status).toBe(404);
    expect((await api(other.h).post(`/orders/${orderNumber}/reorder`)).status).toBe(404);
    expect((await api(c.h).get('/orders/not-an-order')).status).toBe(422);
  });

  it('requires sign-in for checkout and every order endpoint', async () => {
    const calls = [
      request(app).post('/api/v1/checkout').set('Idempotency-Key', randomUUID()).send({ expectedTotal: 0 }),
      request(app).get('/api/v1/orders'), request(app).get('/api/v1/orders/KV-261212-AAAAAA'),
      request(app).post('/api/v1/orders/KV-261212-AAAAAA/cancel'), request(app).post('/api/v1/orders/KV-261212-AAAAAA/reorder'),
    ];
    for (const res of await Promise.all(calls)) expect(res.status).toBe(401);
  });
});

describe('busy responses', () => {
  it('sends Retry-After with CHECKOUT_BUSY', async () => {
    const express = (await import('express')).default;
    const { errorHandler } = await import('../src/middleware/errorHandler.js');
    const { AppError } = await import('../src/shared/errors.js');
    const mini = express();
    mini.get('/x', () => { throw new AppError(503, 'CHECKOUT_BUSY', 'Busy').with({ retryAfterSeconds: 2 }); });
    mini.use(errorHandler);
    const res = await request(mini).get('/x');
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('2');
    expect(res.body).toMatchObject({ code: 'CHECKOUT_BUSY', retryAfterSeconds: 2 });
  });
});
