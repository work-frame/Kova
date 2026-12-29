/** Shared setup for the seller portal tests (applications, store guard, products, admin review). */
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { db, pool } from '../src/db/client.js';
import { sellerMembers } from '../src/db/schema.js';
import { redis } from '../src/shared/redis.js';
import { createApp } from '../src/app.js';
import type { PolicyConfig, ReviewCapabilities } from '../src/config/sellerPolicy.js';
import { backgroundWork } from '../src/shared/background.js';
import { makeCategory, makeProduct } from './fixtures.js';
import { app as mainApp, authed, login, makeUser } from './helpers.js';

export const BOTH_REVIEW_PATHS: ReviewCapabilities = { admin: { sellerReview: true, productReview: true }, operator: null };

/** Development/test settings under which the whole lifecycle works (6.1a table, first row) */
export const OPEN_CONFIG: Partial<PolicyConfig> = {
  SELLER_APPLICATIONS_ENABLED: 'true', ADMIN_API_ENABLED: 'true', ADMIN_MFA_DEV_BYPASS: 'true',
};

/**
 * Applications open, with injected capabilities. The admin API is on with the development bypass.
 */
export const openApp = createApp({ config: OPEN_CONFIG, capabilities: BOTH_REVIEW_PATHS });
/** Admin API on with the bypass; the applications switch is off, so applications stay closed */
export const adminApp = createApp({ config: { ADMIN_API_ENABLED: 'true', ADMIN_MFA_DEV_BYPASS: 'true' } });

export const api = (app = openApp) => request(app);

export async function customer(overrides: Parameters<typeof makeUser>[0] = {}) {
  const user = await makeUser({ emailVerifiedAt: new Date(), ...overrides });
  const { token } = await login(user.email);
  if (!token) throw new Error(`login failed for ${user.email}`);
  return { user, token, h: authed(token) };
}

export async function adminUser() {
  return customer({ role: 'ADMIN' });
}

let n = 0;
export function applicationBody(overrides: Record<string, unknown> = {}) {
  n++;
  return {
    storeName: `Lagos Leather ${n} ${Math.random().toString(36).slice(2, 6)}`,
    businessType: 'REGISTERED_BUSINESS',
    registrationNumber: 'rc 1234567',
    city: 'Ikeja',
    state: 'Lagos',
    contactEmail: 'Shop@Leather.test',
    contactPhone: '+234 803 000 0000',
    description: 'Handmade leather bags, belts and wallets from Lagos.',
    acceptTerms: true,
    ...overrides,
  };
}

/** Apply through the API; returns the response */
export function apply(h: Record<string, string>, body = applicationBody(), app = openApp) {
  return request(app).post('/api/v1/seller/application').set(h).send(body);
}

/** A customer with a PENDING store made through the real application route */
export async function applicant(body = applicationBody()) {
  const c = await customer();
  const res = await apply(c.h, body);
  if (res.status !== 201) throw new Error(`apply failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { ...c, sellerId: res.body.data.sellerId as string, application: res.body.data };
}

/** Add a member directly (invitations are build step 6) and sign them in */
export async function member(sellerId: string, role: 'MANAGER' | 'STAFF') {
  const c = await customer();
  await db.insert(sellerMembers).values({ sellerId, userId: c.user.id, role });
  return c;
}

/**
 * An ADMIN account WITH a membership row (D8 test only). The database refuses this (both D8 triggers), so the test
 * switches the promotion trigger off inside one transaction as the table owner, then on again before commit.
 */
export async function adminWithMembership(sellerId: string) {
  const c = await customer();
  await db.insert(sellerMembers).values({ sellerId, userId: c.user.id, role: 'STAFF' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE users DISABLE TRIGGER users_admin_not_member');
    await client.query(`UPDATE users SET role = 'ADMIN' WHERE id = $1`, [c.user.id]);
    await client.query('ALTER TABLE users ENABLE TRIGGER users_admin_not_member');
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  return c;
}

/** Forget a rate limit's counters (the SELLER_APPLY limit is 3 a day; some tests need more) */
export async function clearLimit(name: string) {
  const keys = await redis.keys(`rl:${name}:*`);
  if (keys.length) await redis.del(...keys);
}

export async function auditRows(sellerId: string, type?: string) {
  const { rows } = await pool.query(
    `SELECT type, user_id AS "userId", seller_id AS "sellerId", ip, user_agent AS "userAgent", meta FROM audit_events
     WHERE seller_id = $1 ${type ? 'AND type = $2' : ''} ORDER BY created_at, id`, type ? [sellerId, type] : [sellerId]);
  return rows as { type: string; userId: string | null; sellerId: string; ip: string | null; userAgent: string | null; meta: Record<string, unknown> }[];
}

export async function outboxRows(sellerId: string) {
  const { rows } = await pool.query(`SELECT type, payload FROM outbox_events WHERE aggregate_id = $1 ORDER BY created_at, id`, [sellerId]);
  return rows as { type: string; payload: Record<string, unknown> }[];
}

export async function storeRow(sellerId: string) {
  const { rows } = await pool.query(`SELECT * FROM sellers WHERE id = $1`, [sellerId]);
  return rows[0];
}

/** Set a store's status and resubmission count directly (test setup only) */
export async function setStore(sellerId: string, values: { status?: string; resubmissions?: number }) {
  await pool.query(`UPDATE sellers SET status = COALESCE($2::seller_status, status), resubmissions = COALESCE($3, resubmissions) WHERE id = $1`,
    [sellerId, values.status ?? null, values.resubmissions ?? null]);
}

// ---- Products (step 3) ----

export const IMG = 'https://img.kova.test/p';
export const PATH = '/api/v1/seller/products';

/** An APPROVED store with its owner signed in */
export async function shop(body = applicationBody()) {
  const a = await applicant(body);
  await setStore(a.sellerId, { status: 'APPROVED' });
  return { ...a, prefix: a.application.skuPrefix as string };
}

let p = 0;
/**
 * A complete product in the given status, inserted directly: a colour and a size in use, one of each not in use, two
 * images and two variants (N30,000 and N40,000), with the store's own SKU prefix.
 */
export async function productIn(sellerId: string, status = 'DRAFT') {
  const n = ++p;
  const { rows: [{ prefix }] } = await pool.query(`SELECT sku_prefix AS prefix FROM sellers WHERE id = $1`, [sellerId]);
  const cat = await makeCategory(`step3-${n}-${Math.random().toString(36).slice(2, 7)}`);
  const slug = `item-${n}-${Math.random().toString(36).slice(2, 7)}`;
  const { product, variants } = await makeProduct(sellerId, cat.id, slug, [{ price: 30_000, color: 'black', size: 'm', stock: 0 }, { price: 40_000, color: 'black', stock: 0 }]);
  await pool.query(`UPDATE product_variants SET sku = $2 || '-' || sku WHERE product_id = $1`, [product.id, prefix]);
  await pool.query(`UPDATE products SET status = $2::product_status, sku = $3, submitted_at = CASE WHEN $2 = 'PENDING_REVIEW' THEN now() END WHERE id = $1`,
    [product.id, status, `${prefix}-M${n}`]);
  const { rows: [spare] } = await pool.query(`INSERT INTO product_colors (product_id, code, name, hex, sort_order) VALUES ($1, 'spare', 'Spare', '#ffffff', 5) RETURNING id`, [product.id]);
  const { rows: [spareSize] } = await pool.query(`INSERT INTO product_sizes (product_id, code, label, sort_order) VALUES ($1, 'xl', 'XL', 5) RETURNING id`, [product.id]);
  const { rows: images } = await pool.query(`SELECT id FROM product_images WHERE product_id = $1 ORDER BY sort_order, id`, [product.id]);
  return {
    id: product.id, slug, categoryId: cat.id, prefix: prefix as string, variantId: variants[0].id, variant2: variants[1].id,
    colorId: variants[0].colorId!, sizeId: variants[0].sizeId!, spareColorId: spare.id as string, spareSizeId: spareSize.id as string,
    imageId: images[0].id as string, imageIds: images.map((i) => i.id as string),
  };
}
export type Fixture = Awaited<ReturnType<typeof productIn>>;

export async function productRow(id: string) {
  return (await pool.query(`SELECT * FROM products WHERE id = $1`, [id])).rows[0];
}
export async function variantRow(id: string) {
  return (await pool.query(`SELECT * FROM product_variants WHERE id = $1`, [id])).rows[0];
}

const SNAPSHOT_TABLES = ['products', 'product_colors', 'product_sizes', 'product_images', 'product_variants', 'inventory_movements',
  'sellers', 'seller_members', 'seller_quota_guards', 'audit_events', 'outbox_events', 'orders', 'stock_reservations'];
/** Every row of every table a seller or admin write can touch. Waits for background sign-in audit rows first. */
export async function snapshot(): Promise<Record<string, unknown>> {
  await backgroundWork.drain(5_000);
  const out: Record<string, unknown> = {};
  for (const t of SNAPSHOT_TABLES) {
    out[t] = (await pool.query(`SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]') AS rows FROM ${t} t`)).rows[0].rows;
  }
  return out;
}

/**
 * Wait until `n` database sessions of this test database are really waiting for a lock, as PostgreSQL reports it.
 * Replaces "sleep a while and hope it is blocked". Fails after 4 seconds.
 */
export async function waitUntilBlocked(n = 1) {
  const deadline = Date.now() + 4_000;
  for (;;) {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
    if (rows[0].n >= n) return;
    if (Date.now() > deadline) throw new Error(`expected ${n} session(s) waiting for a lock, saw ${rows[0].n}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export type Outcome = { ok: true; value: unknown } | { ok: false; status?: number; code?: string; error: unknown };
export const settle = (promise: Promise<unknown>): Promise<Outcome> => promise.then(
  (value) => ({ ok: true as const, value }),
  (error) => ({ ok: false as const, status: error?.status, code: error?.code ?? error?.cause?.code, error }));

type Hooks = { attempts: number; beforeCommit?: () => Promise<void> };
/**
 * Run two writes in a fixed order: the second starts when the first has done all its work but not committed, and the
 * first commits only once the second is really blocked by it. Retries are off, so a deadlock cannot be hidden.
 */
export async function inOrder(first: (h: Hooks) => Promise<unknown>, second: (h: Hooks) => Promise<unknown>): Promise<[Outcome, Outcome]> {
  let p2: Promise<Outcome> | undefined;
  const r1 = await settle(first({ attempts: 1, beforeCommit: async () => {
    p2 = settle(second({ attempts: 1 }));
    await waitUntilBlocked();
  } }));
  if (!p2) throw new Error(`the first write never reached its commit: ${JSON.stringify(r1)}`);
  return [r1, await p2];
}
export const short = (o: Outcome) => (o.ok ? 'ok' : `${o.status ?? ''} ${o.code ?? String(o.error)}`.trim());

/** A signed-in buyer with an address and one line in the bag, ready to check out */
export async function buyerWith(variantId: string, quantity = 1) {
  const b = await customer();
  const address = await request(mainApp).post('/api/v1/account/addresses').set(b.h).send({ label: 'Home', firstName: 'Ada', lastName: 'Obi', addressLine1: '1 Allen Avenue', city: 'Ikeja', state: 'Lagos', country: 'Nigeria', phone: '+234 803 000 0000' });
  if (address.status !== 201) throw new Error(JSON.stringify(address.body));
  const add = await request(mainApp).post('/api/v1/bag/items').set(b.h).send({ variantId, quantity });
  if (add.status !== 201) throw new Error(JSON.stringify(add.body));
  const total = async () => (await request(mainApp).get('/api/v1/bag').set(b.h)).body.data.summary.total as number;
  const checkout = (expectedTotal: number) => request(mainApp).post('/api/v1/checkout').set(b.h).set('Idempotency-Key', randomUUID())
    .send({ addressId: address.body.data.id, expectedTotal }).then((r) => r);
  return { ...b, total, checkout };
}
