/**
 * Seller portal build step 4: stock adjustments, the ledger and the inventory list (gate S3, plan section 9).
 * After every test: for every variant, stock equals the ledger sum, each line follows from the one before it, and the
 * numbers are 1, 2, 3 with no gap.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import request from 'supertest';
import { pool } from '../src/db/client.js';
import * as stores from '../src/modules/admin/sellers.service.js';
import * as review from '../src/modules/admin/products.service.js';
import { sweepExpiredOrders } from '../src/modules/orders/expiry.service.js';
import * as inventory from '../src/modules/seller/inventory.service.js';
import { listInventoryQuery } from '../src/modules/seller/inventory.schemas.js';
import * as products from '../src/modules/seller/products.service.js';
import * as variants from '../src/modules/seller/variants.service.js';
import { findMembership, type StoreContext } from '../src/modules/seller/store-context.js';
import { makeRates } from './fixtures.js';
import { app, closeConnections, resetDatabase } from './helpers.js';
import {
  adminUser, api, auditRows, buyerWith, clearLimit, customer, inOrder, member, productIn, setStore, settle, shop, short, snapshot, variantRow, waitUntilBlocked,
  type Outcome,
} from './seller-helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

async function ledgerProblems() {
  const { rows } = await pool.query(`
    WITH m AS (SELECT *, lag(stock_after, 1, 0) OVER w AS before, row_number() OVER w AS n FROM inventory_movements WINDOW w AS (PARTITION BY variant_id ORDER BY movement_no))
    SELECT v.sku, v.stock, COALESCE(sum(m.delta), 0)::int AS ledger, COALESCE(bool_and(m.stock_after = m.before + m.delta), true) AS chain, COALESCE(bool_and(m.n = m.movement_no), true) AS numbered
    FROM product_variants v LEFT JOIN m ON m.variant_id = v.id GROUP BY v.id`);
  return rows.filter((r) => r.stock !== r.ledger || !r.chain || !r.numbered);
}
afterEach(async () => { expect(await ledgerProblems()).toEqual([]); });

type Body = { delta: number; reason: 'RESTOCK' | 'RETURNED' | 'DAMAGED' | 'CORRECTION'; note?: string | null; expectedStock?: number };
const ctxOf = async (userId: string) => (await findMembership(userId)) as StoreContext;
/** Call the service directly, as the store's own user, with a new request id unless one is given */
const adjust = (ctx: StoreContext, f: { id: string; variantId: string }, body: Body, hooks: object = {}, id: string = randomUUID(), variantId = f.variantId) =>
  inventory.adjustStock(ctx, f.id, variantId, { userId: ctx.userId }, id, { note: null, ...body }, hooks);
/** The same through the API */
const post = (h: Record<string, string>, variantId: string, body: object, id: string | null = randomUUID()) => {
  const r = api().post(`/api/v1/seller/variants/${variantId}/stock-adjustments`).set(h);
  return (id === null ? r : r.set('Idempotency-Key', id)).send(body);
};
const movements = (h: Record<string, string>, variantId: string, query = '') => api().get(`/api/v1/seller/variants/${variantId}/stock-movements${query}`).set(h);
const list = (h: Record<string, string>, query = '') => api().get(`/api/v1/seller/inventory${query}`).set(h);
const fix = (delta: number, more: object = {}): Body => ({ delta, reason: 'CORRECTION', note: 'Counted again', ...more });
const ledger = async (variantId: string) => (await pool.query('SELECT * FROM inventory_movements WHERE variant_id = $1 ORDER BY movement_no', [variantId])).rows;

/** An approved store with one live product whose first variant has `stock` units, entered through the ledger */
async function stocked(stock = 10, status = 'ACTIVE') {
  const s = await shop();
  const f = await productIn(s.sellerId, status);
  const ctx = await ctxOf(s.user.id);
  if (stock) await adjust(ctx, f, { delta: stock, reason: 'RESTOCK' });
  return { s, f, ctx, h: s.h };
}
/** The same, with a real unpaid order holding `quantity` units */
async function held(stock: number, quantity: number) {
  await makeRates();
  const x = await stocked(stock);
  const buyer = await buyerWith(x.f.variantId, quantity);
  const order = await buyer.checkout(await buyer.total());
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  return { ...x, buyer, orderNumber: order.body.data.orderNumber as string };
}

/** A connection of its own, given back even when the test fails, so one failure cannot block the tests after it */
async function withClient<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    return await fn(c);
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    c.release();
  }
}

describe('reasons, notes and limits', () => {
  it('every reason in every direction: the answer, the ledger line and the audit row', async () => {
    const { s, f, h } = await stocked(50);
    const cases: [string, number, number, string?][] = [
      ['RESTOCK', 5, 201], ['RESTOCK', -5, 422, 'ADJUSTMENT_DIRECTION_INVALID'], ['RETURNED', 1, 201], ['RETURNED', -1, 422, 'ADJUSTMENT_DIRECTION_INVALID'],
      ['DAMAGED', -2, 201], ['DAMAGED', 2, 422, 'ADJUSTMENT_DIRECTION_INVALID'], ['CORRECTION', 3, 201], ['CORRECTION', -3, 201],
      ['OPENING', 5, 422, 'VALIDATION_FAILED'], ['SALE', -1, 422, 'VALIDATION_FAILED'], ['restock', 5, 422, 'VALIDATION_FAILED'],
    ];
    let stock = 50;
    for (const [reason, delta, status, code] of cases) {
      const before = status === 201 ? null : await snapshot();
      const res = await post(h, f.variantId, { reason, delta, note: 'Because' });
      expect([res.status, res.body.code], `${reason} ${delta}`).toEqual([status, code]);
      if (before) { expect(await snapshot()).toEqual(before); continue; }
      stock += delta;
      const { movement, ...rest } = res.body.data;
      expect(rest).toEqual({ variantId: f.variantId, stock, held: 0, available: stock, lowStock: false, repeated: false });
      expect(movement).toEqual({ number: expect.any(Number), delta, stockAfter: stock, reason, note: 'Because', createdAt: expect.any(String), by: `${s.user.firstName} ${s.user.lastName}` });
      const audit = (await auditRows(s.sellerId, 'stock_adjusted')).at(-1)!;
      const line = (await ledger(f.variantId)).at(-1);
      expect(audit).toMatchObject({ userId: s.user.id, sellerId: s.sellerId });
      expect(audit.meta).toEqual({ productId: f.id, variantId: f.variantId, movementId: line.id, delta, reason, stockBefore: stock - delta, stockAfter: stock });
      expect((await variantRow(f.variantId)).stock).toBe(stock);
    }
  });

  it('the database refuses a wrong direction too, whoever writes it', async () => {
    const { s, f } = await stocked(5);
    for (const [reason, delta] of [['RESTOCK', -1], ['RETURNED', -1], ['DAMAGED', 1], ['OPENING', -1], ['CORRECTION', 0]]) {
      const o = await settle(pool.query('INSERT INTO inventory_movements (variant_id, seller_id, delta, stock_after, reason) VALUES ($1, $2, $3, 5, $4)', [f.variantId, s.sellerId, delta, reason]));
      expect(short(o).trim(), `${reason} ${delta}`).toBe('23514');
    }
  });

  it('body rules: whole numbers, note, unknown fields; nothing is written', async () => {
    const { f, h } = await stocked(5);
    const good = { delta: 1, reason: 'RESTOCK' };
    const bad: [object, string][] = [
      [{ ...good, delta: 0 }, 'delta'], [{ ...good, delta: 1.5 }, 'delta'], [{ ...good, delta: '1' }, 'delta'], [{ ...good, delta: 100_001 }, 'delta'], [{ ...good, delta: 1e308 }, 'delta'],
      [{ delta: 1 }, 'reason'], [{ delta: -1, reason: 'DAMAGED' }, 'note'], [{ delta: 1, reason: 'CORRECTION', note: '   ' }, 'note'], [{ ...good, note: 'a'.repeat(201) }, 'note'],
      [{ ...good, note: 'two\nlines' }, 'note'], [{ ...good, note: 'nul\0' }, 'note'], [{ ...good, note: 'half \ud800' }, 'note'],
      [{ ...good, expectedStock: -1 }, 'expectedStock'], [{ ...good, expectedStock: 100_001 }, 'expectedStock'], [{ ...good, expectedStock: null }, 'expectedStock'],
      [{ ...good, stock: 9 }, '_'], [{ ...good, sellerId: randomUUID() }, '_'],
    ];
    const before = await snapshot();
    for (const [body, field] of bad) {
      const res = await post(h, f.variantId, body);
      expect([res.status, res.body.code], JSON.stringify(body)).toEqual([422, 'VALIDATION_FAILED']);
      expect(Object.keys(res.body.fieldErrors)).toContain(field);
    }
    expect(await snapshot()).toEqual(before);
    expect((await post(h, f.variantId, { ...good, note: '' })).body.data.movement.note).toBeNull();
    expect((await post(h, f.variantId, { ...good, note: 'b'.repeat(200) })).status).toBe(201);
  });

  it('stock stays from 0 to 100,000', async () => {
    const { f, h } = await stocked(1);
    const tooLow = await post(h, f.variantId, fix(-2));
    expect([tooLow.status, tooLow.body.code, tooLow.body.stock, tooLow.body.held]).toEqual([409, 'STOCK_BELOW_HELD', 1, 0]);
    expect((await post(h, f.variantId, fix(-1))).body.data.stock).toBe(0);
    expect((await post(h, f.variantId, fix(1))).body.data.stock).toBe(1);
    const over = await post(h, f.variantId, fix(100_000));
    expect([over.status, over.body.code, Object.keys(over.body.fieldErrors)]).toEqual([422, 'VALIDATION_FAILED', ['delta']]);
    expect((await post(h, f.variantId, fix(99_999))).body.data.stock).toBe(100_000);
    expect((await post(h, f.variantId, fix(1))).status).toBe(422);
    expect((await variantRow(f.variantId)).stock).toBe(100_000);
  });
});

describe('units held for unpaid orders', () => {
  it('stock can go down to the held number and not one below; the refusal shows the numbers', async () => {
    const { f, h } = await held(10, 4);
    const low = await post(h, f.variantId, fix(-7));
    expect([low.status, low.body.code]).toEqual([409, 'STOCK_BELOW_HELD']);
    expect(low.body).toMatchObject({ stock: 10, held: 4, available: 6 });
    expect((await post(h, f.variantId, fix(-6))).body.data).toMatchObject({ stock: 4, held: 4, available: 0, lowStock: true });
    expect((await post(h, f.variantId, fix(-1))).body.code).toBe('STOCK_BELOW_HELD');
  });

  it('a hold that ran out but is not tidied yet does not count, and neither does a cancelled order', async () => {
    const { f, h, buyer, orderNumber } = await held(10, 4);
    await pool.query(`UPDATE stock_reservations SET expires_at = clock_timestamp() - interval '1 millisecond'`);
    expect((await post(h, f.variantId, fix(-10))).body.data).toMatchObject({ stock: 0, held: 0 });
    await pool.query(`UPDATE stock_reservations SET expires_at = clock_timestamp() + interval '10 minutes'`);
    expect((await post(h, f.variantId, fix(5))).body.data).toMatchObject({ stock: 5, held: 4 });
    expect((await request(app).post(`/api/v1/orders/${orderNumber}/cancel`).set(buyer.h)).status).toBe(200);
    expect((await post(h, f.variantId, fix(-5))).body.data).toMatchObject({ stock: 0, held: 0 });
  });

  it('checkout first on the last units: the adjustment waits, then sees the new hold', async () => {
    await makeRates();
    const { f, ctx } = await stocked(3);
    const buyer = await buyerWith(f.variantId, 3);
    const total = await buyer.total();
    // Checkout writes its outbox event near the end: holding that table pauses it with every row lock taken
    const running = await withClient(async (client) => {
      await client.query('BEGIN');
      await client.query('LOCK TABLE outbox_events IN SHARE MODE');
      const first = buyer.checkout(total);
      await waitUntilBlocked(1);
      const second = settle(adjust(ctx, f, fix(-1), { attempts: 1 }));
      await waitUntilBlocked(2);
      return { first, second }; // still waiting: they go on once the lock is given back
    });
    expect((await running.first).status).toBe(201);
    expect(short(await running.second)).toBe('409 STOCK_BELOW_HELD');
    expect((await variantRow(f.variantId)).stock).toBe(3);
  });

  it('adjustment first on the last units: checkout waits, then is told the item is out of stock', async () => {
    await makeRates();
    const { f, ctx } = await stocked(3);
    const buyer = await buyerWith(f.variantId, 3);
    const total = await buyer.total();
    const [adjusted, tried] = await inOrder((h) => adjust(ctx, f, fix(-1), h), () => buyer.checkout(total));
    expect(short(adjusted)).toBe('ok');
    const res = (tried as { value: { status: number; body: { code: string } } }).value;
    expect([res.status, res.body.code]).toEqual([409, 'OUT_OF_STOCK']);
    expect((await pool.query('SELECT count(*)::int AS n FROM stock_reservations')).rows[0].n).toBe(0);
  });

  it('many checkouts, cancellations, expiries and adjustments at once: stock never ends below held', async () => {
    await makeRates();
    const { f, ctx } = await stocked(12);
    const buyers = await Promise.all(Array.from({ length: 6 }, () => buyerWith(f.variantId, 2)));
    const total = await buyers[0].total();
    const belowHeld = async () => (await pool.query(`SELECT v.stock - COALESCE((SELECT sum(quantity) FROM stock_reservations r WHERE r.variant_id = v.id AND r.status = 'ACTIVE' AND r.expires_at > clock_timestamp()), 0) AS left
      FROM product_variants v WHERE v.id = $1`, [f.variantId])).rows[0].left;
    const placed = await Promise.all([...buyers.map((b) => b.checkout(total)), ...[-3, -3, 2, -4].map((d) => settle(adjust(ctx, f, fix(d))))]);
    expect(Number(await belowHeld())).toBeGreaterThanOrEqual(0);
    const orders = placed.slice(0, 6).map((r) => r as { status: number; body: { data?: { orderNumber: string } } });
    expect(orders.every((r) => [201, 409].includes(r.status))).toBe(true);
    const done = orders.flatMap((r, i) => (r.status === 201 ? [{ number: r.body.data!.orderNumber, h: buyers[i].h }] : []));
    expect(done.length).toBeGreaterThan(0);
    await pool.query(`UPDATE orders SET reserved_until = now() - interval '1 second' WHERE order_number = $1`, [done.at(-1)!.number]);
    await pool.query(`UPDATE stock_reservations SET expires_at = now() - interval '1 second' WHERE order_id = (SELECT id FROM orders WHERE order_number = $1)`, [done.at(-1)!.number]);
    await Promise.all([sweepExpiredOrders(), ...done.slice(0, 1).map((o) => request(app).post(`/api/v1/orders/${o.number}/cancel`).set(o.h)), ...[-2, -2, -2, 1].map((d) => settle(adjust(ctx, f, fix(d))))]);
    expect(Number(await belowHeld())).toBeGreaterThanOrEqual(0);
  });

  it('a pretend payment confirmation never fails after any mix of adjustments', async () => {
    const { s, f, ctx } = await held(10, 4);
    for (const d of [-6, 3, -3, -1, 5, -5, -4]) await settle(adjust(ctx, f, fix(d)));
    const { rows: [hold] } = await pool.query('SELECT * FROM stock_reservations');
    const left = await withClient(async (client) => { // the three statements of 7.3b, in their order
      await client.query('BEGIN');
      await client.query('SELECT 1 FROM product_variants WHERE id = $1 FOR UPDATE', [f.variantId]);
      await client.query(`UPDATE stock_reservations SET status = 'CONSUMED' WHERE id = $1`, [hold.id]);
      const { rows: [v] } = await client.query('UPDATE product_variants SET stock = stock - $2 WHERE id = $1 RETURNING stock', [f.variantId, hold.quantity]);
      await client.query(`INSERT INTO inventory_movements (variant_id, seller_id, delta, stock_after, reason, order_id) VALUES ($1, $2, $3, $4, 'SALE', $5)`, [f.variantId, s.sellerId, -hold.quantity, v.stock, hold.order_id]);
      await client.query('COMMIT');
      return v.stock as number;
    });
    expect(left).toBe(0);
    expect((await movements(s.h, f.variantId)).body.data.items[0]).toMatchObject({ reason: 'SALE', delta: -4, by: null });
  });
});

describe('expectedStock', () => {
  it('two people who saw the same count: one succeeds, the other gets the new numbers', async () => {
    const { s, f, ctx } = await stocked(10);
    const staff = await ctxOf((await member(s.sellerId, 'STAFF')).user.id);
    const r = await inOrder((h) => adjust(ctx, f, fix(-2, { expectedStock: 10 }), h), (h) => adjust(staff, f, fix(-3, { expectedStock: 10 }), h));
    expect(r.map(short)).toEqual(['ok', '409 STOCK_CHANGED']);
    expect((r[1] as { error: { extra: object } }).error.extra).toMatchObject({ stock: 8, held: 0, available: 8 });
    expect((await variantRow(f.variantId)).stock).toBe(8);
    expect(short(await settle(adjust(staff, f, fix(-3, { expectedStock: 8 }))))).toBe('ok');
  });
});

describe('the request id', () => {
  it('the same request twice, and 5 copies at once: one change, one line, one audit row', async () => {
    const { s, f, h } = await stocked(0);
    const id = randomUUID();
    const first = await post(h, f.variantId, { delta: 10, reason: 'RESTOCK' }, id);
    const again = await post(h, f.variantId, { delta: 10, reason: 'RESTOCK' }, id.toUpperCase());
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.data).toEqual({ ...first.body.data, repeated: true });
    const id2 = randomUUID();
    const copies = await Promise.all(Array.from({ length: 5 }, () => post(h, f.variantId, { delta: 3, reason: 'RETURNED' }, id2)));
    expect(copies.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(copies.map((r) => JSON.stringify(r.body.data.movement))).size).toBe(1);
    expect((await variantRow(f.variantId)).stock).toBe(13);
    expect(await ledger(f.variantId)).toHaveLength(2);
    expect(await auditRows(s.sellerId, 'stock_adjusted')).toHaveLength(2);
  });

  it("the reviewer's case: add 10, the answer is lost, the stock goes back, and the retry adds nothing", async () => {
    const { f, h } = await stocked(10);
    const id = randomUUID();
    const body = { delta: 10, reason: 'RESTOCK', expectedStock: 10 };
    expect((await post(h, f.variantId, body, id)).body.data.stock).toBe(20);
    expect((await post(h, f.variantId, fix(-10))).body.data.stock).toBe(10);
    const before = await snapshot();
    const retry = await post(h, f.variantId, body, id);
    expect([retry.status, retry.body.data.repeated, retry.body.data.stock, retry.body.data.movement.stockAfter]).toEqual([200, true, 10, 20]);
    expect(await snapshot()).toEqual(before);
    // expectedStock is a check, not part of the change: a retry is recognised without it, or with another value
    expect((await post(h, f.variantId, { delta: 10, reason: 'RESTOCK', expectedStock: 3 }, id)).status).toBe(200);
  });

  it('the same id with anything different is refused with one fixed answer, and nothing is written', async () => {
    const { s, f, h } = await stocked(20);
    const other = await productIn(s.sellerId, 'ACTIVE');
    const staff = await member(s.sellerId, 'STAFF');
    const id = randomUUID();
    const body = { delta: 5, reason: 'RESTOCK', note: 'Box 1' };
    await post(h, f.variantId, body, id);
    const before = await snapshot();
    const tries = [
      post(h, f.variantId, { ...body, delta: 6 }, id), post(h, f.variantId, { ...body, reason: 'RETURNED' }, id), post(h, f.variantId, { ...body, note: 'Box 2' }, id),
      post(h, f.variantId, { delta: 5, reason: 'RESTOCK' }, id), post(h, f.variant2, body, id), post(h, other.variantId, body, id), post(staff.h, f.variantId, body, id),
    ];
    for (const res of await Promise.all(tries)) {
      expect(res.status).toBe(422);
      const { requestId: _r, ...answer } = res.body;
      expect(answer).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED', message: 'This Idempotency-Key was already used for a different request. Use a new key.' });
      expect(JSON.stringify(answer)).not.toMatch(/Box|stock|held|variant/i);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('one id on two variants at the same moment: the index decides, one attempt, the loser writes nothing and learns nothing', async () => {
    const { s, f, ctx, h } = await stocked(0);
    const id = randomUUID();
    // The first is paused before its commit; the second goes through the API and waits on the index
    const [won, lost] = await inOrder((hooks) => adjust(ctx, f, { delta: 5, reason: 'RESTOCK' }, hooks, id),
      () => post(h, f.variant2, { delta: 7, reason: 'RESTOCK' }, id).then((r) => r));
    expect(short(won)).toBe('ok');
    const { status, body: { requestId: _r, ...answer } } = (lost as { value: { status: number; body: Record<string, unknown> } }).value;
    expect([status, answer]).toEqual([422, { code: 'IDEMPOTENCY_KEY_REUSED', message: 'This Idempotency-Key was already used for a different request. Use a new key.', status: 422 }]);
    expect([(await variantRow(f.variantId)).stock, (await variantRow(f.variant2)).stock]).toEqual([5, 0]);
    expect([await ledger(f.variant2), await auditRows(s.sellerId, 'stock_adjusted')]).toEqual([[], [expect.anything()]]);
    // The same in the service, counting attempts: 23505 is never retried
    let attempts = 0;
    const id2 = randomUUID();
    const r = await inOrder((hooks) => adjust(ctx, f, { delta: 1, reason: 'RESTOCK' }, hooks, id2),
      () => adjust(ctx, f, { delta: 1, reason: 'RESTOCK' }, { afterLock: async () => { attempts++; } }, id2, f.variant2));
    expect([r.map(short), attempts]).toEqual([['ok', '422 IDEMPOTENCY_KEY_REUSED'], 1]);
  });

  it('one id on two variants, and the first rolls back: the second succeeds', async () => {
    const { f, ctx } = await stocked(0);
    const id = randomUUID();
    let second!: Promise<Outcome>;
    const first = await settle(adjust(ctx, f, { delta: 5, reason: 'RESTOCK' }, { beforeCommit: async () => {
      second = settle(adjust(ctx, f, { delta: 7, reason: 'RESTOCK' }, { attempts: 1 }, id, f.variant2));
      await waitUntilBlocked();
      throw new Error('boom');
    } }, id));
    expect([first.ok, short(await second)]).toEqual([false, 'ok']);
    expect([(await variantRow(f.variantId)).stock, (await variantRow(f.variant2)).stock]).toEqual([0, 7]);
  });

  it('two stores can use one id; a refused request leaves its id free; a missing or wrong id is refused', async () => {
    const [a, b] = [await stocked(0), await stocked(0)];
    const id = randomUUID();
    expect((await post(a.h, a.f.variantId, fix(-1), id)).status).toBe(409);
    for (const x of [a, b]) expect((await post(x.h, x.f.variantId, { delta: 2, reason: 'RESTOCK' }, id)).status).toBe(201);
    const before = await snapshot();
    for (const bad of [null, '', 'nope', '123', `${id},${id}`]) {
      const res = await post(a.h, a.f.variantId, { delta: 2, reason: 'RESTOCK' }, bad);
      expect([res.status, res.body.code], String(bad)).toEqual([422, 'IDEMPOTENCY_KEY_REQUIRED']);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('a retry by a removed member, or in a suspended store, gets the normal refusal and not the old answer', async () => {
    const { s, f } = await stocked(5);
    const staff = await member(s.sellerId, 'STAFF');
    const id = randomUUID();
    const body = { delta: 2, reason: 'RESTOCK' };
    expect((await post(staff.h, f.variantId, body, id)).status).toBe(201);
    await setStore(s.sellerId, { status: 'SUSPENDED' });
    expect((await post(staff.h, f.variantId, body, id)).body.code).toBe('STORE_STATUS_NOT_ALLOWED');
    await setStore(s.sellerId, { status: 'APPROVED' });
    await pool.query('DELETE FROM seller_members WHERE user_id = $1', [staff.user.id]);
    expect((await post(staff.h, f.variantId, body, id)).body.code).toBe('NO_STORE');
  });
});

describe('the ledger', () => {
  it('40 adjustments of one variant at once: all are counted, in one unbroken chain', async () => {
    const { f, ctx, h } = await stocked(100);
    const deltas = Array.from({ length: 40 }, (_, i) => (i % 2 ? i : -i) || 7);
    const results = await Promise.all(deltas.map((d) => settle(adjust(ctx, f, fix(d)))));
    expect(results.map(short)).toEqual(deltas.map(() => 'ok'));
    expect((await variantRow(f.variantId)).stock).toBe(100 + deltas.reduce((a, b) => a + b, 0));
    const res = await movements(h, f.variantId, '?pageSize=50');
    expect(res.body.data.items.map((m: { number: number }) => m.number)).toEqual(Array.from({ length: 41 }, (_, i) => 41 - i));
    expect(res.body.data).toMatchObject({ total: 41, totalPages: 1 });
    expect((await movements(h, f.variantId, '?pageSize=20&page=3')).body.data.items.map((m: { number: number }) => m.number)).toEqual([1]);
  }, 30_000);

  it('the order is the number, even when the times say otherwise; a number sent by code is replaced', async () => {
    const { s, f, h } = await stocked(5);
    await pool.query(`INSERT INTO inventory_movements (variant_id, seller_id, delta, stock_after, reason, note, movement_no, created_at) VALUES ($1, $2, 1, 6, 'CORRECTION', 'old clock', 99, '2020-01-01')`, [f.variantId, s.sellerId]);
    await pool.query('UPDATE product_variants SET stock = 6 WHERE id = $1', [f.variantId]);
    expect((await movements(h, f.variantId)).body.data.items.map((m: { number: number; note: string | null }) => [m.number, m.note])).toEqual([[2, 'old clock'], [1, null]]);
  });

  it.each(['COMMIT', 'ROLLBACK'])('two inserts with no lock taken by the application wait for each other (%s of the first)', async (end) => {
    const { s, f } = await stocked(0);
    const insert = `INSERT INTO inventory_movements (variant_id, seller_id, delta, stock_after, reason) VALUES ($1, $2, 1, $3, 'RESTOCK') RETURNING movement_no`;
    await withClient((a) => withClient(async (b) => {
      await a.query('BEGIN');
      expect((await a.query(insert, [f.variantId, s.sellerId, 1])).rows[0].movement_no).toBe(1);
      const waiting = b.query(insert, [f.variantId, s.sellerId, end === 'COMMIT' ? 2 : 1]);
      await waitUntilBlocked();
      await a.query(end);
      expect((await waiting).rows[0].movement_no).toBe(end === 'COMMIT' ? 2 : 1);
    }));
    await pool.query('UPDATE product_variants SET stock = $2 WHERE id = $1', [f.variantId, end === 'COMMIT' ? 2 : 1]); // so the ledger adds up
  });

  it('a new variant starts at line 1; the next adjustment is line 2', async () => {
    const { s, f, ctx, h } = await stocked(0, 'DRAFT');
    await variants.createVariant(ctx, f.id, { userId: ctx.userId }, { sku: `${s.prefix}-NEW`, priceKobo: 100, initialStock: 4, colorId: f.spareColorId });
    const { rows: [v] } = await pool.query('SELECT id FROM product_variants WHERE sku = $1', [`${s.prefix}-NEW`]);
    await post(h, v.id, fix(-1));
    expect((await movements(h, v.id)).body.data.items).toMatchObject([{ number: 2, reason: 'CORRECTION', stockAfter: 3 }, { number: 1, reason: 'OPENING', stockAfter: 4 }]);
  });

  it('readable by every member for every product and store status, with names only', async () => {
    const { s, f, h } = await stocked(5);
    const staff = await member(s.sellerId, 'STAFF');
    await post(staff.h, f.variantId, { delta: 1, reason: 'RESTOCK' });
    for (const store of ['PENDING', 'REJECTED', 'APPROVED', 'SUSPENDED', 'CLOSED']) for (const product of ['DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'ARCHIVED']) {
      await setStore(s.sellerId, { status: store });
      await pool.query('UPDATE products SET status = $2 WHERE id = $1', [f.id, product]);
      const res = await movements(staff.h, f.variantId);
      expect([res.status, res.body.data?.items.length], `${store} ${product}`).toEqual([200, 2]);
      expect((await list(staff.h, `?status=${product}`)).body.data.total).toBe(2);
    }
    const text = JSON.stringify((await movements(h, f.variantId)).body.data);
    for (const secret of [s.user.email, s.user.id, staff.user.email, staff.user.id, s.sellerId]) expect(text).not.toContain(secret);
    for (const bad of ['?page=0', '?pageSize=51', '?page=x']) expect((await movements(h, f.variantId, bad)).status, bad).toBe(422);
  });
});

describe('who and when', () => {
  it('product status by store status, for the service too: exactly the table in the plan', async () => {
    const { s, ctx, h } = await stocked(0);
    const drafts = ['PENDING', 'REJECTED', 'APPROVED'];
    const allowed: Record<string, string[]> = { DRAFT: drafts, REJECTED: drafts, PENDING_REVIEW: ['APPROVED'], ACTIVE: ['APPROVED'], ARCHIVED: [] };
    for (const [product, ok] of Object.entries(allowed)) for (const store of ['PENDING', 'REJECTED', 'APPROVED', 'SUSPENDED', 'CLOSED']) {
      await setStore(s.sellerId, { status: 'APPROVED' });
      const f = await productIn(s.sellerId, product);
      await setStore(s.sellerId, { status: store });
      await clearLimit('*');
      const at = `${product} in ${store}`;
      const before = ok.includes(store) ? null : await snapshot();
      const viaApi = await post(h, f.variantId, { delta: 1, reason: 'RESTOCK' });
      const direct = short(await settle(adjust(ctx, f, { delta: 1, reason: 'RESTOCK' })));
      if (!before) { expect([viaApi.status, direct], at).toEqual([201, 'ok']); continue; }
      const code = product === 'ARCHIVED' && drafts.includes(store) ? 'PRODUCT_STATUS_NOT_ALLOWED' : 'STORE_STATUS_NOT_ALLOWED';
      expect([viaApi.status, viaApi.body.code, direct], at).toEqual([409, code, `409 ${code}`]);
      expect(await snapshot(), at).toEqual(before);
    }
  });

  it("another store's variant, an unknown id and text that is not an id: the same 404 on both variant routes", async () => {
    const [a, b] = [await stocked(5), await stocked(5)];
    const before = await snapshot();
    const answers = new Set<string>();
    for (const id of [b.f.variantId, randomUUID(), 'nope', '%00']) {
      for (const res of [await post(a.h, id, { delta: 1, reason: 'RESTOCK' }), await movements(a.h, id)]) {
        const { requestId: _r, ...body } = res.body;
        if (id !== '%00') answers.add(JSON.stringify(body));
        expect(res.status, id).toBe(404);
      }
    }
    expect(answers.size).toBe(1);
    // The service is scoped on its own: own product with another store's variant, and another store's product
    expect(short(await settle(adjust(a.ctx, a.f, fix(1), {}, randomUUID(), b.f.variantId)))).toBe('404 NOT_FOUND');
    expect(short(await settle(adjust(a.ctx, b.f, fix(1))))).toBe('404 NOT_FOUND');
    expect(await inventory.listMovements(a.s.sellerId, b.f.variantId, { page: 1, pageSize: 20 })).toMatchObject({ items: [], total: 0 });
    expect(await snapshot()).toEqual(before);
  });

  it('signed out, no store, admin account; STAFF can adjust and still cannot edit products, prices or the store', async () => {
    const { s, f, h } = await stocked(5);
    const urls = ['/api/v1/seller/inventory', `/api/v1/seller/variants/${f.variantId}/stock-movements`];
    const [none, admin, staff] = [await customer(), await adminUser(), await member(s.sellerId, 'STAFF')];
    for (const url of urls) {
      expect((await api().get(url)).status).toBe(401);
      expect((await api().get(url).set(none.h)).body.code).toBe('NO_STORE');
      expect((await api().get(url).set(admin.h)).body.code).toBe('ADMIN_ACCOUNT_NOT_ALLOWED');
    }
    expect((await post({}, f.variantId, { delta: 1, reason: 'RESTOCK' })).status).toBe(401);
    expect((await post(staff.h, f.variantId, { delta: 1, reason: 'RESTOCK' })).status).toBe(201);
    for (const [url, body] of [[`/variants/${f.variantId}`, { priceKobo: 5 }], [`/variants/${f.variantId}`, { isActive: false }], [`/products/${f.id}`, { name: 'X' }], ['/store', { lowStockThreshold: 9 }]] as const) {
      expect((await api().patch(`/api/v1/seller${url}`).set(staff.h).send(body)).body.code, url).toBe('STORE_PERMISSION_DENIED');
    }
    expect((await list(h)).status).toBe(200);
  });

  it('the stock limit is 120 a minute per person, apart from the other seller writes', async () => {
    const { f, h } = await stocked(0);
    await clearLimit('*');
    const results = [];
    for (let i = 0; i < 121; i++) results.push((await post(h, f.variantId, {})).status);
    expect([results.filter((x) => x === 422).length, results.at(-1)]).toEqual([120, 429]);
    expect((await api().patch(`/api/v1/seller/products/${f.id}`).set(h).send({ name: 'Still allowed' })).status).toBe(200);
  });
});

describe('against other changes, both orders', () => {
  it('suspension, archive, approval, take-down, a price edit, a removed and a demoted member', async () => {
    const { s, ctx } = await stocked(0);
    const admin = { userId: (await adminUser()).user.id };
    const me = { userId: ctx.userId };
    const staffUser = await member(s.sellerId, 'STAFF');
    const staff = await ctxOf(staffUser.user.id);
    const unsuspend = () => setStore(s.sellerId, { status: 'APPROVED' });
    const remove = async (h: { beforeCommit?: () => Promise<void> }) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query('DELETE FROM seller_members WHERE user_id = $1', [staffUser.user.id]);
        await h.beforeCommit?.();
        await c.query('COMMIT');
      } finally { c.release(); }
    };
    type Run = (f: { id: string; variantId: string }) => (h: object) => Promise<unknown>;
    const cases: [string, string, Run, string, string, StoreContext, (() => Promise<unknown>)?][] = [
      // name, product status, the other change, second answer when the adjustment is second, and when it is first
      ['suspend', 'ACTIVE', () => (h) => stores.suspendSeller(s.sellerId, admin, { reason: 'Reason' }, h), '409 STORE_STATUS_NOT_ALLOWED', 'ok', ctx, unsuspend],
      ['archive', 'ACTIVE', (f) => (h) => products.archiveProduct(ctx, f.id, me, h), '409 PRODUCT_STATUS_NOT_ALLOWED', 'ok', ctx],
      ['approve', 'PENDING_REVIEW', (f) => (h) => review.approveProduct(f.id, admin, h), 'ok', 'ok', ctx],
      ['take down', 'ACTIVE', (f) => (h) => review.takeDownProduct(f.id, admin, { reason: 'Reason' }, h), 'ok', 'ok', ctx],
      ['price edit', 'ACTIVE', (f) => (h) => variants.updateVariant(ctx, f.id, f.variantId, me, { priceKobo: 3_100_000 }, h), 'ok', 'ok', ctx],
      ['remove member', 'ACTIVE', () => remove, '404 NO_STORE', 'ok', staff],
    ];
    for (const [name, status, other, whenSecond, whenFirst, who, undo] of cases) {
      for (const adjustFirst of [true, false]) {
        const f = await productIn(s.sellerId, status);
        const change = (h: object) => adjust(who, f, { delta: 2, reason: 'RESTOCK' }, h);
        const r = await (adjustFirst ? inOrder(change, other(f)) : inOrder(other(f), change));
        expect(r.map(short), `${name}, adjustment ${adjustFirst ? 'first' : 'second'}`).toEqual(['ok', adjustFirst ? whenFirst : whenSecond]);
        expect((await variantRow(f.variantId)).stock, name).toBe(adjustFirst || whenSecond === 'ok' ? 2 : 0);
        await undo?.();
        if (name === 'remove member' && adjustFirst) await pool.query(`INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'STAFF')`, [s.sellerId, staffUser.user.id]);
      }
    }
  });

  it('a manager demoted to staff can still adjust; two adjustments of different variants do not wait for each other', async () => {
    const { s, f, ctx } = await stocked(0);
    const m = await member(s.sellerId, 'MANAGER');
    const stale = await ctxOf(m.user.id);
    await pool.query(`UPDATE seller_members SET role = 'STAFF' WHERE user_id = $1`, [m.user.id]);
    expect(short(await settle(adjust(stale, f, fix(1))))).toBe('ok');
    let during: Outcome | undefined;
    await adjust(ctx, f, fix(1), { beforeCommit: async () => { during = await settle(adjust(ctx, f, fix(4), {}, randomUUID(), f.variant2)); } });
    expect(short(during!)).toBe('ok');
  });

  it('a checkout of another variant of the same product does not wait for an adjustment', async () => {
    await makeRates();
    const { f, ctx } = await stocked(5);
    await adjust(ctx, f, fix(5), {}, randomUUID(), f.variant2);
    const buyer = await buyerWith(f.variant2);
    const total = await buyer.total();
    let during = 0;
    await adjust(ctx, f, fix(-1), { beforeCommit: async () => { during = (await buyer.checkout(total)).status; } });
    expect(during).toBe(201);
  });
});

describe('all or nothing', () => {
  it('a failure before commit leaves nothing; a forced deadlock gives exactly one change, one line, one audit row', async () => {
    const { s, f, ctx } = await stocked(5);
    const before = await snapshot();
    expect((await settle(adjust(ctx, f, fix(1), { beforeCommit: async () => { throw new Error('boom'); } }))).ok).toBe(false);
    expect(await snapshot()).toEqual(before);
    let calls = 0;
    const id = randomUUID();
    const r = await adjust(ctx, f, fix(1), { beforeCommit: async () => { if (++calls === 1) throw Object.assign(new Error('deadlock'), { code: '40P01' }); } }, id);
    expect([calls, r.stock, r.repeated, (await ledger(f.variantId)).length, (await auditRows(s.sellerId, 'stock_adjusted')).length]).toEqual([2, 6, false, 2, 2]);
  });

  it.each(['inventory_movements', 'audit_events'])('if the %s row cannot be written, the stock does not change', async (table) => {
    const { f, h } = await stocked(5);
    await snapshot(); // sign-in audit rows are written in the background: let them finish first
    await pool.query(`ALTER TABLE ${table} ADD CONSTRAINT refuse_new CHECK (false) NOT VALID`);
    try {
      expect((await post(h, f.variantId, fix(1))).status).toBe(500);
    } finally {
      await pool.query(`ALTER TABLE ${table} DROP CONSTRAINT refuse_new`);
    }
    expect((await variantRow(f.variantId)).stock).toBe(5);
    expect(await ledger(f.variantId)).toHaveLength(1);
  });
});

describe('the inventory list', () => {
  it('shows only this store: rows, totals, search, status and low stock', async () => {
    const [a, b] = [await stocked(10), await stocked(1)];
    const archived = await productIn(a.s.sellerId, 'ARCHIVED');
    await pool.query(`UPDATE products SET name = 'Zebra 100% bag_x' WHERE id = $1`, [a.f.id]);
    const res = await list(a.h);
    expect(res.body.data).toMatchObject({ total: 2, page: 1, pageSize: 20, totalPages: 1 });
    const { rows: [v] } = await pool.query('SELECT sku FROM product_variants WHERE id = $1', [a.f.variantId]);
    expect(res.body.data.items.find((i: { variantId: string }) => i.variantId === a.f.variantId)).toEqual({
      variantId: a.f.variantId, productId: a.f.id, productName: 'Zebra 100% bag_x', productStatus: 'ACTIVE', sku: v.sku, color: 'BLACK', size: 'M', isActive: true,
      stock: 10, held: 0, available: 10, lowStock: false,
    });
    const ids = async (h: Record<string, string>, q: string) => (await list(h, q)).body.data.items.map((i: { variantId: string }) => i.variantId);
    expect(await ids(a.h, '?lowStock=true')).toEqual([a.f.variant2]);
    expect((await ids(a.h, '?status=ARCHIVED')).sort()).toEqual([archived.variantId, archived.variant2].sort());
    expect(await ids(a.h, '?search=100%25')).toHaveLength(2);
    expect(await ids(a.h, '?search=g_x')).toHaveLength(2);
    expect(await ids(a.h, '?search=g%25x')).toHaveLength(0); // % is a letter here, not a wildcard
    expect(await ids(a.h, `?search=${v.sku.toLowerCase()}`)).toEqual([a.f.variantId]);
    expect(await ids(b.h, `?search=${v.sku}`)).toEqual([]);
    expect(await ids(a.h, '?page=2&pageSize=1')).toEqual([(await ids(a.h, ''))[1]]);
    for (const bad of ['?lowStock=false', '?lowStock=1', '?status=LIVE', '?pageSize=51', '?search=']) expect((await list(a.h, bad)).status, bad).toBe(422);
  });

  it('held units are the same as variant_available before, exactly at, and after the moment a hold ends', async () => {
    const { s, f } = await held(10, 4);
    const end = new Date('2027-01-01T12:00:00.000Z');
    await pool.query('UPDATE stock_reservations SET expires_at = $1', [end]);
    for (const [ms, expected] of [[-1, 4], [0, 0], [1, 0]]) {
      const at = new Date(end.getTime() + ms);
      const mine = (await inventory.listInventory(s.sellerId, listInventoryQuery.parse({}), at)).items.find((i) => (i as unknown as { variantId: string }).variantId === f.variantId)!;
      const { rows: [{ n }] } = await pool.query('SELECT variant_available($1, $2)::int AS n', [f.variantId, at]);
      expect([mine.held, mine.available], `${ms} ms`).toEqual([expected, n]);
    }
  });

  it('buyers see the new number at once: catalogue, bag and checkout', async () => {
    await makeRates();
    const { f, h } = await stocked(5);
    const buyer = await buyerWith(f.variantId, 3);
    const total = await buyer.total();
    await post(h, f.variantId, fix(-3));
    expect((await buyer.checkout(total)).body.code).toBe('OUT_OF_STOCK');
    expect(JSON.stringify((await request(app).get('/api/v1/bag').set(buyer.h)).body.data)).toContain('insufficient_stock');
    await post(h, f.variantId, fix(-2));
    const inStock = async () => (await request(app).get(`/api/v1/products/${f.slug}`)).body.data.variants.find((v: { id: string }) => v.id === f.variantId).inStock;
    expect(await inStock()).toBe(false);
    await post(h, f.variantId, { delta: 3, reason: 'RESTOCK' });
    expect(await inStock()).toBe(true);
    expect((await buyer.checkout(total)).status).toBe(201);
  });
});

describe('the low-stock number', () => {
  it('starts at 3; owner and manager can change it from 0 to 1,000; the flag and the filter follow it', async () => {
    const { s, f, h } = await stocked(4);
    const m = await member(s.sellerId, 'MANAGER');
    const patch = (who: Record<string, string>, lowStockThreshold: unknown) => api().patch('/api/v1/seller/store').set(who).send({ lowStockThreshold });
    const flags = async () => {
      const { body } = await list(h);
      const low = (await list(h, '?lowStock=true')).body.data.items.map((i: { variantId: string }) => i.variantId);
      return body.data.items.filter((i: { lowStock: boolean; variantId: string }) => { expect(low.includes(i.variantId)).toBe(i.lowStock); return i.lowStock; }).length;
    };
    expect((await api().get('/api/v1/seller/store').set(h)).body.data.lowStockThreshold).toBe(3);
    expect(await flags()).toBe(1); // 4 is not low, 0 is
    expect((await post(h, f.variantId, fix(-1))).body.data.lowStock).toBe(true); // exactly 3
    expect((await patch(m.h, 0)).body.data.lowStockThreshold).toBe(0);
    expect(await flags()).toBe(1); // 0 available is still low
    expect((await patch(h, 1_000)).status).toBe(200);
    expect(await flags()).toBe(2);
    expect((await auditRows(s.sellerId, 'seller_profile_updated')).map((r) => r.meta)).toEqual([{ fields: ['lowStockThreshold'] }, { fields: ['lowStockThreshold'] }]);
    for (const bad of [-1, 1_001, 2.5, '3', null]) expect((await patch(h, bad)).status, String(bad)).toBe(422);
    expect(short(await settle(pool.query('UPDATE sellers SET low_stock_threshold = 1001'))).trim()).toBe('23514');
  });
});
