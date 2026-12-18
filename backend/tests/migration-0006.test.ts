/**
 * Migration 0006_seller_portal on a copy of existing data (gates S1 and S7; docs/seller-portal.md section 4.3).
 *
 * Each test rebuilds the schema at migration 0005 INSIDE one transaction on its own connection, adds data the way
 * it existed before the seller portal, runs 0006 statement by statement (exactly as the Drizzle migrator splits it),
 * checks the result, and rolls everything back. Nothing persists, even if the test process dies (the connection
 * closing rolls the transaction back).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { pool } from '../src/db/client.js';
import { resetDatabase } from './helpers.js';

afterAll(() => pool.end());
beforeEach(() => resetDatabase());

const dir = 'drizzle';
const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
const statementsOf = (file: string) =>
  readFileSync(join(dir, file), 'utf8').split('--> statement-breakpoint').map((x) => x.trim()).filter(Boolean);
const before0006 = files.filter((f) => f < '0006');
const m0006 = files.find((f) => f.startsWith('0006_'))!;

/** Rebuild public at 0005 inside an open transaction, run setup, then 0006. Always rolled back. */
async function withMigration(
  setup: (c: pg.PoolClient) => Promise<void>,
  check: (c: pg.PoolClient, failure: Error | null) => Promise<void>,
) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('DROP SCHEMA public CASCADE');
    await c.query('CREATE SCHEMA public');
    for (const f of before0006) for (const stmt of statementsOf(f)) await c.query(stmt);
    await setup(c);
    await c.query('SAVEPOINT before_0006');
    let failure: Error | null = null;
    try {
      for (const stmt of statementsOf(m0006)) await c.query(stmt);
    } catch (e) {
      failure = e as Error;
      await c.query('ROLLBACK TO SAVEPOINT before_0006');
    }
    await check(c, failure);
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    c.release();
  }
}

// ---- data as it existed at 0005 ---------------------------------------------------------------------------------

async function user(c: pg.PoolClient, email: string, role: 'CUSTOMER' | 'ADMIN' = 'CUSTOMER') {
  const { rows: [u] } = await c.query(
    "INSERT INTO users (email, password_hash, first_name, last_name, role) VALUES ($1, 'x', 'A', 'B', $2) RETURNING id", [email, role]);
  return u.id as string;
}

async function seller(c: pg.PoolClient, ownerId: string, slug: string) {
  const { rows: [s] } = await c.query(
    `INSERT INTO sellers (user_id, store_name, slug, contact_email, contact_phone, business_city, business_state, status)
     VALUES ($1, $2, $2, 'x@test.ng', '+234', 'Lekki', 'Lagos', 'APPROVED') RETURNING id`, [ownerId, slug]);
  return s.id as string;
}

let catSeq = 0;
async function productWith(c: pg.PoolClient, sellerId: string, slug: string, model: string | null,
  variants: { sku: string; stock: number; color?: boolean; size?: boolean }[]) {
  const { rows: [cat] } = await c.query("INSERT INTO categories (slug, name) VALUES ($1, $1) RETURNING id", [`cat-${++catSeq}`]);
  const { rows: [p] } = await c.query(
    `INSERT INTO products (seller_id, category_id, slug, sku, name, subtitle, description, status, min_price_kobo)
     VALUES ($1, $2, $3, $4, $3, 's', 'd', 'ACTIVE', 100000) RETURNING id`, [sellerId, cat.id, slug, model]);
  const { rows: [color] } = await c.query("INSERT INTO product_colors (product_id, code, name, hex) VALUES ($1, 'black', 'Black', '#000') RETURNING id", [p.id]);
  const { rows: [size] } = await c.query("INSERT INTO product_sizes (product_id, code, label) VALUES ($1, 'm', 'M') RETURNING id", [p.id]);
  await c.query("INSERT INTO product_images (product_id, color_id, url, alt) VALUES ($1, $2, '/a.jpg', 'a')", [p.id, color.id]);
  let i = 0;
  for (const v of variants) {
    await c.query(
      'INSERT INTO product_variants (product_id, color_id, size_id, sku, price_kobo, stock) VALUES ($1, $2, $3, $4, 100000, $5)',
      [p.id, v.color === false ? null : color.id, v.size ? size.id : null, v.sku, v.stock]);
    i++;
  }
  return { productId: p.id as string, colorId: color.id as string, sizeId: size.id as string };
}

/** A copy of the seeded shape: KOVA Studio with KV- SKUs (one variant out of stock), plus stores with no products. */
async function seededShape(c: pg.PoolClient) {
  const studioOwner = await user(c, 'studio@kova.ng');
  await user(c, 'admin@kova.ng', 'ADMIN'); // the seed admin exists but owns no store
  const studio = await seller(c, studioOwner, 'kova-studio');
  await productWith(c, studio, 'commuter', 'KV-CR-01', [
    { sku: 'KV-CR-01-BLK', stock: 12 }, { sku: 'KV-CR-01-BLK-M', stock: 0, size: true },
  ]);
  await productWith(c, studio, 'tote', 'KV-TT-02', [{ sku: 'KV-TT-02-BLK', stock: 4 }]);
  const leather = await seller(c, await user(c, 'leather@test.ng'), 'lagos-leather-co'); // no products: LAGO
  const leather2 = await seller(c, await user(c, 'leather2@test.ng'), 'lagos-leather-two'); // LAGO taken: LAG2
  const test = await seller(c, await user(c, 'testshop@test.ng'), 'test-shop'); // TEST reserved: TES2
  return { studio, leather, leather2, test };
}

describe('Migration 0006 on a copy of the seeded data (4.3)', () => {
  it('backfills owners, quota guards, SKU prefixes and opening stock, and adds the composite keys', async () => {
    let ids: Awaited<ReturnType<typeof seededShape>>;
    await withMigration(async (c) => { ids = await seededShape(c); }, async (c, failure) => {
      expect(failure).toBeNull();
      const { rows: prefixes } = await c.query('SELECT slug, sku_prefix FROM sellers ORDER BY slug');
      // Both Lagos stores want LAGO; stores are processed in id order, so the lower id gets it and the other LAG2
      const lagosFirst = ids.leather < ids.leather2;
      expect(prefixes).toEqual([
        { slug: 'kova-studio', sku_prefix: 'KV' },
        { slug: 'lagos-leather-co', sku_prefix: lagosFirst ? 'LAGO' : 'LAG2' },
        { slug: 'lagos-leather-two', sku_prefix: lagosFirst ? 'LAG2' : 'LAGO' },
        { slug: 'test-shop', sku_prefix: 'TES2' },
      ]);
      const { rows: owners } = await c.query(
        "SELECT count(*)::int AS n, bool_and(m.user_id = s.user_id AND m.role = 'OWNER') AS ok FROM sellers s JOIN seller_members m ON m.seller_id = s.id");
      expect(owners[0]).toEqual({ n: 4, ok: true });
      expect((await c.query('SELECT count(*)::int AS n FROM seller_quota_guards')).rows[0].n).toBe(4);
      // one OPENING row per variant with stock, none for the out-of-stock one; the ledger adds up
      const { rows: opening } = await c.query(
        `SELECT v.sku, m.delta, m.stock_after, m.reason, m.seller_id = $1 AS own_store, m.actor_user_id
           FROM inventory_movements m JOIN product_variants v ON v.id = m.variant_id ORDER BY v.sku`, [ids.studio]);
      expect(opening).toEqual([
        { sku: 'KV-CR-01-BLK', delta: 12, stock_after: 12, reason: 'OPENING', own_store: true, actor_user_id: null },
        { sku: 'KV-TT-02-BLK', delta: 4, stock_after: 4, reason: 'OPENING', own_store: true, actor_user_id: null },
      ]);
      const { rows: [sums] } = await c.query(
        `SELECT bool_and(v.stock = coalesce((SELECT sum(delta) FROM inventory_movements m WHERE m.variant_id = v.id), 0)) AS ok
           FROM product_variants v`);
      expect(sums.ok).toBe(true);
      // the existing data is untouched
      expect((await c.query('SELECT count(*)::int AS n FROM product_variants')).rows[0].n).toBe(3);
      expect((await c.query("SELECT count(*)::int AS n FROM product_variants WHERE color_id IS NOT NULL")).rows[0].n).toBe(3);
      // the new rules are live in the same transaction
      const { rows: fks } = await c.query(
        "SELECT conname FROM pg_constraint WHERE conname LIKE '%same_product_fk' ORDER BY conname");
      expect(fks.map((r) => r.conname)).toEqual([
        'product_images_color_same_product_fk', 'product_variants_color_same_product_fk', 'product_variants_size_same_product_fk',
      ]);
      const { rows: notNull } = await c.query(
        "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'sellers' AND column_name = 'sku_prefix'");
      expect(notNull[0].is_nullable).toBe('NO');
    });
  });

  it('D8 preflight: stops, changing nothing, when an existing store is owned by an ADMIN account', async () => {
    await withMigration(async (c) => {
      await seededShape(c);
      await seller(c, await user(c, 'boss@kova.ng', 'ADMIN'), 'admin-run-shop');
    }, async (c, failure) => {
      expect(failure?.message).toMatch(/D8 preflight failed/);
      expect(failure?.message).toMatch(/admin-run-shop/);
      expect(failure?.message).toMatch(/boss@kova\.ng/);
      // rolled back to before 0006: no new table, no new column
      expect((await c.query("SELECT to_regclass('public.seller_members') AS t")).rows[0].t).toBeNull();
      expect((await c.query(
        "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'sellers' AND column_name = 'sku_prefix'")).rows[0].n).toBe(0);
    });
  });

  it('stops with the list when a store has SKUs with different prefixes', async () => {
    await withMigration(async (c) => {
      const s = await seller(c, await user(c, 'mixed@test.ng'), 'mixed-shop');
      await productWith(c, s, 'mixed', 'AB-01', [{ sku: 'CD-01-X', stock: 1 }]);
    }, async (_c, failure) => {
      expect(failure?.message).toMatch(/SKU prefix backfill: store mixed-shop .* different or missing prefixes: AB, CD/);
    });
  });

  it('stops when a store other than KOVA Studio uses a reserved prefix', async () => {
    await withMigration(async (c) => {
      const s = await seller(c, await user(c, 'copycat@test.ng'), 'copycat');
      await productWith(c, s, 'copy', 'KV-99', [{ sku: 'KV-99-X', stock: 1 }]);
    }, async (_c, failure) => {
      expect(failure?.message).toMatch(/store copycat uses reserved prefix KV/);
    });
  });

  it("stops with the list when a variant uses another product's colour", async () => {
    await withMigration(async (c) => {
      const s = await seller(c, await user(c, 'cross@test.ng'), 'cross-shop');
      const a = await productWith(c, s, 'a', 'CS-A', [{ sku: 'CS-A-1', stock: 1 }]);
      const b = await productWith(c, s, 'b', 'CS-B', [{ sku: 'CS-B-1', stock: 1, color: false }]);
      await c.query("UPDATE product_variants SET color_id = $1 WHERE sku = 'CS-B-1'", [a.colorId]);
      void b;
    }, async (_c, failure) => {
      expect(failure?.message).toMatch(/use another product's colour or size.*variant .* colour/);
    });
  });
});
