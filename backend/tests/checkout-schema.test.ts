/**
 * Migration 0005_checkout: database rules from the approved design (docs/checkout-and-orders.md).
 * Sections 4 (stock holds), 6 (idempotency), 7 and 7a (order money and the commit-time check), 2a (outbox), 11.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db, pool } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { closeConnections, makeUser, resetDatabase } from './helpers.js';
import { makeCategory, makeOrder, makeProduct, makeStore } from './fixtures.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

/** Postgres error code of a rejected promise (Drizzle wraps driver errors in `cause`). */
async function pgError(p: Promise<unknown>) {
  try { await p; } catch (e) {
    const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
    return { code: err.cause?.code ?? err.code, message: err.cause?.message ?? err.message ?? '' };
  }
  return null;
}
const CHECK = '23514', FK = '23503', UNIQUE = '23505';

async function twoStoreOrder() {
  const buyer = await makeUser();
  const a = await makeStore('Store A');
  const b = await makeStore('Store B');
  const made = await makeOrder(buyer.id, [
    { sellerId: a.store.id, items: [{ unitPriceKobo: 20_000_000, quantity: 2 }], vatKobo: 3_000_000 },
    { sellerId: b.store.id, items: [{ unitPriceKobo: 8_500_000 }], shippingKobo: 500_000, vatKobo: 637_500 },
  ]);
  return { buyer, a, b, ...made };
}

const orderMoney = async (id: string) => {
  const [o] = await db.select().from(s.orders).where(eq(s.orders.id, id));
  return o;
};

describe('commit-time order money check (section 7a)', () => {
  it('accepts a consistent multi-store order', async () => {
    const { order } = await twoStoreOrder();
    expect((await orderMoney(order.id)).totalKobo).toBe(40_000_000 + 3_000_000 + 8_500_000 + 500_000 + 637_500);
  });

  it('rejects at commit every edit that breaks the money relationships', async () => {
    const { order, sellerOrders } = await twoStoreOrder();
    const [soA, soB] = sellerOrders;
    const items = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, order.id));
    const itemA = items.find((i) => i.sellerOrderId === soA.id)!;
    const itemB = items.find((i) => i.sellerOrderId === soB.id)!;
    const other = await makeOrder((await makeUser()).id, [{ sellerId: soB.sellerId, items: [{ unitPriceKobo: 100 }] }]);

    const cases: [string, (tx: typeof db) => Promise<unknown>][] = [
      ['order total changed', (tx) => tx.update(s.orders).set({ subtotalKobo: sql`subtotal_kobo + 1`, totalKobo: sql`total_kobo + 1` }).where(eq(s.orders.id, order.id))],
      ['store discount changed', (tx) => tx.update(s.sellerOrders).set({ discountKobo: 100, totalKobo: sql`total_kobo - 100` }).where(eq(s.sellerOrders.id, soB.id))],
      ['item quantity and line total changed', (tx) => tx.update(s.orderItems).set({ quantity: 3, lineTotalKobo: 60_000_000 }).where(eq(s.orderItems.id, itemA.id))],
      ['item deleted', (tx) => tx.delete(s.orderItems).where(eq(s.orderItems.id, itemB.id))],
      ['store order deleted with its items', async (tx) => {
        await tx.delete(s.orderItems).where(eq(s.orderItems.id, itemB.id));
        await tx.delete(s.sellerOrders).where(eq(s.sellerOrders.id, soB.id));
      }],
      ["item filed under another order's store order", (tx) => tx.update(s.orderItems).set({ sellerOrderId: other.sellerOrders[0].id }).where(eq(s.orderItems.id, itemB.id))],
      ['item moved to another order without its store order', (tx) => tx.update(s.orderItems).set({ orderId: other.order.id }).where(eq(s.orderItems.id, itemB.id))],
    ];
    for (const [label, edit] of cases) {
      const err = await pgError(db.transaction(async (tx) => { await edit(tx as unknown as typeof db); }));
      expect(err?.code, label).toBe(CHECK);
    }
    // nothing above was saved
    expect((await orderMoney(order.id)).totalKobo).toBe(52_637_500);
    expect(await db.$count(s.orderItems, eq(s.orderItems.orderId, order.id))).toBe(2);
  });

  it('rejects an order saved without store orders', async () => {
    const buyer = await makeUser();
    const err = await pgError(db.insert(s.orders).values({
      orderNumber: 'KV-EMPTY', userId: buyer.id, idempotencyKey: 'e', shipFirstName: 'A', shipLastName: 'O', shipPhone: '+234',
      shipEmail: 'a@t.ng', shipAddressLine1: 'x', shipCity: 'Ikeja', shipState: 'Lagos', shipCountry: 'Nigeria',
      shippingRateCode: 'standard', shippingRateName: 'S', vatRateBps: 750, reservedUntil: new Date(),
      subtotalKobo: 0, discountKobo: 0, shippingKobo: 0, vatKobo: 0, totalKobo: 0,
    }));
    expect(err?.code).toBe(CHECK);
    expect(err?.message).toContain('has no store orders');
  });

  it('allows status changes, consistent multi-row edits and deleting a whole order', async () => {
    const { order, sellerOrders } = await twoStoreOrder();
    await db.update(s.orders).set({ status: 'CANCELLED', cancelReason: 'customer' }).where(eq(s.orders.id, order.id));
    await db.transaction(async (tx) => {
      await tx.update(s.orderItems).set({ quantity: 1, lineTotalKobo: 20_000_000 }).where(eq(s.orderItems.sellerOrderId, sellerOrders[0].id));
      await tx.update(s.sellerOrders).set({ subtotalKobo: 20_000_000, vatKobo: 1_500_000, totalKobo: 21_500_000 }).where(eq(s.sellerOrders.id, sellerOrders[0].id));
      await tx.update(s.orders).set({ subtotalKobo: 28_500_000, vatKobo: 2_137_500, totalKobo: 31_137_500 }).where(eq(s.orders.id, order.id));
    });
    expect((await orderMoney(order.id)).totalKobo).toBe(31_137_500);
    await db.delete(s.orders).where(eq(s.orders.id, order.id));
    expect(await db.$count(s.sellerOrders)).toBe(0);
  });

  it('checks both orders when a store order moves between them', async () => {
    const buyer = await makeUser();
    const [a, b, c] = [await makeStore('A'), await makeStore('B'), await makeStore('C')];
    const one = await makeOrder(buyer.id, [{ sellerId: a.store.id, items: [{ unitPriceKobo: 10_000_000 }] }, { sellerId: b.store.id, items: [{ unitPriceKobo: 5 }] }]);
    const two = await makeOrder(buyer.id, [{ sellerId: c.store.id, items: [{ unitPriceKobo: 5_000_000 }] }]);
    const moveA = async (tx: typeof db, fixNew: boolean, fixOld: boolean) => {
      const so = one.sellerOrders[0];
      await tx.update(s.sellerOrders).set({ orderId: two.order.id }).where(eq(s.sellerOrders.id, so.id));
      await tx.update(s.orderItems).set({ orderId: two.order.id }).where(eq(s.orderItems.sellerOrderId, so.id));
      if (fixNew) await tx.update(s.orders).set({ subtotalKobo: sql`subtotal_kobo + 10000000`, totalKobo: sql`total_kobo + 10000000` }).where(eq(s.orders.id, two.order.id));
      if (fixOld) await tx.update(s.orders).set({ subtotalKobo: sql`subtotal_kobo - 10000000`, totalKobo: sql`total_kobo - 10000000` }).where(eq(s.orders.id, one.order.id));
    };
    const oldOnlyWrong = await pgError(db.transaction((tx) => moveA(tx as unknown as typeof db, true, false)));
    expect(oldOnlyWrong?.message).toContain(one.order.id); // the order it left was checked
    const newOnlyWrong = await pgError(db.transaction((tx) => moveA(tx as unknown as typeof db, false, true)));
    expect(newOnlyWrong?.message).toContain(two.order.id); // the order it joined was checked
    await db.transaction((tx) => moveA(tx as unknown as typeof db, true, true));
    expect((await orderMoney(two.order.id)).totalKobo).toBe(15_000_000);
  });

  it('puts concurrent checks of one order in sequence (write skew is rejected)', async () => {
    const buyer = await makeUser();
    const [a, b] = [await makeStore('A'), await makeStore('B')];
    // two ₦0 store orders: removing either alone is valid; removing both leaves an order with none
    const { order, sellerOrders } = await makeOrder(buyer.id, [
      { sellerId: a.store.id, items: [{ unitPriceKobo: 0 }] }, { sellerId: b.store.id, items: [{ unitPriceKobo: 0 }] },
    ]);
    const [c1, c2] = [await pool.connect(), await pool.connect()];
    try {
      const remove = async (c: typeof c1, soId: string) => {
        await c.query('BEGIN');
        await c.query('DELETE FROM order_items WHERE seller_order_id = $1', [soId]);
        await c.query('DELETE FROM seller_orders WHERE id = $1', [soId]);
        await c.query('SET CONSTRAINTS ALL IMMEDIATE'); // run the commit-time check now, before the other commits
      };
      await remove(c1, sellerOrders[0].id); // c1's check passes and holds the order lock
      const second = remove(c2, sellerOrders[1].id).then(() => 'passed', (e: Error) => e.message); // waits for the lock
      await new Promise((r) => setTimeout(r, 300));
      await c1.query('COMMIT');
      expect(await second).toContain('has no store orders');
      await c2.query('ROLLBACK');
    } finally { c1.release(); c2.release(); }
    expect(await db.$count(s.sellerOrders, eq(s.sellerOrders.orderId, order.id))).toBe(1);
  });

  it('moves store orders between two orders in opposite directions at the same time without deadlock', async () => {
    const buyer = await makeUser();
    const st = await Promise.all(['A', 'B', 'C', 'D'].map((n) => makeStore(`Store ${n}`)));
    const one = await makeOrder(buyer.id, [{ sellerId: st[0].store.id, items: [{ unitPriceKobo: 1_000 }] }, { sellerId: st[1].store.id, items: [{ unitPriceKobo: 0 }] }]);
    const two = await makeOrder(buyer.id, [{ sellerId: st[2].store.id, items: [{ unitPriceKobo: 500 }] }, { sellerId: st[3].store.id, items: [{ unitPriceKobo: 0 }] }]);
    const move = (soId: string, to: string) => db.transaction(async (tx) => {
      await tx.update(s.sellerOrders).set({ orderId: to }).where(eq(s.sellerOrders.id, soId));
      await tx.update(s.orderItems).set({ orderId: to }).where(eq(s.orderItems.sellerOrderId, soId));
    });
    const results = await Promise.allSettled([move(one.sellerOrders[1].id, two.order.id), move(two.sellerOrders[1].id, one.order.id)]);
    for (const r of results) expect(r.status === 'fulfilled' ? 'ok' : String((r.reason as Error)?.message)).not.toContain('deadlock');
    for (const id of [one.order.id, two.order.id]) await db.execute(sql`SELECT check_order_money(${id})`); // final state consistent
  });
});

describe('stock availability (section 4)', () => {
  it('counts only ACTIVE holds that have not expired at the given time', async () => {
    const { store } = await makeStore('Store');
    const cat = await makeCategory();
    const { variants } = await makeProduct(store.id, cat.id, 'pack', [{ price: 1_000, stock: 5 }]);
    const v = variants[0].id;
    const buyer = await makeUser();
    const order = async () => (await makeOrder(buyer.id, [{ sellerId: store.id, items: [{ unitPriceKobo: 100_000 }] }])).order.id;
    const in10min = new Date(Date.now() + 10 * 60_000);
    await db.insert(s.stockReservations).values([
      { variantId: v, orderId: await order(), quantity: 2, expiresAt: in10min },
      { variantId: v, orderId: await order(), quantity: 1, expiresAt: new Date(Date.now() - 1_000) }, // expired, not yet tidied
      { variantId: v, orderId: await order(), quantity: 1, expiresAt: in10min, status: 'RELEASED' },
      { variantId: v, orderId: await order(), quantity: 1, expiresAt: in10min, status: 'CONSUMED' },
    ]);
    const at = async (t: Date) => (await db.execute(sql`SELECT variant_available(${v}, ${t.toISOString()}::timestamptz) AS n`)).rows[0].n;
    expect(await at(new Date())).toBe(3); // 5 − 2 active
    expect(await at(new Date(in10min.getTime() - 1))).toBe(3);
    expect(await at(in10min)).toBe(5); // hold stops counting exactly at its expiry time
  });
});

describe('table rules added by 0005', () => {
  it('stock holds: 1 to 10 units, one per order and variant, real order required, removed with the order', async () => {
    const { store } = await makeStore('Store');
    const cat = await makeCategory();
    const { variants } = await makeProduct(store.id, cat.id, 'pack', [{ price: 1_000 }]);
    const { order } = await makeOrder((await makeUser()).id, [{ sellerId: store.id, items: [{ unitPriceKobo: 100_000 }] }]);
    const hold = { variantId: variants[0].id, orderId: order.id, expiresAt: new Date(Date.now() + 60_000) };
    expect((await pgError(db.insert(s.stockReservations).values({ ...hold, quantity: 0 })))?.code).toBe(CHECK);
    expect((await pgError(db.insert(s.stockReservations).values({ ...hold, quantity: 11 })))?.code).toBe(CHECK);
    expect((await pgError(db.insert(s.stockReservations).values({ ...hold, orderId: randomUUID(), quantity: 1 })))?.code).toBe(FK);
    await db.insert(s.stockReservations).values({ ...hold, quantity: 1 });
    expect((await pgError(db.insert(s.stockReservations).values({ ...hold, quantity: 1 })))?.code).toBe(UNIQUE);
    await db.delete(s.orders).where(eq(s.orders.id, order.id));
    expect(await db.$count(s.stockReservations)).toBe(0);
  });

  it('coupon uses must belong to a real order', async () => {
    const [coupon] = await db.insert(s.coupons).values({ code: 'K10', description: 'x', type: 'PERCENT', value: 10 }).returning();
    const u = await makeUser();
    const err = await pgError(db.insert(s.couponRedemptions).values({ couponId: coupon.id, userId: u.id, orderId: randomUUID(), discountKobo: 1 }));
    expect(err?.code).toBe(FK);
  });

  it('checkout idempotency keys are permanent and point at a real order', async () => {
    const u = await makeUser();
    const later = new Date(Date.now() + 86_400_000);
    expect((await pgError(db.insert(s.idempotencyKeys).values({ userId: u.id, scope: 'checkout', key: 'a', requestHash: 'h', expiresAt: later })))?.code).toBe(CHECK);
    await db.insert(s.idempotencyKeys).values({ userId: u.id, scope: 'payment_start', key: 'a', requestHash: 'h', expiresAt: later }); // other scopes may expire
    expect((await pgError(db.insert(s.idempotencyKeys).values({ userId: u.id, scope: 'checkout', key: 'b', requestHash: 'h', orderId: randomUUID() })))?.code).toBe(FK);
  });

  it('store orders: totals add up, discount within subtotal, commission amount may be empty', async () => {
    const { order, sellerOrders } = await twoStoreOrder();
    const so = sellerOrders[0];
    expect(so.commissionKobo).toBeNull();
    expect(so.commissionBps).toBe(1000);
    expect((await pgError(db.update(s.sellerOrders).set({ totalKobo: 1 }).where(eq(s.sellerOrders.id, so.id))))?.code).toBe(CHECK);
    expect((await pgError(db.update(s.sellerOrders).set({ discountKobo: so.subtotalKobo + 1, totalKobo: so.totalKobo - so.subtotalKobo - 1 }).where(eq(s.sellerOrders.id, so.id))))?.code).toBe(CHECK);
    expect(order.vatOnDelivery).toBe(false);
  });

  it('caps a unit price at ₦1 billion', async () => {
    const { store } = await makeStore('Store');
    const cat = await makeCategory();
    const { variants } = await makeProduct(store.id, cat.id, 'pack', [{ price: 1_000 }]);
    await db.update(s.productVariants).set({ priceKobo: 100_000_000_000 }).where(eq(s.productVariants.id, variants[0].id));
    const err = await pgError(db.update(s.productVariants).set({ priceKobo: 100_000_000_001 }).where(eq(s.productVariants.id, variants[0].id)));
    expect(err?.code).toBe(CHECK);
  });

  it('outbox: lease fields set exactly when an event is being sent', async () => {
    const base = { type: 'order.created', aggregateId: randomUUID(), payload: {} };
    const soon = new Date(Date.now() + 120_000);
    const invalid = [
      { status: 'SENDING' as const, leaseOwner: 'w1' },
      { status: 'SENDING' as const, leaseUntil: soon },
      { status: 'PENDING' as const, leaseOwner: 'w1' },
      { status: 'FAILED' as const, leaseUntil: soon },
      { status: 'PENDING' as const, attempts: -1 },
    ];
    for (const row of invalid) expect((await pgError(db.insert(s.outboxEvents).values({ ...base, ...row })))?.code, JSON.stringify(row)).toBe(CHECK);
    await db.insert(s.outboxEvents).values({ ...base, status: 'SENDING', leaseOwner: 'w1', leaseUntil: soon });
    await db.insert(s.outboxEvents).values(base);
    expect(await db.$count(s.outboxEvents)).toBe(2);
  });

  it('same-day delivery can be limited to Lagos', async () => {
    await db.insert(s.shippingRates).values({ code: 'priority', name: 'Same-Day Lagos', carrierLabel: 'x', etaLabel: 'x', zone: 'DOMESTIC', priceKobo: 1_500_000, allowedStates: ['Lagos'] });
    const [rate] = await db.select().from(s.shippingRates).where(eq(s.shippingRates.code, 'priority'));
    expect(rate.allowedStates).toEqual(['Lagos']);
  });
});
