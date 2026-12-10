import request from 'supertest';
import argon2 from 'argon2';
import { pool, db } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { redis } from '../src/shared/redis.js';
import { testOutbox } from '../src/shared/mailer.js';
import { createApp } from '../src/app.js';

export const app = createApp();
export const ORIGIN = 'http://localhost:5173';
export const browser = { Origin: ORIGIN, 'X-KOVA-Client': 'web' };

/** Empty every table and the test Redis database (fast, keeps schema). */
export async function resetDatabase() {
  const { rows } = await pool.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
  if (rows.length) await pool.query(`TRUNCATE TABLE ${rows.map((r) => `"public"."${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  if (redis.status === 'wait') await redis.connect();
  await redis.flushdb();
  testOutbox.length = 0;
}

export async function closeConnections() {
  await pool.end();
  redis.disconnect();
}

let passwordHashCache: string | undefined;
/** Insert a user directly (faster than the register endpoint). Password: "Passw0rd!x" */
export async function makeUser(overrides: Partial<typeof users.$inferInsert> = {}) {
  passwordHashCache ??= await argon2.hash('Passw0rd!x', { type: argon2.argon2id });
  const [u] = await db
    .insert(users)
    .values({ email: `user${Math.random().toString(36).slice(2, 8)}@test.ng`, passwordHash: passwordHashCache, firstName: 'Ada', lastName: 'Obi', ...overrides })
    .returning();
  return u;
}

/** Extract the refresh cookie value from a response */
export function refreshCookieOf(res: request.Response) {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('kova_rt='));
  return raw ? { header: raw, value: raw.split(';')[0].slice('kova_rt='.length) } : undefined;
}

export async function login(email: string, password = 'Passw0rd!x', opts: { ip?: string; rememberMe?: boolean } = {}) {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .set('X-Forwarded-For', opts.ip ?? '203.0.113.10')
    .send({ email, password, rememberMe: opts.rememberMe });
  return { res, token: res.body?.data?.accessToken as string, cookie: refreshCookieOf(res)?.value };
}

export const refresh = (cookie: string, headers: Record<string, string> = browser) =>
  request(app).post('/api/v1/auth/refresh').set(headers).set('Cookie', `kova_rt=${cookie}`);

export const authed = (token: string) => ({ Authorization: `Bearer ${token}` });
