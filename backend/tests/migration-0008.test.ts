/**
 * Migration 0008_inventory on data as it exists at 0007, inside one transaction that is always rolled back (the method
 * of migration-0006.test.ts).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it } from 'vitest';
import type pg from 'pg';
import { pool } from '../src/db/client.js';
import { resetDatabase } from './helpers.js';

afterAll(() => pool.end());
beforeEach(() => resetDatabase());

const files = readdirSync('drizzle').filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
const run = async (c: pg.PoolClient, file: string) => {
  for (const stmt of readFileSync(join('drizzle', file), 'utf8').split('--> statement-breakpoint')) if (stmt.trim()) await c.query(stmt);
};

/** A store with one variant per stock number; each with stock gets the OPENING line it has today */
async function shopAt0007(c: pg.PoolClient, stocks: number[]) {
  const id = async (text: string, values: unknown[] = []) => (await c.query(`${text} RETURNING id`, values)).rows[0].id as string;
  const user = await id(`INSERT INTO users (email, password_hash, first_name, last_name) VALUES ('m@test.ng', 'x', 'A', 'B')`);
  const seller = await id(`INSERT INTO sellers (user_id, store_name, slug, contact_email, contact_phone, business_city, business_state, status, sku_prefix) VALUES ($1, 'M', 'm', 'x@test.ng', '+234', 'Lekki', 'Lagos', 'APPROVED', 'MM')`, [user]);
  await c.query(`INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [seller, user]);
  const category = await id(`INSERT INTO categories (slug, name) VALUES ('m', 'M')`);
  const variants: string[] = [];
  for (const [i, stock] of stocks.entries()) {
    const product = await id(`INSERT INTO products (seller_id, category_id, slug, name, subtitle, description, min_price_kobo) VALUES ($1, $2, $3, 'M', 's', 'd', 100)`, [seller, category, `m${i}`]);
    variants.push(await id('INSERT INTO product_variants (product_id, sku, price_kobo, stock) VALUES ($1, $2, 100, $3)', [product, `MM-${i}`, stock]));
    if (stock) await line(c, variants[i], seller, stock, stock, 'OPENING');
  }
  await c.query('SET CONSTRAINTS ALL IMMEDIATE'); // run the commit-time checks now: here the data is not committed first
  return { seller, variants };
}
const line = (c: pg.PoolClient, variant: string, seller: string, delta: number, after: number, reason: string) =>
  c.query('INSERT INTO inventory_movements (variant_id, seller_id, delta, stock_after, reason) VALUES ($1, $2, $3, $4, $5)', [variant, seller, delta, after, reason]);

async function at0007(fn: (c: pg.PoolClient) => Promise<void>) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('DROP SCHEMA public CASCADE');
    await c.query('CREATE SCHEMA public');
    for (const f of files.filter((x) => x < '0008')) await run(c, f);
    await fn(c);
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    c.release();
  }
}
const m0008 = files.find((f) => f.startsWith('0008_'))!;

it('keeps every ledger row as it was, numbers it 1, gives stores the number 3, and numbers new lines after it', async () => {
  await at0007(async (c) => {
    const { seller, variants } = await shopAt0007(c, [12, 0, 4]);
    const before = (await c.query('SELECT to_jsonb(m) AS row FROM inventory_movements m ORDER BY id')).rows.map((r) => r.row);
    expect(before).toHaveLength(2);
    await run(c, m0008);
    const after = (await c.query('SELECT to_jsonb(m) AS row FROM inventory_movements m ORDER BY id')).rows.map((r) => r.row);
    expect(after).toEqual(before.map((r) => ({ ...r, movement_no: 1, request_id: null })));
    expect((await c.query('SELECT low_stock_threshold AS n FROM sellers')).rows).toEqual([{ n: 3 }]);
    await line(c, variants[0], seller, 1, 13, 'RESTOCK');
    await line(c, variants[1], seller, 1, 1, 'RESTOCK');
    expect((await c.query('SELECT variant_id, max(movement_no) AS n FROM inventory_movements GROUP BY 1')).rows.map((r) => [variants.indexOf(r.variant_id), r.n]).sort()).toEqual([[0, 2], [1, 1], [2, 1]]);
  });
});

it('is refused, with nothing changed, if a variant already has two lines', async () => {
  await at0007(async (c) => {
    const { seller, variants } = await shopAt0007(c, [12]);
    await line(c, variants[0], seller, 1, 13, 'RESTOCK');
    await c.query('SAVEPOINT s');
    await expect(run(c, m0008)).rejects.toMatchObject({ code: '23505' });
    await c.query('ROLLBACK TO SAVEPOINT s');
    const { rows } = await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('movement_no', 'request_id', 'low_stock_threshold')`);
    expect(rows).toEqual([]);
    expect((await c.query('SELECT count(*)::int AS n FROM inventory_movements')).rows[0].n).toBe(2);
  });
});
