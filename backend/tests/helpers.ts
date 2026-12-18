import request from 'supertest';
import argon2 from 'argon2';
import { pool, db } from '../src/db/client.js';
import { sellerMembers, sellerQuotaGuards, sellers, users } from '../src/db/schema.js';
import { redis } from '../src/shared/redis.js';
import { testOutbox } from '../src/shared/mailer.js';
import { createApp } from '../src/app.js';
import { backgroundWork } from '../src/shared/background.js';

export const app = createApp();
export const ORIGIN = 'http://localhost:5173';
export const browser = { Origin: ORIGIN, 'X-KOVA-Client': 'web' };

/**
 * Wait for the writes released from the gate, and anything else tracked, to settle within limitMs. If that cannot
 * finish, fail with how much is still running (and the original failure, if there was one).
 */
async function settleReleased(released: { settled: Promise<void> }, limitMs: number, failure?: unknown) {
  const deadline = Date.now() + limitMs;
  const settled = await Promise.race([
    released.settled.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), limitMs).unref()),
  ]);
  try {
    if (!settled) throw new Error('released writes did not settle');
    await backgroundWork.drain(Math.max(1, deadline - Date.now()));
  } catch {
    const before = failure ? `failed (${(failure as Error).message ?? failure}) and ` : '';
    throw new Error(`resetDatabase: ${before}could not finish cleanup: ${backgroundWork.running} background database write(s) still running after ${limitMs} ms`);
  }
}

async function truncateWithRetry(truncate: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query(truncate);
      return;
    } catch (err) {
      if ((err as { code?: string }).code !== '40P01' || attempt >= 5) throw err; // retry deadlocks only
      await new Promise((r) => setTimeout(r, 50 * attempt));
    }
  }
}

/**
 * Extra safeguard after the tracked background writes have settled: no pool connection checked out and none waited
 * for (a test that kept a connection, or untracked work). Fails with a clear message after limitMs.
 */
export async function waitForQuietPool(limitMs = 10_000) {
  const deadline = Date.now() + limitMs;
  for (;;) {
    await new Promise((r) => setImmediate(r)); // let callbacks that are about to start a query do so first
    const inUse = pool.totalCount - pool.idleCount;
    if (inUse === 0 && pool.waitingCount === 0) return;
    if (Date.now() > deadline) {
      throw new Error(`resetDatabase: ${inUse} database connection(s) still in use and ${pool.waitingCount} waiting after ${limitMs} ms (a connection was not released, or a background write is stuck)`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

/**
 * Empty every table and the test Redis database (fast, keeps schema), with no background write from the previous test
 * able to land afterwards. Requests start some database writes without waiting (audit rows, session "last used");
 * they are tracked from the moment they are called (shared/background.ts).
 *
 * A gate is closed for the whole reset: background writes called at any point wait at it and cannot touch the
 * database. Each round:
 *  1. wait for every tracked write already running (including one called but not yet connected), then for a quiet pool;
 *  2. wipe the tables (retried on deadlock as a backstop; TRUNCATE is all-or-nothing), then Redis and the test outbox;
 *  3. if nothing waited at the gate and nothing is running, remove the gate and return in the same synchronous step:
 *     there is no await between the last check and the end of the reset;
 *  4. otherwise rotate: close the next gate first, then open the current one, wait for every write it released to
 *     settle (anything they call waits at the new gate), and start another round, so the tables are wiped again.
 * At most 3 rounds. On every normal way out, success or failure, released writes are waited for first: the helper
 * never returns or throws while tracked writes still run.
 *
 * Exception: every wait is limited by quietLimitMs. If released writes cannot settle within it (a write is stuck),
 * the helper stops waiting and throws, saying how many writes are still running; the gate is then removed so later
 * code is not blocked, and those writes may finish after the error. This bounded failure is the only case in which
 * the helper exits with tracked work still running.
 */
export async function resetDatabase(opts: { quietLimitMs?: number } = {}) {
  const limit = opts.quietLimitMs ?? 10_000;
  const { rows } = await pool.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
  const truncate = `TRUNCATE TABLE ${rows.map((r) => `"public"."${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`;
  const gate = backgroundWork.hold();
  try {
    for (let round = 1; ; round++) {
      let failure: unknown;
      try {
        await backgroundWork.drain(limit);
        await waitForQuietPool(limit);
        if (rows.length) await truncateWithRetry(truncate);
        if (redis.status === 'wait') await redis.connect();
        await redis.flushdb();
        testOutbox.length = 0;
      } catch (err) {
        failure = err;
      }
      if (!failure && gate.held === 0 && backgroundWork.running === 0) {
        gate.release();                 // nothing waited: done, with no await after this check
        return;
      }
      const last = failure !== undefined || round >= 3;
      const held = gate.held;
      const released = last ? gate.release() : gate.rotate();
      await settleReleased(released, limit, failure);
      if (failure) throw failure;
      if (last) {
        throw new Error(`resetDatabase: background writes kept starting during the reset (${held} held in round ${round}); all of them have settled`);
      }
    }
  } finally {
    gate.release();                     // only does something on the bounded-timeout path; see above
  }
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

let storeSeq = 0;
/**
 * Insert a store the way the application will (docs/seller-portal.md 5.3a): the store, its OWNER member and its
 * quota guard in one transaction, because the database checks at commit that every store has exactly one owner.
 * Each store gets its own SKU prefix unless one is given.
 */
export async function insertStore(values: Omit<typeof sellers.$inferInsert, 'skuPrefix'> & { skuPrefix?: string }) {
  return db.transaction(async (tx) => {
    const skuPrefix = values.skuPrefix ?? `T${(++storeSeq).toString(36).toUpperCase().padStart(4, '0')}`;
    const [store] = await tx.insert(sellers).values({ ...values, skuPrefix }).returning();
    await tx.insert(sellerMembers).values({ sellerId: store.id, userId: store.userId, role: 'OWNER' });
    await tx.insert(sellerQuotaGuards).values({ sellerId: store.id });
    return store;
  });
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
