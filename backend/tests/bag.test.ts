import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { app, authed, closeConnections, login, makeUser, resetDatabase } from './helpers.js';
import { makeCategory, makeCoupon, makeOrder, makeProduct, makeRates, makeStore } from './fixtures.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

let ipCounter = 0;
async function customer() {
  const u = await makeUser();
  const { token } = await login(u.email, undefined, { ip: `203.0.113.${(ipCounter++ % 200) + 1}` });
  return { u, h: authed(token) };
}
async function as(userEmail: string) {
  const { token } = await login(userEmail, undefined, { ip: `198.51.100.${(ipCounter++ % 200) + 1}` });
  return authed(token);
}

const api = (h: Record<string, string>) => ({
  get: (p: string) => request(app).get(`/api/v1${p}`).set(h),
  post: (p: string, body?: object) => request(app).post(`/api/v1${p}`).set(h).send(body ?? {}),
  patch: (p: string, body: object) => request(app).patch(`/api/v1${p}`).set(h).send(body),
  put: (p: string, body: object) => request(app).put(`/api/v1${p}`).set(h).send(body),
  del: (p: string) => request(app).delete(`/api/v1${p}`).set(h),
});

/** Two stores, the seeded delivery options. Prices in naira. */
async function marketplace() {
  await makeRates();
  const cat = await makeCategory();
  const studio = await makeStore('KOVA Studio');
  const ikoyi = await makeStore('Ikoyi Leather');
  const pack = await makeProduct(studio.store.id, cat.id, 'monolith-pack', [{ price: 200_000, stock: 40, color: 'obsidian' }, { price: 220_000, stock: 3, color: 'sand' }]);
  const jacket = await makeProduct(ikoyi.store.id, cat.id, 'field-jacket', [{ price: 85_000, stock: 5, size: 'm' }, { price: 85_000, stock: 0, size: 'l' }]);
  return { cat, studio, ikoyi, pack, jacket, packBlack: pack.variants[0], packSand: pack.variants[1], jacketM: jacket.variants[0], jacketL: jacket.variants[1] };
}

const setPrice = (variantId: string, naira: number) =>
  db.update(s.productVariants).set({ priceKobo: naira * 100 }).where(eq(s.productVariants.id, variantId));
const setStock = (variantId: string, stock: number) =>
  db.update(s.productVariants).set({ stock }).where(eq(s.productVariants.id, variantId));

describe('multi-store bag', () => {
  it('groups lines by store, charges delivery per store and adds up exactly', async () => {
    const m = await marketplace();
    const { h } = await customer();
    expect((await api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 2 })).status).toBe(201);
    const res = await api(h).post('/bag/items', { variantId: m.jacketM.id, quantity: 1 });
    const bag = res.body.data;

    expect(bag.groups).toEqual([
      expect.objectContaining({ seller: { name: 'KOVA Studio', slug: 'kova-studio' }, subtotal: 400_000, discount: 0,
        shipping: 0, freeShippingThreshold: 350_000, amountToFreeShipping: 0, vat: 30_000, total: 430_000 }),
      expect.objectContaining({ seller: { name: 'Ikoyi Leather', slug: 'ikoyi-leather' }, subtotal: 85_000, discount: 0,
        shipping: 5_000, amountToFreeShipping: 265_000, vat: 6_375, total: 96_375 }),
    ]);
    expect(bag.summary).toMatchObject({ itemCount: 3, subtotal: 485_000, discountAmount: 0, shippingCost: 5_000,
      taxAmount: 36_375, total: 526_375, vatLabel: 'VAT (7.5%)', isInternational: false });
    expect(bag.groups[0].itemIds).toEqual([bag.items[0].id]);
    expect(bag.canCheckout).toBe(true);
  });

  it('frees delivery per store exactly at the threshold, never for the whole bag', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await setPrice(m.jacketM.id, 175_000);
    await api(h).post('/bag/items', { variantId: m.jacketM.id, quantity: 2 }); // ₦350,000 exactly
    await api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 1 }); // ₦200,000, other store
    const { groups, summary } = (await api(h).get('/bag')).body.data;
    expect(groups.map((g: { shipping: number }) => g.shipping)).toEqual([0, 5_000]);
    expect(summary.shippingCost).toBe(5_000);
  });

  it('adding to the bag does not reserve or change stock', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await api(h).post('/bag/items', { variantId: m.jacketM.id, quantity: 5 });
    const [v] = await db.select().from(s.productVariants).where(eq(s.productVariants.id, m.jacketM.id));
    expect(v.stock).toBe(5);
    // a second customer can still put all 5 in their bag
    const other = await customer();
    expect((await api(other.h).post('/bag/items', { variantId: m.jacketM.id, quantity: 5 })).status).toBe(201);
  });
});

describe('adding, changing and removing', () => {
  it('adds, merges the same variant into one line, sets quantity, removes and empties', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 1 });
    const merged = (await api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 2 })).body.data;
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0]).toMatchObject({ quantity: 3, unitPrice: 200_000, lineTotal: 600_000, colorName: 'OBSIDIAN',
      image: '/img/monolith-pack-obsidian.jpg', status: 'ok' });

    const id = merged.items[0].id;
    expect((await api(h).patch(`/bag/items/${id}`, { quantity: 1 })).body.data.items[0].quantity).toBe(1);
    await api(h).post('/bag/items', { variantId: m.jacketM.id });
    expect((await api(h).del(`/bag/items/${id}`)).body.data.items).toHaveLength(1);
    const emptied = (await api(h).del('/bag')).body.data;
    expect(emptied.items).toEqual([]);
    expect(emptied.summary).toMatchObject({ subtotal: 0, shippingCost: 0, total: 0 });
    expect(emptied.canCheckout).toBe(false);
  });

  it('enforces 10 units per line in the request, the service and the database', async () => {
    const m = await marketplace();
    const { h } = await customer();
    expect((await api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 11 })).status).toBe(422);
    await api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 8 });
    const over = await api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 3 });
    expect(over.status).toBe(422);
    expect(over.body).toMatchObject({ code: 'QUANTITY_LIMIT', message: expect.stringContaining('You already have 8') });
    const [line] = await db.select().from(s.cartItems);
    await expect(db.update(s.cartItems).set({ quantity: 11 }).where(eq(s.cartItems.id, line.id))).rejects.toThrow();
  });

  it('applies concurrent adds one after another (no lost updates)', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await Promise.all(Array.from({ length: 5 }, () => api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 1 })));
    const { items } = (await api(h).get('/bag')).body.data;
    expect(items).toHaveLength(1);
    expect(items[0].quantity).toBe(5);
  });

  it('rejects prices, totals or any extra field sent by the browser', async () => {
    const m = await marketplace();
    const { h } = await customer();
    for (const extra of [{ price: 1 }, { unitPrice: 1 }, { total: 1 }, { discount: 100 }]) {
      const res = await api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 1, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(422);
    }
    expect((await api(h).get('/bag')).body.data.items).toEqual([]);
  });
});

describe('stock', () => {
  it('refuses more than is available, and sold-out items', async () => {
    const m = await marketplace();
    const { h } = await customer();
    const tooMany = await api(h).post('/bag/items', { variantId: m.packSand.id, quantity: 4 });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({ code: 'INSUFFICIENT_STOCK', message: 'Only 3 left.' });
    expect((await api(h).post('/bag/items', { variantId: m.jacketL.id, quantity: 1 })).body.code).toBe('SOLD_OUT');

    const line = (await api(h).post('/bag/items', { variantId: m.packSand.id, quantity: 3 })).body.data.items[0];
    expect((await api(h).patch(`/bag/items/${line.id}`, { quantity: 4 })).body.code).toBe('INSUFFICIENT_STOCK');
  });

  it('flags lines when stock drops later and leaves sold-out lines out of the totals', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await api(h).post('/bag/items', { variantId: m.packSand.id, quantity: 3 });
    await api(h).post('/bag/items', { variantId: m.jacketM.id, quantity: 2 });

    await setStock(m.packSand.id, 1);
    await setStock(m.jacketM.id, 0);
    const bag = (await api(h).get('/bag')).body.data;
    expect(bag.items.map((i: { status: string; maxStock: number }) => [i.status, i.maxStock])).toEqual([['insufficient_stock', 1], ['sold_out', 0]]);
    expect(bag.issues.map((i: { code: string }) => i.code)).toEqual(['INSUFFICIENT_STOCK', 'SOLD_OUT']);
    expect(bag.summary.subtotal).toBe(660_000); // still counts the short line at its quantity; sold out is excluded
    expect(bag.groups[1]).toMatchObject({ subtotal: 0, shipping: 0, total: 0 });
    expect(bag.canCheckout).toBe(false);
  });

  it('marks lines unavailable when a product is unpublished or its store is suspended', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await api(h).post('/bag/items', { variantId: m.packBlack.id });
    await api(h).post('/bag/items', { variantId: m.jacketM.id });
    await db.update(s.products).set({ status: 'ARCHIVED' }).where(eq(s.products.id, m.pack.product.id));
    await db.update(s.sellers).set({ status: 'SUSPENDED' }).where(eq(s.sellers.id, m.ikoyi.store.id));
    const bag = (await api(h).get('/bag')).body.data;
    expect(bag.items.map((i: { status: string }) => i.status)).toEqual(['unavailable', 'unavailable']);
    expect(bag.summary.total).toBe(0);
    const line = bag.items[0];
    expect((await api(h).patch(`/bag/items/${line.id}`, { quantity: 2 })).body.code).toBe('ITEM_NOT_AVAILABLE');
    expect((await api(h).del(`/bag/items/${line.id}`)).status).toBe(200); // removing always works
  });

  it('will not add drafts, inactive variants, unapproved stores or unknown ids', async () => {
    const m = await marketplace();
    const { h } = await customer();
    const draft = await makeProduct(m.studio.store.id, m.cat.id, 'draft-bag', [{ price: 1_000 }], { status: 'DRAFT' });
    const inactive = await makeProduct(m.studio.store.id, m.cat.id, 'old-bag', [{ price: 1_000, active: false }]);
    const pending = await makeStore('New Store', 'PENDING');
    const pendingItem = await makeProduct(pending.store.id, m.cat.id, 'pending-bag', [{ price: 1_000 }]);
    for (const id of [draft.variants[0].id, inactive.variants[0].id, pendingItem.variants[0].id, randomUUID()]) {
      const res = await api(h).post('/bag/items', { variantId: id });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('ITEM_NOT_AVAILABLE');
    }
  });
});

describe('price changes', () => {
  it('keeps telling the customer until they acknowledge, whatever else they do', async () => {
    const m = await marketplace();
    const { h } = await customer();
    const line = (await api(h).post('/bag/items', { variantId: m.jacketM.id, quantity: 1 })).body.data.items[0];
    await setPrice(m.jacketM.id, 95_000);

    for (let i = 0; i < 2; i++) { // reading twice must not clear it
      const bag = (await api(h).get('/bag')).body.data;
      expect(bag.items[0]).toMatchObject({ status: 'price_changed', previousUnitPrice: 85_000, unitPrice: 95_000, lineTotal: 95_000 });
      expect(bag.issues[0]).toMatchObject({ code: 'PRICE_CHANGED', message: 'Price changed from ₦85,000 to ₦95,000.' });
      expect(bag.summary.subtotal).toBe(95_000); // totals always use the database price
      expect(bag.canCheckout).toBe(false);
    }
    // adding more and changing the quantity don't clear it either
    expect((await api(h).post('/bag/items', { variantId: m.jacketM.id })).body.data.items[0].status).toBe('price_changed');
    expect((await api(h).patch(`/bag/items/${line.id}`, { quantity: 1 })).body.data.items[0].status).toBe('price_changed');
    const [row] = await db.select().from(s.cartItems);
    expect(row.priceSeenKobo).toBe(8_500_000);

    const ok = (await api(h).post('/bag/acknowledge-prices', { items: [{ itemId: line.id, unitPrice: 95_000 }] })).body.data;
    expect(ok.items[0].status).toBe('ok');
    expect(ok.items[0].previousUnitPrice).toBeUndefined();
    expect(ok.canCheckout).toBe(true);
  });

  it('does not accept a price the customer never saw', async () => {
    const m = await marketplace();
    const { h } = await customer();
    const line = (await api(h).post('/bag/items', { variantId: m.jacketM.id })).body.data.items[0];
    await setPrice(m.jacketM.id, 95_000);
    await api(h).get('/bag'); // customer sees ₦95,000
    await setPrice(m.jacketM.id, 99_000); // changes again before they confirm
    const bag = (await api(h).post('/bag/acknowledge-prices', { items: [{ itemId: line.id, unitPrice: 95_000 }] })).body.data;
    expect(bag.items[0]).toMatchObject({ status: 'price_changed', unitPrice: 99_000, previousUnitPrice: 85_000 });
  });

  it('reports a price drop too', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await api(h).post('/bag/items', { variantId: m.jacketM.id });
    await setPrice(m.jacketM.id, 80_000);
    expect((await api(h).get('/bag')).body.data.items[0]).toMatchObject({ status: 'price_changed', unitPrice: 80_000, previousUnitPrice: 85_000 });
  });
});

describe('coupons (preview only)', () => {
  async function bagWithBothStores() {
    const m = await marketplace();
    const c = await customer();
    await api(c.h).post('/bag/items', { variantId: m.packBlack.id, quantity: 2 });
    await api(c.h).post('/bag/items', { variantId: m.jacketM.id, quantity: 1 });
    return { m, ...c };
  }

  it('splits a KOVA-funded site-wide discount across stores, with VAT after discount', async () => {
    const { h } = await bagWithBothStores();
    await makeCoupon({ code: 'KOVA10', value: 10 });
    const res = await api(h).put('/bag/coupon', { code: 'kova10' });
    expect(res.status).toBe(200);
    const bag = res.body.data;
    expect(bag.coupon).toMatchObject({ code: 'KOVA10', valid: true, type: 'PERCENT', discountPercent: 10, discountAmount: 48_500 });
    expect(bag.groups.map((g: { discount: number; vat: number; total: number }) => [g.discount, g.vat, g.total]))
      .toEqual([[40_000, 27_000, 387_000], [8_500, 5_737.5, 87_237.5]]); // ₦5,737.50 = 573,750 kobo exactly
    expect(bag.summary).toMatchObject({ discountAmount: 48_500, taxAmount: 32_737.5, total: 474_237.5 });
    expect(JSON.stringify(bag)).not.toContain('PLATFORM'); // funding is internal
  });

  it('applies a store coupon only to that store, and refuses it when none of its items are in the bag', async () => {
    const { m, h } = await bagWithBothStores();
    await makeCoupon({ code: 'IKOYI20', value: 20, fundedBy: 'SELLER', sellerId: m.ikoyi.store.id });
    const bag = (await api(h).put('/bag/coupon', { code: 'IKOYI20' })).body.data;
    expect(bag.groups.map((g: { discount: number }) => g.discount)).toEqual([0, 17_000]);

    await makeCoupon({ code: 'OTHER15', value: 15, fundedBy: 'SHARED', platformShareBps: 5000, sellerId: (await makeStore('Other Store')).store.id });
    const res = await api(h).put('/bag/coupon', { code: 'OTHER15' });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'COUPON_NOT_APPLICABLE', message: 'This code only works on items from Other Store.' });
  });

  it('explains why a code cannot be used, and does not store it', async () => {
    const { h, u } = await bagWithBothStores();
    const day = 86_400_000;
    await makeCoupon({ code: 'OLD', endsAt: new Date(Date.now() - day) });
    await makeCoupon({ code: 'SOON', startsAt: new Date(Date.now() + day) });
    await makeCoupon({ code: 'OFF', isActive: false });
    await makeCoupon({ code: 'BIGSPEND', minSubtotalKobo: 100_000_000 });
    const gone = await makeCoupon({ code: 'GONE', maxUses: 1 });
    const mine = await makeCoupon({ code: 'ONCE', maxUsesPerUser: 1 });
    const other = await makeUser();
    const store = (await db.select().from(s.sellers).limit(1))[0];
    const otherOrder = (await makeOrder(other.id, [{ sellerId: store.id, items: [{ unitPriceKobo: 100 }] }])).order;
    const myOrder = (await makeOrder(u.id, [{ sellerId: store.id, items: [{ unitPriceKobo: 100 }] }])).order;
    await db.insert(s.couponRedemptions).values([
      { couponId: gone.id, userId: other.id, orderId: otherOrder.id, discountKobo: 1, status: 'CONFIRMED' },
      { couponId: mine.id, userId: u.id, orderId: myOrder.id, discountKobo: 1, status: 'RESERVED', expiresAt: new Date(Date.now() + 30 * 60_000) },
    ]);
    const cases: [string, string][] = [
      ['NOPE', 'COUPON_NOT_FOUND'], ['OLD', 'COUPON_EXPIRED'], ['SOON', 'COUPON_NOT_STARTED'], ['OFF', 'COUPON_INACTIVE'],
      ['BIGSPEND', 'COUPON_MIN_SUBTOTAL'], ['GONE', 'COUPON_EXHAUSTED'], ['ONCE', 'COUPON_ALREADY_USED'],
    ];
    for (const [code, expected] of cases) {
      const res = await api(h).put('/bag/coupon', { code });
      expect(res.status, code).toBe(422);
      expect(res.body.code, code).toBe(expected);
    }
    expect((await api(h).get('/bag')).body.data.coupon).toBeNull();
  });

  it('never redeems or reserves a coupon', async () => {
    const { h } = await bagWithBothStores();
    const c = await makeCoupon({ code: 'KOVA10', maxUses: 1 });
    for (let i = 0; i < 3; i++) await api(h).put('/bag/coupon', { code: 'KOVA10' });
    await api(h).get('/bag');
    expect(await db.$count(s.couponRedemptions)).toBe(0);
    const [after] = await db.select().from(s.coupons).where(eq(s.coupons.id, c.id));
    expect(after.usedCount).toBe(0);
    // another customer can still preview the single-use code
    const other = await customer();
    await api(other.h).post('/bag/items', { variantId: (await db.select().from(s.productVariants).limit(1))[0].id });
    expect((await api(other.h).put('/bag/coupon', { code: 'KOVA10' })).status).toBe(200);
  });

  it('drops a coupon from the totals if it stops being valid, and says why', async () => {
    const { h } = await bagWithBothStores();
    await makeCoupon({ code: 'KOVA10' });
    await api(h).put('/bag/coupon', { code: 'KOVA10' });
    await db.update(s.coupons).set({ isActive: false }).where(eq(s.coupons.code, 'KOVA10'));
    const bag = (await api(h).get('/bag')).body.data;
    expect(bag.coupon).toMatchObject({ code: 'KOVA10', valid: false, reason: 'COUPON_INACTIVE', discountAmount: 0 });
    expect(bag.summary.discountAmount).toBe(0);
    expect((await api(h).del('/bag/coupon')).body.data.coupon).toBeNull();
  });

  it('limits coupon attempts to stop code guessing', async () => {
    const { h } = await bagWithBothStores();
    for (let i = 0; i < 10; i++) expect((await api(h).put('/bag/coupon', { code: `GUESS${i}` })).status).toBe(422);
    const res = await api(h).put('/bag/coupon', { code: 'GUESS10' });
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('delivery', () => {
  it('offers domestic options at home and charges the chosen one per store', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await api(h).post('/bag/items', { variantId: m.packBlack.id, quantity: 2 });
    await api(h).post('/bag/items', { variantId: m.jacketM.id });
    let bag = (await api(h).get('/bag')).body.data;
    expect(bag.shippingMethods.map((r: { id: string }) => r.id)).toEqual(['standard', 'express']); // retired rate hidden
    expect(bag.shippingMethod.id).toBe('standard');

    bag = (await api(h).put('/bag/delivery', { method: 'express' })).body.data;
    expect(bag.groups.map((g: { shipping: number }) => g.shipping)).toEqual([12_000, 12_000]);
    expect(bag.summary.shippingCost).toBe(24_000);
    expect((await api(h).put('/bag/delivery', { method: 'old-rate' })).status).toBe(422);
  });

  it('switches to international delivery with zero-rated VAT abroad', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await api(h).post('/bag/items', { variantId: m.jacketM.id });
    const bag = (await api(h).put('/bag/delivery', { country: 'Ghana' })).body.data;
    expect(bag.destination).toEqual({ country: 'Ghana', isInternational: true });
    expect(bag.shippingMethod.id).toBe('international');
    expect(bag.shippingMethods.map((r: { id: string }) => r.id)).toEqual(['international']);
    expect(bag.summary).toMatchObject({ subtotal: 85_000, shippingCost: 95_000, taxAmount: 0, total: 180_000, vatLabel: 'VAT (0%, export)' });
    expect((await api(h).put('/bag/delivery', { method: 'express' })).body.code).toBe('DELIVERY_METHOD_UNAVAILABLE');
    const home = (await api(h).put('/bag/delivery', { country: 'nigeria' })).body.data;
    expect(home.destination.country).toBe('Nigeria');
    expect(home.shippingMethod.id).toBe('standard');
  });
});

describe('access control and store isolation', () => {
  it('requires sign-in for every bag and wishlist endpoint', async () => {
    const id = randomUUID();
    const calls = [
      request(app).get('/api/v1/bag'), request(app).post('/api/v1/bag/items').send({ variantId: id }),
      request(app).patch(`/api/v1/bag/items/${id}`).send({ quantity: 1 }), request(app).delete(`/api/v1/bag/items/${id}`),
      request(app).delete('/api/v1/bag'), request(app).put('/api/v1/bag/delivery').send({ method: 'express' }),
      request(app).put('/api/v1/bag/coupon').send({ code: 'KOVA10' }), request(app).post('/api/v1/bag/acknowledge-prices').send({ items: [] }),
      request(app).get('/api/v1/wishlist'), request(app).post('/api/v1/wishlist').send({ productId: id }), request(app).delete(`/api/v1/wishlist/${id}`),
    ];
    for (const res of await Promise.all(calls)) expect(res.status).toBe(401);
  });

  it("cannot see, change or remove another customer's bag lines", async () => {
    const m = await marketplace();
    const ada = await customer();
    const tunde = await customer();
    const adaLine = (await api(ada.h).post('/bag/items', { variantId: m.packBlack.id, quantity: 2 })).body.data.items[0];

    expect((await api(tunde.h).get('/bag')).body.data.items).toEqual([]);
    expect((await api(tunde.h).patch(`/bag/items/${adaLine.id}`, { quantity: 1 })).status).toBe(404);
    expect((await api(tunde.h).del(`/bag/items/${adaLine.id}`)).status).toBe(404);
    await api(tunde.h).post('/bag/acknowledge-prices', { items: [{ itemId: adaLine.id, unitPrice: 1 }] });
    await api(tunde.h).del('/bag');
    const adaBag = (await api(ada.h).get('/bag')).body.data;
    expect(adaBag.items).toHaveLength(1);
    expect(adaBag.items[0].quantity).toBe(2);
  });

  it("never exposes store ids, owners, commission, contacts or exact stock", async () => {
    const m = await marketplace();
    const { h } = await customer();
    const body = JSON.stringify((await api(h).post('/bag/items', { variantId: m.packBlack.id })).body);
    for (const leak of [m.studio.store.id, m.studio.owner.id, m.studio.owner.email, 'commission', 'contactEmail', '@stores.test', '"stock"', 'sellerId', 'userId']) {
      expect(body, leak).not.toContain(leak);
    }
    expect(JSON.parse(body).data.items[0].maxStock).toBe(10);
  });

  it("lets a store owner buy their own product, marked for review, and keeps each owner's bag private", async () => {
    const m = await marketplace();
    const owner = await as(m.studio.owner.email);
    const own = (await api(owner).post('/bag/items', { variantId: m.packBlack.id })).body.data;
    expect(own.items[0].ownStore).toBe(true);
    const otherStore = (await api(owner).post('/bag/items', { variantId: m.jacketM.id })).body.data.items[1];
    expect(otherStore.ownStore).toBeUndefined();

    const shopper = await customer();
    expect((await api(shopper.h).post('/bag/items', { variantId: m.packBlack.id })).body.data.items[0].ownStore).toBeUndefined();
    // The other store's owner sees only their own (empty) bag
    const ikoyiOwner = await as(m.ikoyi.owner.email);
    expect((await api(ikoyiOwner).get('/bag')).body.data.items).toEqual([]);
  });
});

describe('wishlist', () => {
  it('adds once, ignores duplicates, lists and removes', async () => {
    const m = await marketplace();
    const { h, u } = await customer();
    const first = await api(h).post('/wishlist', { productId: m.pack.product.id });
    expect(first.status).toBe(201);
    expect(first.body.data).toEqual({ productId: m.pack.product.id, added: true });
    const again = await api(h).post('/wishlist', { productId: m.pack.product.id });
    expect(again.status).toBe(200);
    expect(again.body.data.added).toBe(false);
    await Promise.all([1, 2, 3].map(() => api(h).post('/wishlist', { productId: m.jacket.product.id })));
    expect(await db.$count(s.wishlistItems, eq(s.wishlistItems.userId, u.id))).toBe(2);

    const list = (await api(h).get('/wishlist')).body.data;
    expect(list.map((w: { productId: string }) => w.productId).sort()).toEqual([m.pack.product.id, m.jacket.product.id].sort());
    expect(list[0]).toMatchObject({ available: true, product: { name: expect.any(String), price: expect.any(Number) } });

    expect((await api(h).del(`/wishlist/${m.pack.product.id}`)).body.data.removed).toBe(true);
    expect((await api(h).del(`/wishlist/${m.pack.product.id}`)).body.data.removed).toBe(false);
  });

  it('keeps products that stop being on sale as unavailable, without prices', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await api(h).post('/wishlist', { productId: m.jacket.product.id });
    await db.update(s.sellers).set({ status: 'SUSPENDED' }).where(eq(s.sellers.id, m.ikoyi.store.id));
    const [item] = (await api(h).get('/wishlist')).body.data;
    expect(item).toMatchObject({ available: false, product: { id: m.jacket.product.id, name: 'field jacket', slug: 'field-jacket', image: '/img/field-jacket-m.jpg'.replace('-m', '') } });
    expect(item.product.price).toBeUndefined();
    expect(item.product.variants).toBeUndefined();
  });

  it('drops products a store deletes, and refuses products that are not on sale', async () => {
    const m = await marketplace();
    const { h } = await customer();
    await api(h).post('/wishlist', { productId: m.jacket.product.id });
    await db.delete(s.products).where(eq(s.products.id, m.jacket.product.id));
    expect((await api(h).get('/wishlist')).body.data).toEqual([]);

    const draft = await makeProduct(m.studio.store.id, m.cat.id, 'draft-bag', [{ price: 1_000 }], { status: 'DRAFT' });
    for (const id of [draft.product.id, randomUUID()]) {
      expect((await api(h).post('/wishlist', { productId: id })).body.code).toBe('PRODUCT_NOT_FOUND');
    }
    expect((await api(h).post('/wishlist', { productId: 'not-a-uuid' })).status).toBe(422);
  });

  it("keeps each customer's wishlist private", async () => {
    const m = await marketplace();
    const ada = await customer();
    const tunde = await customer();
    await api(ada.h).post('/wishlist', { productId: m.pack.product.id });
    expect((await api(tunde.h).get('/wishlist')).body.data).toEqual([]);
    expect((await api(tunde.h).del(`/wishlist/${m.pack.product.id}`)).body.data.removed).toBe(false);
    expect((await api(ada.h).get('/wishlist')).body.data).toHaveLength(1);
  });
});

it('database refuses a store-funded coupon with no store, and a shared coupon with no split', async () => {
  await expect(makeCoupon({ code: 'BAD1', fundedBy: 'SELLER' })).rejects.toThrow();
  const { store } = await makeStore('Split Store');
  await expect(makeCoupon({ code: 'BAD2', fundedBy: 'SHARED', sellerId: store.id })).rejects.toThrow();
  await expect(makeCoupon({ code: 'BAD3', fundedBy: 'SHARED', sellerId: store.id, platformShareBps: 10_000 })).rejects.toThrow();
  await expect(makeCoupon({ code: 'BAD4', fundedBy: 'PLATFORM', platformShareBps: 5000 })).rejects.toThrow();
  expect((await makeCoupon({ code: 'OK1', fundedBy: 'SHARED', sellerId: store.id, platformShareBps: 5000 })).platformShareBps).toBe(5000);
});
