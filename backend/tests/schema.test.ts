import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, pool } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { isCheckViolation, isForeignKeyViolation, isUniqueViolation } from '../src/db/errors.js';
import { bpsOf, toKobo, toNaira } from '../src/shared/money.js';
import { resetDatabase } from './helpers.js';

afterAll(() => pool.end());
beforeEach(() => resetDatabase());

async function makeStore() {
  const [user] = await db.insert(s.users)
    .values({ email: 'seller@test.ng', passwordHash: 'x', firstName: 'Ada', lastName: 'Obi' }).returning();
  const [seller] = await db.insert(s.sellers).values({
    userId: user.id, storeName: 'Ada Bags', slug: 'ada-bags', contactEmail: 'seller@test.ng',
    contactPhone: '+2348030000000', businessCity: 'Ikeja', businessState: 'Lagos',
  }).returning();
  const [category] = await db.insert(s.categories).values({ slug: 'carry', name: 'Carry' }).returning();
  const [product] = await db.insert(s.products).values({
    sellerId: seller.id, categoryId: category.id, slug: 'tote', name: 'Tote', subtitle: 's', description: 'd',
  }).returning();
  return { user, seller, category, product };
}

const orderBase = (userId: string) => ({
  userId, idempotencyKey: 'k1',
  shipFirstName: 'A', shipLastName: 'B', shipPhone: '1', shipEmail: 'a@b.ng',
  shipAddressLine1: 'x', shipCity: 'Lekki', shipState: 'Lagos', shipCountry: 'Nigeria',
  shippingRateCode: 'standard', shippingRateName: 'Standard', vatRateBps: 750,
  subtotalKobo: 5_000_000, shippingKobo: 500_000, vatKobo: 375_000, totalKobo: 5_875_000,
  reservedUntil: new Date(Date.now() + 1_800_000),
});

/** Run a query that should fail and return the error */
async function failure(p: Promise<unknown>) {
  try { await p; } catch (e) { return e; }
  throw new Error('expected the query to fail');
}

describe('database rules', () => {
  it('new sellers start PENDING and new products start as DRAFT', async () => {
    const { seller, product } = await makeStore();
    expect(seller.status).toBe('PENDING');
    expect(product.status).toBe('DRAFT');
  });

  it('rejects duplicate emails', async () => {
    await db.insert(s.users).values({ email: 'a@test.ng', passwordHash: 'x', firstName: 'A', lastName: 'B' });
    const err = await failure(db.insert(s.users).values({ email: 'a@test.ng', passwordHash: 'y', firstName: 'C', lastName: 'D' }));
    expect(isUniqueViolation(err)).toBe(true);
  });

  it('rejects duplicate SKUs across the marketplace', async () => {
    const { product } = await makeStore();
    await db.insert(s.productVariants).values({ productId: product.id, sku: 'SKU-1', priceKobo: 100 });
    const [other] = await db.insert(s.products).values({
      sellerId: product.sellerId, categoryId: product.categoryId, slug: 'tote-2', name: 'T2', subtitle: 's', description: 'd',
    }).returning();
    const err = await failure(db.insert(s.productVariants).values({ productId: other.id, sku: 'SKU-1', priceKobo: 100 }));
    expect(isUniqueViolation(err)).toBe(true);
  });

  it('rejects two variants of the same colour when there are no sizes', async () => {
    const { product } = await makeStore();
    const [color] = await db.insert(s.productColors).values({ productId: product.id, code: 'black', name: 'Black', hex: '#000' }).returning();
    await db.insert(s.productVariants).values({ productId: product.id, colorId: color.id, sku: 'A', priceKobo: 100 });
    const err = await failure(db.insert(s.productVariants).values({ productId: product.id, colorId: color.id, sku: 'B', priceKobo: 100 }));
    expect(isUniqueViolation(err)).toBe(true);
  });

  it('never lets stock go below zero', async () => {
    const { product } = await makeStore();
    const [v] = await db.insert(s.productVariants).values({ productId: product.id, sku: 'S', priceKobo: 100, stock: 1 }).returning();
    const err = await failure(db.update(s.productVariants).set({ stock: -1 }).where(eq(s.productVariants.id, v.id)));
    expect(isCheckViolation(err)).toBe(true);
  });

  it('blocks deleting a seller that still has products', async () => {
    const { seller } = await makeStore();
    const err = await failure(db.delete(s.sellers).where(eq(s.sellers.id, seller.id)));
    expect(isForeignKeyViolation(err)).toBe(true);
  });

  it('rejects an order whose total does not add up', async () => {
    const { user } = await makeStore();
    const err = await failure(db.insert(s.orders).values({ ...orderBase(user.id), orderNumber: 'KV-X', totalKobo: 1 }));
    expect(isCheckViolation(err)).toBe(true);
  });

  it('keeps an order item when its variant is deleted (snapshot survives)', async () => {
    const { user, seller, product } = await makeStore();
    const [variant] = await db.insert(s.productVariants).values({ productId: product.id, sku: 'SKU-9', priceKobo: 5_000_000 }).returning();
    const [order] = await db.insert(s.orders).values({ ...orderBase(user.id), orderNumber: 'KV-TEST-1' }).returning();
    const [so] = await db.insert(s.sellerOrders).values({
      orderId: order.id, sellerId: seller.id, subtotalKobo: 5_000_000, commissionKobo: 500_000,
    }).returning();
    await db.insert(s.orderItems).values({
      orderId: order.id, sellerOrderId: so.id, variantId: variant.id, productId: product.id,
      productSlug: 'tote', productName: 'Tote', sku: 'SKU-9', unitPriceKobo: 5_000_000, quantity: 1, lineTotalKobo: 5_000_000,
    });
    await db.delete(s.productVariants).where(eq(s.productVariants.id, variant.id));
    const [item] = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, order.id));
    expect(item.variantId).toBeNull();
    expect(item.productName).toBe('Tote');
    expect(item.unitPriceKobo).toBe(5_000_000);
  });

  it('allows one order per idempotency key per user', async () => {
    const { user } = await makeStore();
    await db.insert(s.orders).values({ ...orderBase(user.id), orderNumber: 'KV-1' });
    const err = await failure(db.insert(s.orders).values({ ...orderBase(user.id), orderNumber: 'KV-2' }));
    expect(isUniqueViolation(err)).toBe(true);
  });

  it('allows only one default address per user', async () => {
    const { user } = await makeStore();
    const addr = { userId: user.id, firstName: 'A', lastName: 'B', phone: '1', addressLine1: 'x', city: 'Lekki', state: 'Lagos', country: 'Nigeria', isDefault: true };
    await db.insert(s.addresses).values(addr);
    const err = await failure(db.insert(s.addresses).values(addr));
    expect(isUniqueViolation(err)).toBe(true);
  });
});

describe('payment safety rules (payments module comes last; rules are in place now)', () => {
  async function anOrder() {
    const { user } = await makeStore();
    const [order] = await db.insert(s.orders).values({ ...orderBase(user.id), orderNumber: 'KV-PAY-1' }).returning();
    return { user, order };
  }

  it('allows only one open payment attempt per order (no duplicate payment start)', async () => {
    const { order } = await anOrder();
    await db.insert(s.payments).values({ orderId: order.id, provider: 'paystack', reference: 'ref-1', amountKobo: order.totalKobo });
    const err = await failure(db.insert(s.payments).values({ orderId: order.id, provider: 'paystack', reference: 'ref-2', amountKobo: order.totalKobo }));
    expect(isUniqueViolation(err)).toBe(true);
  });

  it('allows a new attempt after the previous one failed', async () => {
    const { order } = await anOrder();
    await db.insert(s.payments).values({ orderId: order.id, provider: 'paystack', reference: 'ref-1', amountKobo: 1, status: 'FAILED' });
    await db.insert(s.payments).values({ orderId: order.id, provider: 'paystack', reference: 'ref-2', amountKobo: 1 });
    expect(await db.select().from(s.payments)).toHaveLength(2);
  });

  it('stores each webhook event once (replays are rejected)', async () => {
    const ev = { provider: 'paystack', eventId: 'evt-1', eventType: 'charge.success', signatureValid: true, payloadHash: 'h' };
    await db.insert(s.webhookEvents).values(ev);
    expect(isUniqueViolation(await failure(db.insert(s.webhookEvents).values(ev)))).toBe(true);
  });

  it('stores one idempotency record per user, action and key', async () => {
    const { user } = await makeStore();
    const k = { userId: user.id, scope: 'checkout', key: 'abc', requestHash: 'h', expiresAt: new Date(Date.now() + 86400_000) };
    await db.insert(s.idempotencyKeys).values(k);
    expect(isUniqueViolation(await failure(db.insert(s.idempotencyKeys).values(k)))).toBe(true);
  });
});

describe('money helpers', () => {
  it('converts naira and kobo without float drift', () => {
    expect(toKobo(370000)).toBe(37_000_000);
    expect(toNaira(37_000_000)).toBe(370000);
    expect(toKobo(0.1 + 0.2)).toBe(30);
  });

  it('computes 7.5% VAT in kobo', () => {
    expect(bpsOf(toKobo(345000), 750)).toBe(toKobo(25875));
  });
});
