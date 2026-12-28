/**
 * Competing operations (plan 6.6). Each pair runs in a fixed order: the second really waits for the first (PostgreSQL
 * says so), and retries are off, so a wrong lock shows up as a deadlock instead of being repaired by a retry.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { db, pool } from '../src/db/client.js';
import { sql } from 'drizzle-orm';
import { withTxRetry } from '../src/shared/txRetry.js';
import * as seller from '../src/modules/seller/seller.service.js';
import * as products from '../src/modules/seller/products.service.js';
import * as parts from '../src/modules/seller/catalog-parts.service.js';
import * as variants from '../src/modules/seller/variants.service.js';
import * as stores from '../src/modules/admin/sellers.service.js';
import * as review from '../src/modules/admin/products.service.js';
import { STORE_QUOTAS } from '../src/modules/seller/quotas.js';
import { findMembership, type StoreContext } from '../src/modules/seller/store-context.js';
import { createOutboxWorker } from '../src/modules/outbox/worker.js';
import { makeRates } from './fixtures.js';
import { app, closeConnections, resetDatabase } from './helpers.js';
import {
  adminUser, api, applicant, auditRows, customer, IMG, inOrder, member, productIn, productRow, settle, shop, short, storeRow, variantRow, waitUntilBlocked,
} from './seller-helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

const o = ['https://img.kova.test'];
const actor = { userId: null };
const ctxOf = async (userId: string) => (await findMembership(userId)) as StoreContext;
const draft = (categoryId: string, name: string, sku: string | null = null) =>
  ({ categoryId, name, sku, subtitle: '', description: '', materials: [], careInstructions: [], specifications: [] });

async function buyerWith(variantId: string, quantity = 1) {
  const b = await customer();
  const address = await request(app).post('/api/v1/account/addresses').set(b.h).send({ label: 'Home', firstName: 'Ada', lastName: 'Obi', addressLine1: '1 Allen Avenue', city: 'Ikeja', state: 'Lagos', country: 'Nigeria', phone: '+234 803 000 0000' });
  if (address.status !== 201) throw new Error(JSON.stringify(address.body));
  const add = await request(app).post('/api/v1/bag/items').set(b.h).send({ variantId, quantity });
  if (add.status !== 201) throw new Error(JSON.stringify(add.body));
  const total = async () => (await request(app).get('/api/v1/bag').set(b.h)).body.data.summary.total as number;
  const checkout = (expectedTotal: number) => request(app).post('/api/v1/checkout').set(b.h).set('Idempotency-Key', randomUUID())
    .send({ addressId: address.body.data.id, expectedTotal }).then((r) => r);
  return { ...b, total, checkout };
}

describe('prices against checkout', () => {
  const setup = async () => {
    await makeRates();
    const s = await shop();
    const f = await productIn(s.sellerId, 'ACTIVE');
    await pool.query('UPDATE product_variants SET stock = 10 WHERE product_id = $1', [f.id]);
    return { s, f, ctx: await ctxOf(s.user.id), buyer: await buyerWith(f.variantId, 2) };
  };
  const orderRows = async () => (await pool.query(`SELECT to_jsonb(o) AS o, (SELECT jsonb_agg(to_jsonb(i)) FROM order_items i WHERE i.order_id = o.id) AS items,
    (SELECT jsonb_agg(to_jsonb(x)) FROM seller_orders x WHERE x.order_id = o.id) AS stores FROM orders o`)).rows;

  it('checkout first: the order keeps the old price; the price change waits, then applies', async () => {
    const { f, ctx, buyer } = await setup();
    const total = await buyer.total();
    // Checkout writes its outbox event near the end: holding that table pauses it with every row lock taken
    const client = await pool.connect();
    await client.query('BEGIN');
    await client.query('LOCK TABLE outbox_events IN SHARE MODE');
    const placing = buyer.checkout(total);
    await waitUntilBlocked(1);
    const changing = settle(variants.updateVariant(ctx, f.id, f.variantId, actor, { priceKobo: 5_000_000 }, { attempts: 1 }));
    await waitUntilBlocked(2);
    expect((await variantRow(f.variantId)).price_kobo).toBe(3_000_000);
    await client.query('COMMIT');
    client.release();
    const placed = await placing;
    expect(placed.status).toBe(201);
    expect(short(await changing)).toBe('ok');
    const rows = await orderRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].items[0]).toMatchObject({ unit_price_kobo: 3_000_000, quantity: 2, line_total_kobo: 6_000_000 });
    expect(rows[0].o).toMatchObject({ subtotal_kobo: 6_000_000, total_kobo: total * 100 });
    expect((await variantRow(f.variantId)).price_kobo).toBe(5_000_000);
    await variants.updateVariant(ctx, f.id, f.variantId, actor, { priceKobo: 4_000_000 });
    expect(await orderRows()).toEqual(rows); // later price changes never reach the order
  });

  it('price change first: checkout waits, answers BAG_NEEDS_ATTENTION, then TOTAL_CHANGED for the old total, then orders at the new price', async () => {
    const { f, ctx, buyer } = await setup();
    const oldTotal = await buyer.total();
    const [changed, tried] = await inOrder((h) => variants.updateVariant(ctx, f.id, f.variantId, actor, { priceKobo: 5_000_000 }, h), () => buyer.checkout(oldTotal));
    expect(short(changed)).toBe('ok');
    const res = (tried as { value: { status: number; body: { code: string; bag: unknown } } }).value;
    expect([res.status, res.body.code]).toEqual([409, 'BAG_NEEDS_ATTENTION']);
    expect(JSON.stringify(res.body.bag)).toContain('50000');
    for (const t of ['orders', 'stock_reservations', 'outbox_events']) {
      expect((await pool.query(`SELECT count(*)::int AS n FROM ${t} ${t === 'outbox_events' ? `WHERE type LIKE 'order.%'` : ''}`)).rows[0].n, t).toBe(0);
    }
    const { rows: [line] } = await pool.query('SELECT i.id FROM cart_items i JOIN carts c ON c.id = i.cart_id WHERE c.user_id = $1', [buyer.user.id]);
    const ack = await request(app).post('/api/v1/bag/acknowledge-prices').set(buyer.h).send({ items: [{ itemId: line.id, unitPrice: 50_000 }] });
    expect(ack.status, JSON.stringify(ack.body)).toBe(200);
    const old = await buyer.checkout(oldTotal);
    expect([old.status, old.body.code]).toEqual([409, 'TOTAL_CHANGED']);
    expect((await buyer.checkout(await buyer.total())).status).toBe(201);
    expect((await orderRows())[0].items[0]).toMatchObject({ unit_price_kobo: 5_000_000, line_total_kobo: 10_000_000 });
  });
});

describe('edits of one row', () => {
  it('two store profile edits, and two application edits, are both saved with retries off', async () => {
    const a = await applicant();
    const ctx = await ctxOf(a.user.id);
    for (let i = 0; i < 5; i++) {
      expect((await inOrder((h) => seller.updateStore(ctx, actor, { contactPhone: `+234 803 000 11${i}0` }, o, h), (h) => seller.updateStore(ctx, actor, { contactEmail: `r${i}@shop.test` }, o, h))).map(short)).toEqual(['ok', 'ok']);
      expect((await inOrder((h) => seller.updateApplication(ctx, actor, { city: `Town ${i}` }, h), (h) => seller.updateStore(ctx, actor, { description: `We sell strong leather bags, version ${i}.` }, o, h))).map(short)).toEqual(['ok', 'ok']);
      expect(await storeRow(a.sellerId)).toMatchObject({ contact_phone: `+234 803 000 11${i}0`, contact_email: `r${i}@shop.test`, business_city: `Town ${i}`, description: `We sell strong leather bags, version ${i}.` });
      const both = await Promise.all([1, 2, 3, 4].map((n) => settle(seller.updateStore(ctx, actor, { contactPhone: `+234 803 000 2${i}${n}0` }, o, { attempts: 1 }))));
      expect(both.map(short)).toEqual(['ok', 'ok', 'ok', 'ok']);
    }
  });

  it('two edits of one product, and two edits of one variant', async () => {
    const s = await shop();
    const ctx = await ctxOf(s.user.id);
    const f = await productIn(s.sellerId, 'ACTIVE');
    expect((await inOrder((h) => products.updateProduct(ctx, f.id, actor, { name: 'One' }, o, h), (h) => products.updateProduct(ctx, f.id, actor, { name: 'Two' }, o, h))).map(short)).toEqual(['ok', 'ok']);
    // The second row's old value is what the first committed
    expect((await auditRows(s.sellerId, 'product_updated')).map((r) => (r.meta.values as { name: object }).name)).toEqual([{ old: expect.any(String), new: 'One' }, { old: 'One', new: 'Two' }]);
    // Price and compare-at checked on the combined, committed result
    const r = await inOrder((h) => variants.updateVariant(ctx, f.id, f.variantId, actor, { compareAtKobo: 3_100_000 }, h), (h) => variants.updateVariant(ctx, f.id, f.variantId, actor, { priceKobo: 3_200_000 }, h));
    expect(r.map(short)).toEqual(['ok', '422 VALIDATION_FAILED']);
  });
});

describe('unique values claimed at the same moment', () => {
  it('one SKU: two variant creates, two variant edits, a create and an edit, two product creates', async () => {
    const s = await shop();
    const ctx = await ctxOf(s.user.id);
    const [f, g] = [await productIn(s.sellerId), await productIn(s.sellerId)];
    let n = 0;
    const create = (p: typeof f, sku: string) => (h: object) => variants.createVariant(ctx, p.id, actor, { sku, priceKobo: 100, initialStock: 5, colorId: p.spareColorId }, h);
    const edit = (p: typeof f, sku: string) => (h: object) => variants.updateVariant(ctx, p.id, p.variantId, actor, { sku, priceKobo: 100 + ++n }, h);
    const model = (sku: string) => (h: object) => products.createProduct(ctx, actor, draft(f.categoryId, `Model ${++n}`, sku), h);
    const pairs: [string, (h: object) => Promise<unknown>, (h: object) => Promise<unknown>][] = [
      ['A', create(f, `${s.prefix}-A`), create(g, `${s.prefix}-A`)], ['B', edit(f, `${s.prefix}-B`), edit(g, `${s.prefix}-B`)], ['C', edit(f, `${s.prefix}-C`), create(g, `${s.prefix}-C`)],
    ];
    for (const [name, first, second] of pairs) {
      const audits = (await auditRows(s.sellerId)).length;
      const r = await inOrder(first, second);
      expect(r.map(short), name).toEqual(['ok', '409 SKU_TAKEN']);
      expect((await pool.query('SELECT count(*)::int AS n FROM product_variants WHERE sku = $1', [`${s.prefix}-${name}`])).rows[0].n).toBe(1);
      expect((await auditRows(s.sellerId)).length - audits, name).toBe(name === 'A' ? 1 : 2); // only the winner's rows
    }
    expect((await pool.query('SELECT count(*)::int AS n FROM inventory_movements')).rows[0].n).toBe(1);
    // Two product creates of one store run one after the other on the quota guard
    expect((await inOrder(model(`${s.prefix}-D`), model(`${s.prefix}-D`))).map(short)).toEqual(['ok', '409 SKU_TAKEN']);
  });

  it('the first claim rolls back: the second succeeds', async () => {
    const s = await shop();
    const ctx = await ctxOf(s.user.id);
    const [f, g] = [await productIn(s.sellerId), await productIn(s.sellerId)];
    const sku = `${s.prefix}-X`;
    let second!: Promise<unknown>;
    const first = await settle(variants.updateVariant(ctx, f.id, f.variantId, actor, { sku }, { beforeCommit: async () => {
      second = settle(variants.updateVariant(ctx, g.id, g.variantId, actor, { sku }, { attempts: 1 }));
      await waitUntilBlocked();
      throw new Error('boom');
    } }));
    expect([first.ok, (await second as { ok: boolean }).ok]).toEqual([false, true]);
    expect((await variantRow(g.variantId)).sku).toBe(sku);
  });

  it('one product name from two stores: both succeed with different slugs', async () => {
    const [a, b] = [await shop(), await shop()];
    const cat = (await productIn(a.sellerId)).categoryId;
    const [ca, cb] = [await ctxOf(a.user.id), await ctxOf(b.user.id)];
    const r = await inOrder((h) => products.createProduct(ca, actor, draft(cat, 'Tote'), h), (h) => products.createProduct(cb, actor, draft(cat, 'Tote'), h));
    expect(r.map((x) => (x as { value: { slug: string } }).value.slug)).toEqual(['tote', 'tote-2']);
  });
});

describe('limits in parallel', () => {
  it('product limit: 5 creates, 5 restores, and a mix, one place below it, 10 times: exactly one succeeds', async () => {
    const s = await shop();
    const ctx = await ctxOf(s.user.id);
    const archived: Awaited<ReturnType<typeof productIn>>[] = [];
    for (let i = 0; i < 5; i++) archived.push(await productIn(s.sellerId, 'ARCHIVED'));
    await pool.query(`INSERT INTO products (seller_id, category_id, slug, name, subtitle, description) SELECT $1, $2, 'bulk-' || n, 'Bulk', '', '' FROM generate_series(1, $3::int) n`,
      [s.sellerId, archived[0].categoryId, STORE_QUOTAS.products - 1]);
    const count = async () => (await pool.query(`SELECT count(*)::int AS n FROM products WHERE seller_id = $1 AND status <> 'ARCHIVED'`, [s.sellerId])).rows[0].n;
    const create = () => products.createProduct(ctx, actor, draft(archived[0].categoryId, 'Racer'));
    const restore = (i: number) => products.restoreProduct(ctx, archived[i].id, actor);
    for (let round = 0; round < 10; round++) {
      for (const batch of [[0, 1, 2, 3, 4].map(() => create), [0, 1, 2, 3, 4].map((i) => () => restore(i)), [create, () => restore(0), create, () => restore(1), create]]) {
        const results = await Promise.all(batch.map((run) => settle(run())));
        expect(results.map(short).sort()).toEqual(['409 QUOTA_REACHED', '409 QUOTA_REACHED', '409 QUOTA_REACHED', '409 QUOTA_REACHED', 'ok']);
        expect(await count()).toBe(STORE_QUOTAS.products);
        await pool.query(`DELETE FROM products WHERE name = 'Racer'`);
        await pool.query(`UPDATE products SET status = 'ARCHIVED' WHERE id = ANY($1)`, [archived.map((f) => f.id)]);
      }
    }
  }, 60_000);

  it('a checkout in the same store does not wait for a product create that holds the quota guard', async () => {
    await makeRates();
    const s = await shop();
    const ctx = await ctxOf(s.user.id);
    const f = await productIn(s.sellerId, 'ACTIVE');
    await pool.query('UPDATE product_variants SET stock = 10 WHERE product_id = $1', [f.id]);
    const buyer = await buyerWith(f.variantId);
    const total = await buyer.total();
    let during = 0;
    await products.createProduct(ctx, actor, draft(f.categoryId, 'During checkout'), { beforeCommit: async () => { during = (await buyer.checkout(total)).status; } });
    expect(during).toBe(201);
  });

  it('per-product limits: images, colours, sizes and variants, one place below each', async () => {
    const s = await shop();
    const ctx = await ctxOf(s.user.id);
    const f = await productIn(s.sellerId);
    await pool.query(`INSERT INTO product_images (product_id, url, alt) SELECT $1, '/g' || n, 'G' FROM generate_series(1, 5) n`, [f.id]);
    await pool.query(`INSERT INTO product_colors (product_id, code, name, hex) SELECT $1, 'g' || n, 'G', '#000000' FROM generate_series(1, 17) n`, [f.id]);
    await pool.query(`INSERT INTO product_sizes (product_id, code, label) SELECT $1, 'g' || n, 'G' FROM generate_series(1, 27) n`, [f.id]);
    const { rows: pairs } = await pool.query(`SELECT c.id AS c, z.id AS z FROM product_colors c, product_sizes z WHERE c.product_id = $1 AND z.product_id = $1 AND c.code LIKE 'g%' AND z.code LIKE 'g%' LIMIT 102`, [f.id]);
    for (const [i, p] of pairs.slice(0, 97).entries()) await pool.query('INSERT INTO product_variants (product_id, sku, price_kobo, color_id, size_id) VALUES ($1, $2, 100, $3, $4)', [f.id, `G-${i}`, p.c, p.z]);
    const five = [0, 1, 2, 3, 4];
    const batches = {
      product_images: five.map((i) => () => parts.createImage(ctx, f.id, actor, { url: `${IMG}/${i}.png`, alt: 'x' }, o)),
      product_colors: five.map((i) => () => parts.createColor(ctx, f.id, actor, { code: `r${i}`, name: 'R', hex: '#000000' })),
      product_sizes: five.map((i) => () => parts.createSize(ctx, f.id, actor, { code: `r${i}`, label: 'R' })),
      product_variants: five.map((i) => () => variants.createVariant(ctx, f.id, actor, { sku: `${s.prefix}-R${i}`, priceKobo: 100, initialStock: 0, colorId: pairs[97 + i].c, sizeId: pairs[97 + i].z })),
    };
    const limits = { product_images: 8, product_colors: 20, product_sizes: 30, product_variants: 100 };
    for (const [table, runs] of Object.entries(batches)) {
      const results = await Promise.all(runs.map((run) => settle(run())));
      expect(results.filter((r) => r.ok).length, table).toBe(1);
      expect(results.filter((r) => short(r) === '409 QUOTA_REACHED').length, table).toBe(4);
      expect((await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE product_id = $1`, [f.id])).rows[0].n, table).toBe(limits[table as keyof typeof limits]);
    }
  });

  it('deleting a colour or size against a variant that starts using it, both orders: no variant ever loses it', async () => {
    const s = await shop();
    const ctx = await ctxOf(s.user.id);
    for (const part of ['color', 'size'] as const) for (const deleteFirst of [true, false]) {
      const f = await productIn(s.sellerId);
      const remove = (h: object) => (part === 'color' ? parts.deleteColor(ctx, f.id, f.spareColorId, actor, h) : parts.deleteSize(ctx, f.id, f.spareSizeId, actor, h));
      const sku = `${s.prefix}-${part}${deleteFirst}`.toUpperCase();
      const use = (h: object) => variants.createVariant(ctx, f.id, actor, { sku, priceKobo: 100, initialStock: 0, colorId: part === 'color' ? f.spareColorId : null, sizeId: part === 'size' ? f.spareSizeId : null }, h);
      const r = (await (deleteFirst ? inOrder(remove, use) : inOrder(use, remove))).map(short);
      expect(r).toEqual(['ok', deleteFirst ? '422 VALIDATION_FAILED' : `409 ${part.toUpperCase()}_IN_USE`]);
      const { rows } = await pool.query(`SELECT ${part}_id AS part FROM product_variants WHERE sku = $1`, [sku]);
      expect(rows).toEqual(deleteFirst ? [] : [{ part: part === 'color' ? f.spareColorId : f.spareSizeId }]);
    }
  });
});

describe('seller against admin and member changes, both orders', () => {
  it('suspension against a product edit, a price change, a create and a profile edit', async () => {
    const s = await shop();
    const ctx = await ctxOf(s.user.id);
    const f = await productIn(s.sellerId, 'ACTIVE');
    let n = 0;
    const writes: ((h: object) => Promise<unknown>)[] = [
      (h) => products.updateProduct(ctx, f.id, actor, { name: `Name ${++n}` }, o, h), (h) => variants.updateVariant(ctx, f.id, f.variantId, actor, { priceKobo: 3_000_000 + ++n }, h),
      (h) => products.createProduct(ctx, actor, draft(f.categoryId, `New ${++n}`), h), (h) => seller.updateStore(ctx, actor, { contactPhone: `+234 803 000 ${1000 + ++n}` }, o, h),
    ];
    const suspend = (h: object) => stores.suspendSeller(s.sellerId, actor, { reason: 'Reason' }, h);
    for (const [i, write] of writes.entries()) {
      expect((await inOrder(write, suspend)).map(short), `write ${i} first`).toEqual(['ok', 'ok']);
      await stores.reinstateSeller(s.sellerId, actor);
      const audits = (await auditRows(s.sellerId)).length;
      expect((await inOrder(suspend, write)).map(short), `suspension before write ${i}`).toEqual(['ok', '409 STORE_STATUS_NOT_ALLOWED']);
      expect((await auditRows(s.sellerId)).length).toBe(audits + 1); // the suspension only
      await stores.reinstateSeller(s.sellerId, actor);
    }
  });

  it('take-down against an edit; approve against withdraw', async () => {
    const s = await shop();
    const ctx = await ctxOf(s.user.id);
    const down = (id: string) => (h: object) => review.takeDownProduct(id, actor, { reason: 'Reason' }, h);
    const rename = (id: string) => (h: object) => products.updateProduct(ctx, id, actor, { sku: null, name: 'Edited' }, o, h);
    const plainEdit = (id: string) => (h: object) => products.updateProduct(ctx, id, actor, { name: 'Edited' }, o, h);
    const f1 = await productIn(s.sellerId, 'ACTIVE');
    expect((await inOrder(plainEdit(f1.id), down(f1.id))).map(short)).toEqual(['ok', 'ok']);
    const f2 = await productIn(s.sellerId, 'ACTIVE');
    expect((await inOrder(down(f2.id), rename(f2.id))).map(short)).toEqual(['ok', 'ok']); // now REJECTED, so a SKU edit is allowed
    expect((await productRow(f2.id))).toMatchObject({ status: 'REJECTED', name: 'Edited' });
    const approve = (id: string) => (h: object) => review.approveProduct(id, actor, h);
    const withdraw = (id: string) => (h: object) => products.withdrawProduct(ctx, id, actor, h);
    const [p1, p2] = [await productIn(s.sellerId, 'PENDING_REVIEW'), await productIn(s.sellerId, 'PENDING_REVIEW')];
    expect((await inOrder(approve(p1.id), withdraw(p1.id))).map(short)).toEqual(['ok', '409 PRODUCT_STATUS_NOT_ALLOWED']);
    expect((await inOrder(withdraw(p2.id), approve(p2.id))).map(short)).toEqual(['ok', '409 PRODUCT_STATUS_NOT_ALLOWED']);
    expect([(await productRow(p1.id)).status, (await productRow(p2.id)).status]).toEqual(['ACTIVE', 'DRAFT']);
  });

  it('store approval against an application edit', async () => {
    const approve = (id: string) => (h: object) => stores.approveSeller(id, actor, { checklist: [1, 2, 3, 4, 5, 6] }, { regNumberRequired: false }, h);
    const a = await applicant();
    const b = await applicant();
    const edit = async (userId: string) => { const c = await ctxOf(userId); return (h: object) => seller.updateApplication(c, actor, { city: 'Yaba' }, h); };
    expect((await inOrder(approve(a.sellerId), await edit(a.user.id))).map(short)).toEqual(['ok', '409 STORE_STATUS_NOT_ALLOWED']);
    expect((await inOrder(await edit(b.user.id), approve(b.sellerId))).map(short)).toEqual(['ok', 'ok']);
  });

  it('a member removed or demoted against their own profile and product edits', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    // Member management is build step 6; this uses its approved locks: store FOR SHARE, member row FOR UPDATE
    const change = (userId: string, statement: ReturnType<typeof sql>) => (h: { beforeCommit?: () => Promise<void> }) => withTxRetry(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM sellers WHERE id = ${s.sellerId} FOR SHARE`);
      await tx.execute(sql`SELECT 1 FROM seller_members WHERE seller_id = ${s.sellerId} AND user_id = ${userId} FOR UPDATE`);
      await tx.execute(statement);
      await h.beforeCommit?.();
    }, { label: 'test', attempts: 1 });
    for (const [kind, refusal] of [['remove', '404 NO_STORE'], ['demote', '403 STORE_PERMISSION_DENIED']] as const) for (const target of ['profile', 'product'] as const) for (const changeFirst of [true, false]) {
      const m = await member(s.sellerId, 'MANAGER');
      const ctx = await ctxOf(m.user.id);
      const run = change(m.user.id, kind === 'remove' ? sql`DELETE FROM seller_members WHERE user_id = ${m.user.id}` : sql`UPDATE seller_members SET role = 'STAFF' WHERE user_id = ${m.user.id}`);
      const phone = `+234 803 ${m.user.id.replace(/\D/g, '').padEnd(7, '1').slice(0, 7)}`;
      const edit = (h: object) => (target === 'profile' ? seller.updateStore(ctx, actor, { contactPhone: phone }, o, h) : products.updateProduct(ctx, f.id, actor, { name: phone }, o, h));
      const r = (await (changeFirst ? inOrder(run, edit) : inOrder(edit, run))).map(short);
      expect(r, `${kind} ${target} changeFirst=${changeFirst}`).toEqual(['ok', changeFirst ? refusal : 'ok']);
    }
  });
});

describe('product emails through the real worker (9.2)', () => {
  it('approved, rejected and taken down are SENT to the store owner, with the reason', async () => {
    const s = await shop();
    const admin = await adminUser();
    const [a, b, c] = [await productIn(s.sellerId, 'PENDING_REVIEW'), await productIn(s.sellerId, 'PENDING_REVIEW'), await productIn(s.sellerId, 'ACTIVE')];
    await db.execute(sql`DELETE FROM outbox_events`);
    const decide = (id: string, action: string) => api().post(`/api/v1/admin/products/${id}/${action}`).set(admin.h).send({ reason: 'Photos are blurry.' });
    for (const [id, action] of [[a.id, 'approve'], [b.id, 'reject'], [c.id, 'take-down']]) expect((await decide(id, action)).status).toBe(200);
    const sent: { to: string; subject: string; text: string }[] = [];
    const worker = createOutboxWorker({ name: 'fake', send: async (m) => { sent.push(m as never); } }, { batchSize: 10, sendTimeoutMs: 300, leaseSeconds: 1, maxAttempts: 8, recordMarginMs: 400, preSendMarginMs: 100 });
    expect(await worker.runOnce()).toMatchObject({ claimed: 3, sent: 3, failed: 0, retried: 0 });
    expect(new Set(sent.map((m) => m.to))).toEqual(new Set([s.user.email]));
    const name = async (id: string) => (await productRow(id)).name;
    expect(sent.map((m) => m.subject).sort()).toEqual([`KOVA: ${await name(a.id)} is approved`, `KOVA: ${await name(b.id)} was not approved`, `KOVA: ${await name(c.id)} was taken off sale`].sort());
    expect(sent.filter((m) => m.text.includes('Reason: Photos are blurry.'))).toHaveLength(2);
  });
});
