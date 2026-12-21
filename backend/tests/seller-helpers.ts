/** Shared setup for the seller portal step 2 tests (applications, store guard, admin review). */
import request from 'supertest';
import { db, pool } from '../src/db/client.js';
import { sellerMembers } from '../src/db/schema.js';
import { redis } from '../src/shared/redis.js';
import { createApp } from '../src/app.js';
import type { PolicyConfig, ReviewCapabilities } from '../src/config/sellerPolicy.js';
import { authed, login, makeUser } from './helpers.js';

export const BOTH_REVIEW_PATHS: ReviewCapabilities = { admin: { sellerReview: true, productReview: true }, operator: null };

/** Development/test settings under which the whole lifecycle works (6.1a table, first row) */
export const OPEN_CONFIG: Partial<PolicyConfig> = {
  SELLER_APPLICATIONS_ENABLED: 'true', ADMIN_API_ENABLED: 'true', ADMIN_MFA_DEV_BYPASS: 'true',
};

/**
 * Applications open: built with injected capabilities, because product review only arrives in build step 3 (6.1a).
 * The admin API is on with the development bypass.
 */
export const openApp = createApp({ config: OPEN_CONFIG, capabilities: BOTH_REVIEW_PATHS });
/** Admin API on with the bypass, but real capabilities, so applications stay closed (step 2) */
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
