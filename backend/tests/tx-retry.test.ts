/** withTxRetry (plan 5.1): what it repeats, what it never repeats, and that every step 2 and step 3 write is safe to repeat. */
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool, type Tx } from '../src/db/client.js';
import { AppError } from '../src/shared/errors.js';
import { withTxRetry } from '../src/shared/txRetry.js';
import * as seller from '../src/modules/seller/seller.service.js';
import * as products from '../src/modules/seller/products.service.js';
import * as parts from '../src/modules/seller/catalog-parts.service.js';
import * as variants from '../src/modules/seller/variants.service.js';
import * as stores from '../src/modules/admin/sellers.service.js';
import * as review from '../src/modules/admin/products.service.js';
import { createApplicationBody } from '../src/modules/seller/seller.schemas.js';
import { findMembership } from '../src/modules/seller/store-context.js';
import { closeConnections, resetDatabase } from './helpers.js';
import { adminUser, api, applicationBody, auditRows, customer, IMG, outboxRows, productIn, setStore, shop, snapshot } from './seller-helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

const pg = (code: string) => Object.assign(new Error(`pg ${code}`), { code });
const CODES = ['40P01', '40001', '55P03'];

describe('the helper alone', () => {
  it.each(CODES)('%s: runs again in a new transaction, and nothing of the failed attempt stays', async (code) => {
    const s = await shop();
    const ids: string[] = [];
    const settings: unknown[] = [];
    const result = await withTxRetry(async (tx: Tx) => {
      ids.push((await tx.execute<{ id: string }>(sql`SELECT pg_current_xact_id()::text AS id`)).rows[0].id);
      settings.push((await tx.execute(sql`SELECT current_setting('lock_timeout') AS l, current_setting('statement_timeout') AS s`)).rows[0]);
      await tx.execute(sql`UPDATE sellers SET resubmissions = resubmissions + 1 WHERE id = ${s.sellerId}`);
      if (ids.length < 3) throw pg(code);
      return 'done';
    }, { label: 'test' });
    expect(result).toBe('done');
    expect(new Set(ids).size).toBe(3);
    expect(settings[0]).toEqual({ l: '5s', s: '15s' });
    expect((await pool.query('SELECT resubmissions FROM sellers WHERE id = $1', [s.sellerId])).rows[0].resubmissions).toBe(1);
    expect((await pool.query(`SHOW lock_timeout`)).rows[0].lock_timeout).toBe('0'); // the limits end with the transaction
  });

  it('after three attempts: 503 BUSY with Retry-After, also when Drizzle wraps the error', async () => {
    let n = 0;
    const err = await withTxRetry(async () => { n++; throw Object.assign(new Error('wrapped'), { cause: pg('40P01') }); }, { label: 'test' }).catch((e) => e);
    expect([n, err.status, err.code, err.extra]).toEqual([3, 503, 'BUSY', { retryAfterSeconds: 2 }]);
  });

  it.each([['an application error', new AppError(409, 'X', 'x')], ['a unique clash', pg('23505')], ['a check violation', pg('23514')], ['a statement timeout', pg('57014')],
    ['a lost connection', pg('08006')], ['a socket error', pg('ECONNRESET')], ['any other error', new Error('x')]])('never repeats %s', async (_n, error) => {
    let n = 0;
    await expect(withTxRetry(async () => { n++; throw error; }, { label: 'test' })).rejects.toBe(error);
    expect(n).toBe(1);
  });
});

describe('through the API', () => {
  it('a row that stays locked gives 503 BUSY with Retry-After in bounded time, and nothing changes', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    const before = await snapshot();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [f.id]);
      const started = Date.now();
      const res = await api().patch(`/api/v1/seller/products/${f.id}`).set(s.h).send({ name: 'Waiting' });
      expect([res.status, res.body.code, res.headers['retry-after']]).toEqual([503, 'BUSY', '2']);
      expect(Date.now() - started).toBeGreaterThan(14_000); // 3 waits of 5 s
      expect(Date.now() - started).toBeLessThan(18_000);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await snapshot()).toEqual(before);
  }, 30_000);
});

/** Fails the first attempt after all its writes; the second attempt goes through */
function failOnce(code = '40P01') {
  let calls = 0;
  return { hooks: { beforeCommit: async () => { if (++calls === 1) throw pg(code); } }, calls: () => calls };
}

describe('every write, with a deadlock forced on its first attempt: one change, one record', () => {
  it('3 seller and 6 admin writes from step 2', async () => {
    const c = await customer();
    const actor = { userId: c.user.id };
    const run = async (name: string, sellerId: () => string, audits: number, emails: number, write: (h: object) => Promise<unknown>) => {
      const [a0, e0] = calls0(sellerId()) ? [(await auditRows(sellerId())).length, (await outboxRows(sellerId())).length] : [0, 0];
      const f = failOnce();
      await write(f.hooks);
      expect(f.calls(), name).toBe(2);
      expect([(await auditRows(sellerId())).length - a0, (await outboxRows(sellerId())).length - e0], name).toEqual([audits, emails]);
    };
    const calls0 = (id: string) => id !== '';
    let id = '';
    await run('apply', () => id, 1, 1, async (h) => {
      id = (await seller.createApplication({ userId: c.user.id, role: c.user.role }, actor, createApplicationBody.parse(applicationBody()), true, h)).sellerId;
    });
    for (const t of ['sellers', 'seller_members', 'seller_quota_guards']) expect((await pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, t).toBe(1);
    const ctx = async () => (await findMembership(c.user.id))!;
    await run('edit', () => id, 1, 0, async (h) => seller.updateApplication(await ctx(), actor, { city: 'Yaba' }, h));
    await run('reject', () => id, 1, 1, (h) => stores.rejectSeller(id, actor, { reason: 'Reason' }, h));
    await run('resubmit', () => id, 1, 1, async (h) => seller.resubmitApplication(await ctx(), actor, true, h));
    expect((await pool.query('SELECT resubmissions FROM sellers')).rows[0].resubmissions).toBe(1); // not 2
    await run('approve', () => id, 1, 1, (h) => stores.approveSeller(id, actor, { checklist: [1, 2, 3, 4, 5, 6] }, { regNumberRequired: false }, h));
    await run('suspend', () => id, 1, 1, (h) => stores.suspendSeller(id, actor, { reason: 'Reason' }, h));
    await run('reinstate', () => id, 1, 1, (h) => stores.reinstateSeller(id, actor, h));
    await setStore(id, { status: 'REJECTED', resubmissions: 3 });
    await run('reopen', () => id, 1, 1, (h) => stores.reopenSeller(id, actor, { reason: 'Reason' }, h));
    await run('close', () => id, 1, 0, (h) => stores.closeSeller(id, actor, { reason: 'Reason' }, h));
  });

  it('every kind of step 3 write', async () => {
    const s = await shop();
    const ctx = (await findMembership(s.user.id))!;
    const actor = { userId: (await adminUser()).user.id };
    const o = ['https://img.kova.test'];
    const d = await productIn(s.sellerId);
    const live = await productIn(s.sellerId, 'ACTIVE');
    const pending = await productIn(s.sellerId, 'PENDING_REVIEW');
    const pending2 = await productIn(s.sellerId, 'PENDING_REVIEW');
    let made = '';
    const writes: [string, number, () => string, (h: object) => Promise<unknown>][] = [
      ['product_created', 0, () => made, async (h) => { made = (await products.createProduct(ctx, actor, { categoryId: d.categoryId, name: 'Once', subtitle: '', description: '', materials: [], careInstructions: [], specifications: [] }, h)).id as string; }],
      ['product_updated', 0, () => d.id, (h) => products.updateProduct(ctx, d.id, actor, { name: 'Two', images: [{ url: `${IMG}/1.png`, alt: '1' }] }, o, h)],
      ['product_updated', 0, () => d.id, (h) => parts.createColor(ctx, d.id, actor, { code: 'z', name: 'Z', hex: '#000000' }, h)],
      ['product_updated', 0, () => d.id, (h) => parts.deleteSize(ctx, d.id, d.spareSizeId, actor, h)],
      ['product_updated', 0, () => d.id, (h) => parts.createImage(ctx, d.id, actor, { url: `${IMG}/2.png`, alt: '2' }, o, h)],
      ['variant_created', 0, () => d.id, (h) => variants.createVariant(ctx, d.id, actor, { sku: `${s.prefix}-R`, priceKobo: 100, initialStock: 7, colorId: d.spareColorId }, h)],
      ['variant_price_changed', 0, () => d.id, (h) => variants.updateVariant(ctx, d.id, d.variantId, actor, { priceKobo: 500 }, h)],
      ['product_submitted', 0, () => d.id, (h) => products.submitProduct(ctx, d.id, actor, h)],
      ['product_withdrawn', 0, () => d.id, (h) => products.withdrawProduct(ctx, d.id, actor, h)],
      ['product_archived', 0, () => d.id, (h) => products.archiveProduct(ctx, d.id, actor, h)],
      ['product_restored', 0, () => d.id, (h) => products.restoreProduct(ctx, d.id, actor, h)],
      ['seller_profile_updated', 0, () => s.sellerId, (h) => seller.updateStore(ctx, actor, { contactPhone: '+234 803 777 7777' }, o, h)],
      ['product_approved', 1, () => pending.id, (h) => review.approveProduct(pending.id, actor, h)],
      ['product_rejected', 1, () => pending2.id, (h) => review.rejectProduct(pending2.id, actor, { reason: 'Reason' }, h)],
      ['product_taken_down', 1, () => live.id, (h) => review.takeDownProduct(live.id, actor, { reason: 'Reason' }, h)],
    ];
    const count = async () => (await pool.query(`SELECT (SELECT count(*) FROM outbox_events)::int AS emails, (SELECT count(*) FROM audit_events WHERE seller_id IS NOT NULL)::int AS audits`)).rows[0];
    for (const [type, emails, on, write] of writes) {
      const before = await count();
      const f = failOnce('55P03');
      await write(f.hooks);
      expect(f.calls(), type).toBe(2);
      expect(await count(), type).toEqual({ emails: before.emails + emails, audits: before.audits + 1 });
      const last = (await auditRows(s.sellerId)).at(-1)!;
      expect(last.type).toBe(type);
      if (type !== 'seller_profile_updated') expect(last.meta.productId, type).toBe(on());
    }
    expect((await pool.query(`SELECT count(*)::int AS n FROM inventory_movements`)).rows[0].n).toBe(1);
    expect((await pool.query(`SELECT count(*)::int AS n FROM products WHERE name = 'Once'`)).rows[0].n).toBe(1);
  });

  it('an application that loses its SKU prefix in round 1 and deadlocks in round 2 still ends with exactly one of everything', async () => {
    const [c, rival] = [await customer(), await customer()];
    let transactions = 0;
    const result = await seller.createApplication({ userId: c.user.id, role: c.user.role }, { userId: c.user.id }, createApplicationBody.parse(applicationBody({ storeName: 'Zaria Weaves' })), true, {
      afterPrefixChosen: async (prefix, round) => {
        transactions++;
        if (round === 1) await seller.createApplication({ userId: rival.user.id, role: rival.user.role }, { userId: rival.user.id }, createApplicationBody.parse(applicationBody({ storeName: 'Rival', skuPrefix: prefix })), true);
        else if (transactions === 2) throw pg('40P01');
      },
    });
    expect([transactions, result.skuPrefix]).toEqual([3, 'ZAR2']);
    const { rows } = await pool.query(`SELECT (SELECT count(*) FROM sellers WHERE user_id = $1)::int AS stores, (SELECT count(*) FROM seller_members WHERE user_id = $1)::int AS members,
      (SELECT count(*) FROM seller_quota_guards WHERE seller_id = $2)::int AS guards`, [c.user.id, result.sellerId]);
    expect(rows[0]).toEqual({ stores: 1, members: 1, guards: 1 });
    expect([(await auditRows(result.sellerId)).length, (await outboxRows(result.sellerId)).length]).toEqual([1, 1]);
  });

  it('a product whose slug is taken in round 1: the next round picks the next one; five clashes give 503 and leave nothing', async () => {
    const s = await shop();
    const ctx = (await findMembership(s.user.id))!;
    const cat = await productIn(s.sellerId);
    const body = { categoryId: cat.categoryId, name: 'Cap', subtitle: '', description: '', materials: [], careInstructions: [], specifications: [] };
    const steal = (slug: string) => pool.query(`INSERT INTO products (seller_id, category_id, slug, name, subtitle, description) VALUES ($1, $2, $3, 'Rival', '', '')`, [s.sellerId, cat.categoryId, slug]);
    const made = await products.createProduct(ctx, { userId: s.user.id }, body, { afterSlugChosen: async (slug, round) => { if (round === 1) await steal(slug); } });
    expect(made.slug).toBe('cap-2');
    const rounds: string[] = [];
    const err = await products.createProduct(ctx, { userId: s.user.id }, body, { afterSlugChosen: async (slug) => { rounds.push(slug); await steal(slug); } }).catch((e) => e);
    expect([err.status, err.code, err.extra]).toEqual([503, 'BUSY', { retryAfterSeconds: 2 }]);
    expect(rounds).toEqual(['cap-3', 'cap-4', 'cap-5', 'cap-6', 'cap-7']);
    expect((await pool.query(`SELECT count(*)::int AS n FROM products WHERE name = 'Cap'`)).rows[0].n).toBe(1);
    expect(await auditRows(s.sellerId, 'product_created')).toHaveLength(1);
  });
});
