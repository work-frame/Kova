/**
 * Outbox worker (design section 2a), gates G3 and G4, against the actual worker, a real SMTP server and the database.
 * Timings scaled down as the test plan says: send timeout 300 ms, lease 1 s (rule: 1 s >= 2 x 300 ms + 400 ms margin).
 */
import request from 'supertest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db, pool } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { logger } from '../src/shared/logger.js';
import { httpAdapter, smtpAdapter } from '../src/modules/outbox/adapters.js';
import { messageIdFor, renderEvent } from '../src/modules/outbox/messages.js';
import { assertLeaseRule, BACKOFF_SECONDS, createOutboxWorker, type OutboxHooks } from '../src/modules/outbox/worker.js';
import { createOwnerAlertScheduler, listEvents, maybeSendOwnerAlert, openAlertConnections, OWNER_ALERT_KEYS, retryEvents, type AlertConnections } from '../src/modules/outbox/ops.js';
import { Redis } from 'ioredis';
import pgLib from 'pg';
import http from 'node:http';
import { createShutdown, trackRequests } from '../src/shared/shutdown.js';
import { redis } from '../src/shared/redis.js';
import * as bag from '../src/modules/bag/bag.service.js';
import { placeOrder } from '../src/modules/orders/checkout.service.js';
import { cancelOrder } from '../src/modules/orders/orders.service.js';
import { app, closeConnections, makeUser, resetDatabase } from './helpers.js';
import { makeCategory, makeOrder, makeProduct, makeRates, makeStore } from './fixtures.js';
import { startHttp, startSilentTcp, startSmtp, waitFor } from './mailServers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { vi.restoreAllMocks(); while (cleanups.length) await cleanups.pop()!(); });

const SETTINGS = { batchSize: 5, sendTimeoutMs: 300, leaseSeconds: 1, maxAttempts: 8, recordMarginMs: 400, preSendMarginMs: 100 };
const FROM = 'KOVA <no-reply@kova.ng>';
const TOKEN = 'test-monitor-token-0123456789abcdef';

async function smtpServer(behave?: Parameters<typeof startSmtp>[0]) {
  const srv = await startSmtp(behave);
  cleanups.push(srv.close);
  return { srv, adapter: smtpAdapter({ host: '127.0.0.1', port: srv.port, from: FROM, sendTimeoutMs: SETTINGS.sendTimeoutMs }) };
}
const worker = (adapter: Parameters<typeof createOutboxWorker>[0], hooks?: OutboxHooks, extra: Partial<typeof SETTINGS> = {}) =>
  createOutboxWorker(adapter, { ...SETTINGS, ...extra }, { hooks });

/** n outbox events for real orders (one order each) */
async function events(n: number, type = 'order.created') {
  const u = await makeUser();
  const { store } = await makeStore(`Store ${randomUUID().slice(0, 6)}`);
  const out = [];
  for (let i = 0; i < n; i++) {
    const { order } = await makeOrder(u.id, [{ sellerId: store.id, items: [{ unitPriceKobo: 1_000_000 }] }]);
    const [e] = await db.insert(s.outboxEvents).values({ type, aggregateId: order.id, payload: { orderId: order.id } }).returning();
    out.push(e);
  }
  return out;
}
const row = async (id: string) => (await db.select().from(s.outboxEvents).where(eq(s.outboxEvents.id, id)))[0];
const expireLeases = () => db.execute(sql`UPDATE outbox_events SET lease_until = now() - interval '1 second' WHERE status = 'SENDING'`);
const makeDue = () => db.execute(sql`UPDATE outbox_events SET next_attempt_at = now() WHERE status = 'PENDING'`);
const ops = () => request(app).get('/api/v1/health/ops').set('X-Monitor-Token', TOKEN);
const logged = (spy: ReturnType<typeof vi.spyOn>, msg: string) => spy.mock.calls.filter((c) => c[1] === msg);

describe('claim, send, record', () => {
  it('sends an event once, marks it SENT and puts the event id in Message-ID', async () => {
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    const r = await worker(adapter).runOnce();
    expect(r).toMatchObject({ claimed: 1, sent: 1 });
    expect(await row(e.id)).toMatchObject({ status: 'SENT', attempts: 1, leaseOwner: null, leaseUntil: null });
    expect(srv.messages).toHaveLength(1);
    expect(srv.messages[0]).toMatchObject({ to: 'ada@test.ng', messageId: messageIdFor(e.id) });
    expect(srv.messages[0].subject).toContain('received');
    expect((await worker(adapter).runOnce()).claimed).toBe(0); // nothing left
  });

  it('holds no transaction and no row lock while talking to the provider', async () => {
    let idleInTx = -1;
    let lockable = false;
    const [e] = await events(1);
    const { adapter } = await smtpServer(async () => {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND state LIKE 'idle in transaction%' AND pid <> pg_backend_pid()`);
      idleInTx = rows[0].n;
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT id FROM outbox_events WHERE id = $1 FOR UPDATE NOWAIT`, [e.id]);
        lockable = true;
      } finally {
        await c.query('ROLLBACK'); c.release();
      }
      return 'accept' as const;
    });
    expect((await worker(adapter).runOnce()).sent).toBe(1);
    expect(idleInTx).toBe(0);
    expect(lockable).toBe(true);
  });

  it('refuses a lease shorter than 2 x send timeout + margin at startup', () => {
    expect(() => assertLeaseRule({ batchSize: 5, sendTimeoutMs: 30_000, leaseSeconds: 89, maxAttempts: 8 })).toThrow(/lease too short/i);
    expect(() => assertLeaseRule({ batchSize: 5, sendTimeoutMs: 30_000, leaseSeconds: 90, maxAttempts: 8 })).not.toThrow();
    expect(() => assertLeaseRule({ batchSize: 5, sendTimeoutMs: 30_000, leaseSeconds: 120, maxAttempts: 8 })).not.toThrow(); // defaults
    expect(() => createOutboxWorker(smtpAdapter({ host: 'x', port: 1, from: FROM, sendTimeoutMs: 300 }), { ...SETTINGS, leaseSeconds: 0.9 })).toThrow(/lease too short/i);
  });
});

describe('G3: timeouts in the real adapters, retried with the same idempotency key', () => {
  it('SMTP: a send that hangs is aborted at the timeout, the socket closed, and the retry reuses the Message-ID', async () => {
    const { srv, adapter } = await smtpServer((n) => (n === 1 ? 'hang' : 'accept'));
    const [e] = await events(1);
    const w = worker(adapter);
    const t0 = Date.now();
    expect(await w.runOnce()).toMatchObject({ claimed: 1, retried: 1 });
    expect(Date.now() - t0).toBeLessThan(900);
    const after = await row(e.id);
    expect(after).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'timeout' });
    const waitS = (after.nextAttemptAt.getTime() - Date.now()) / 1000;
    expect(waitS).toBeGreaterThan(55); expect(waitS).toBeLessThan(61);
    await waitFor(() => srv.closes.length >= 1 && srv.open === 0, 1000);

    await makeDue();
    expect((await w.runOnce()).sent).toBe(1);
    expect(srv.messages).toHaveLength(1); // the hung attempt never completed
    expect(srv.messages[0].messageId).toBe(messageIdFor(e.id));
  });

  it('HTTP: a request that hangs is aborted and closed; the retry carries the same Idempotency-Key', async () => {
    const api = await startHttp((n) => (n === 1 ? 'hang' : 'ok'));
    cleanups.push(api.close);
    const [e] = await events(1);
    const w = worker(httpAdapter({ url: api.url, apiKey: 'k', from: FROM }));
    expect(await w.runOnce()).toMatchObject({ retried: 1 });
    expect((await row(e.id)).lastError).toBe('timeout');
    await waitFor(() => api.closes.length >= 1, 1000);
    await makeDue();
    expect((await w.runOnce()).sent).toBe(1);
    expect(api.requests.map((r) => r.headers['idempotency-key'])).toEqual([e.id, e.id]);
    expect(api.requests.map((r) => r.body.headers['Message-ID'])).toEqual([messageIdFor(e.id), messageIdFor(e.id)]);
  });
});

describe('G4: pause, lease expiry and recovery against the actual worker', () => {
  it('a worker paused before its lease check releases the event unsent, without using an attempt', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    const paused = worker(adapter, { beforeLeaseCheck: () => new Promise((r) => setTimeout(r, 700)) }); // 300 ms left < 400 ms needed
    expect(await paused.runOnce()).toMatchObject({ claimed: 1, released: 1, sent: 0 });
    expect(await row(e.id)).toMatchObject({ status: 'PENDING', attempts: 0, leaseOwner: null });
    expect(srv.messages).toHaveLength(0);
    expect(logged(warn, 'outbox.released_unsent')).toHaveLength(1);
    expect((await worker(adapter).runOnce()).sent).toBe(1); // due straight away
  });

  it('a worker that loses its lease while rendering does not send: the second lease check stops it', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    let resume!: () => void;
    let atGate!: () => void;
    const reachedGate = new Promise<void>((r) => { atGate = r; });
    const gate = new Promise<void>((r) => { resume = r; });
    const a = worker(adapter, { beforeSend: async () => { atGate(); await gate; } }); // after rendering
    const aRun = a.runOnce();
    await reachedGate;            // A passed its first check and rendered, then froze
    await expireLeases();
    const b = worker(adapter);
    expect(await b.runOnce()).toMatchObject({ claimed: 1, sent: 1 }); // B reclaims and sends
    resume();
    expect(await aRun).toMatchObject({ claimed: 1, sent: 0, leaseLost: 1 });
    expect(srv.messages).toHaveLength(1); // A never called the provider
    expect(await row(e.id)).toMatchObject({ status: 'SENT', attempts: 2, leaseOwner: null });
    const lost = logged(warn, 'outbox.lease_lost');
    expect(lost).toHaveLength(1);
    expect(lost[0][0]).toMatchObject({ eventId: e.id, owner: a.owner, step: 'pre_send_check' });
  });

  it('a render that leaves too little lease releases the event unsent, attempt returned (second check)', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    // lease 1 s; needs send timeout 300 ms + margin 100 ms left; 700 ms spent after rendering leaves about 300 ms
    const slow = worker(adapter, { beforeSend: () => new Promise((r) => setTimeout(r, 700)) });
    expect(await slow.runOnce()).toMatchObject({ claimed: 1, released: 1, sent: 0 });
    expect(await row(e.id)).toMatchObject({ status: 'PENDING', attempts: 0, leaseOwner: null });
    expect(srv.messages).toHaveLength(0);
    expect(logged(warn, 'outbox.released_unsent')[0][0]).toMatchObject({ eventId: e.id, step: 'pre_send_check' });
    expect((await worker(adapter).runOnce()).sent).toBe(1);
  });

  it('a worker paused after its last lease check, at the provider call: both send with one idempotency key, only the owner records', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    let resume!: () => void;
    let atGate!: () => void;
    const reachedGate = new Promise<void>((r) => { atGate = r; });
    const gate = new Promise<void>((r) => { resume = r; });
    const a = worker(adapter, { beforeProviderCall: async () => { atGate(); await gate; } });
    const aRun = a.runOnce();
    await reachedGate;            // A passed both lease checks and is frozen just before the provider call
    await expireLeases();         // its lease runs out while frozen
    const b = worker(adapter);
    expect(await b.runOnce()).toMatchObject({ claimed: 1, sent: 1 }); // B reclaims and sends
    resume();                     // A wakes up inside its send
    expect(await aRun).toMatchObject({ claimed: 1, sent: 0, leaseLost: 1 });

    expect(srv.messages).toHaveLength(2); // at-least-once: the overlap the design accepts
    expect(new Set(srv.messages.map((m) => m.messageId))).toEqual(new Set([messageIdFor(e.id)]));
    expect(await row(e.id)).toMatchObject({ status: 'SENT', attempts: 2, leaseOwner: null }); // A's late result changed nothing
    const lost = logged(warn, 'outbox.lease_lost');
    expect(lost).toHaveLength(1);
    expect(lost[0][0]).toMatchObject({ eventId: e.id, owner: a.owner, step: 'record_sent' });
  });

  it('a stale worker cannot record a failure over the new owner either (fencing)', async () => {
    const { adapter } = await smtpServer();
    const [e] = await events(1);
    let resume!: () => void; let atGate!: () => void;
    const reached = new Promise<void>((r) => { atGate = r; });
    const gate = new Promise<void>((r) => { resume = r; });
    const failing = { name: 'failing', send: async () => { throw new Error('provider down'); } };
    const a = createOutboxWorker(failing, SETTINGS, { hooks: { beforeProviderCall: async () => { atGate(); await gate; } } });
    const aRun = a.runOnce();
    await reached;
    await expireLeases();
    const claimed = await worker(adapter).claim(); // B owns it now (a crash after claiming: it never records)
    expect(claimed.claimed).toHaveLength(1);
    resume();
    expect(await aRun).toMatchObject({ leaseLost: 1, retried: 0 });
    const r = await row(e.id);
    expect(r.status).toBe('SENDING');
    expect(r.lastError).toBeNull();
    expect(r.leaseOwner).not.toBe(a.owner);
  });

  it('eight crashes with no provider answer end FAILED: logged, audited, never claimed again, /health/ops 503', async () => {
    const error = vi.spyOn(logger, 'error');
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    for (let i = 1; i <= 8; i++) {
      const crashed = worker(adapter);
      expect((await crashed.claim()).claimed).toHaveLength(1); // claimed, then the process "dies"
      await expireLeases();
    }
    expect(await row(e.id)).toMatchObject({ status: 'SENDING', attempts: 8 });
    const r = await worker(adapter).runOnce();
    expect(r).toMatchObject({ abandonedFailed: 1, claimed: 0 });
    expect(await row(e.id)).toMatchObject({ status: 'FAILED', attempts: 8, leaseOwner: null, lastError: 'Abandoned: worker lease expired on the final attempt' });
    expect(srv.messages).toHaveLength(0);
    expect(logged(error, 'outbox.failed')).toHaveLength(1);
    const audits = await db.select().from(s.auditEvents).where(eq(s.auditEvents.type, 'outbox_failed'));
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toMatchObject({ eventId: e.id, reason: 'abandoned' });
    expect((await worker(adapter).runOnce()).claimed).toBe(0);
    const res = await ops();
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ outboxFailed: 1, problems: ['outbox_failed'] });
  });

  it('five provider failures then three crashes also end FAILED', async () => {
    const { srv, adapter } = await smtpServer(() => 'reject');
    const [e] = await events(1);
    for (let i = 0; i < 5; i++) { expect((await worker(adapter).runOnce()).retried).toBe(1); await makeDue(); }
    for (let i = 0; i < 3; i++) { await worker(adapter).claim(); await expireLeases(); }
    expect((await worker(adapter).runOnce()).abandonedFailed).toBe(1);
    expect(await row(e.id)).toMatchObject({ status: 'FAILED', attempts: 8 });
    expect(srv.messages).toHaveLength(0);
  });

  it('a crash with attempts left is reclaimed after the lease and sent normally', async () => {
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    await worker(adapter).claim();
    expect((await worker(adapter).runOnce()).claimed).toBe(0); // lease still live: nobody may take it
    await expireLeases();
    expect(await worker(adapter).runOnce()).toMatchObject({ claimed: 1, sent: 1 });
    expect(await row(e.id)).toMatchObject({ status: 'SENT', attempts: 2 });
    expect(srv.messages.map((m) => m.messageId)).toEqual([messageIdFor(e.id)]);
  });
});

describe('concurrency, retries and the attempt limit', () => {
  it('three workers claiming at once never take the same event; each of 15 events is sent exactly once', async () => {
    const { srv, adapter } = await smtpServer(() => ({ delayMs: 50 }));
    const evs = await events(15);
    const ws = [worker(adapter), worker(adapter), worker(adapter)];
    const claimedBy = new Map<string, string>();
    // claims through the workers' own claim step, all at the same moment
    const claims = await Promise.all(ws.map((w) => w.claim()));
    claims.forEach((c, i) => c.claimed.forEach((e) => { expect(claimedBy.has(e.id)).toBe(false); claimedBy.set(e.id, ws[i].owner); }));
    expect(claimedBy.size).toBe(15);
    expect(claims.map((c) => c.claimed.length)).toEqual([5, 5, 5]);
    // and full runs in parallel deliver each event once
    await db.execute(sql`UPDATE outbox_events SET status = 'PENDING', lease_owner = NULL, lease_until = NULL, attempts = 0`);
    while ((await db.$count(s.outboxEvents, eq(s.outboxEvents.status, 'SENT'))) < 15) await Promise.all(ws.map((w) => w.runOnce()));
    expect(srv.messages).toHaveLength(15);
    expect(new Set(srv.messages.map((m) => m.messageId))).toEqual(new Set(evs.map((e) => messageIdFor(e.id))));
  });

  it('a batch of 5 slow sends finishes inside the lease, and a second worker gets none of them meanwhile', async () => {
    // each full SMTP conversation takes just under the 300 ms timeout: ~150 ms connection and greeting + 100 ms provider delay
    const { srv, adapter } = await smtpServer(() => ({ delayMs: 100 }));
    await events(5);
    const a = worker(adapter);
    const t0 = Date.now();
    const aRun = a.runOnce();
    await waitFor(async () => (await db.$count(s.outboxEvents, eq(s.outboxEvents.status, 'SENDING'))) === 5);
    expect((await worker(adapter).runOnce()).claimed).toBe(0);
    expect(await aRun).toMatchObject({ claimed: 5, sent: 5, retried: 0, leaseLost: 0 });
    const took = Date.now() - t0;
    expect(took).toBeLessThan(SETTINGS.sendTimeoutMs + 400); // one timeout plus result writes, not 5 x 250 ms
    expect(took).toBeLessThan(SETTINGS.leaseSeconds * 1000);  // inside the lease
    expect(srv.maxOpen).toBe(5); // all five in parallel
  });

  it('backs off 1 min, 5 min, 30 min, 2 h, then 6 h, and fails for good after 8 attempts with an audit record', async () => {
    const error = vi.spyOn(logger, 'error');
    const { adapter } = await smtpServer(() => 'reject');
    const [e] = await events(1);
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 7; attempt++) {
      expect((await worker(adapter).runOnce()).retried).toBe(1);
      const r = await row(e.id);
      expect(r).toMatchObject({ status: 'PENDING', attempts: attempt });
      expect(r.lastError).toMatch(/550|mailbox unavailable/);
      waits.push(Math.round((r.nextAttemptAt.getTime() - Date.now()) / 1000));
      expect((await worker(adapter).runOnce()).claimed).toBe(0); // not due yet
      await makeDue();
    }
    const expected = [60, 300, 1800, 7200, 21600, 21600, 21600];
    waits.forEach((w, i) => { expect(w).toBeGreaterThan(expected[i] - 5); expect(w).toBeLessThanOrEqual(expected[i]); });
    expect(BACKOFF_SECONDS).toEqual([60, 300, 1800, 7200, 21600]);
    expect((await worker(adapter).runOnce()).failed).toBe(1);
    expect(await row(e.id)).toMatchObject({ status: 'FAILED', attempts: 8 });
    expect(logged(error, 'outbox.failed')).toHaveLength(1);
    expect(await db.$count(s.auditEvents, eq(s.auditEvents.type, 'outbox_failed'))).toBe(1);
    expect((await worker(adapter).runOnce()).claimed).toBe(0);
  });

  it('an unknown event type is retried like any failure, never silently dropped', async () => {
    const { adapter } = await smtpServer();
    const [e] = await events(1, 'order.mystery');
    expect((await worker(adapter).runOnce()).retried).toBe(1);
    expect((await row(e.id)).lastError).toMatch(/unknown outbox event type/);
  });
});

describe('running loop and graceful shutdown', () => {
  it('the loop never claims a new batch while one is in flight', async () => {
    const { srv, adapter } = await smtpServer(() => ({ delayMs: 60 }));
    await events(12);
    const w = worker(adapter);
    w.start(10);
    cleanups.push(async () => { await w.stop(1000); });
    await waitFor(() => w.inFlight());
    expect((await w.runOnce()).skipped).toBe(true);
    await waitFor(async () => (await db.$count(s.outboxEvents, eq(s.outboxEvents.status, 'SENT'))) === 12, 5000);
    expect(srv.maxOpen).toBeLessThanOrEqual(5);
    expect(srv.messages).toHaveLength(12);
  });

  it('stop() lets nothing new start, aborts a hung send as a retryable failure, and leaves no event SENDING', async () => {
    const { srv, adapter } = await smtpServer(() => 'hang');
    const [e] = await events(1);
    const w = worker(adapter, undefined, { sendTimeoutMs: 300 });
    w.start(10);
    await waitFor(() => srv.open === 1);
    await w.stop(50);
    expect(await row(e.id)).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'shutdown', leaseOwner: null });
    await waitFor(() => srv.open === 0, 1000);
    const [later] = await events(1);
    await new Promise((r) => setTimeout(r, 150));
    expect(await row(later.id)).toMatchObject({ status: 'PENDING', attempts: 0 }); // stopped worker claims nothing
  });

  it('stop() during the send of the final attempt gives the attempt back: retried after the restart, never FAILED', async () => {
    const error = vi.spyOn(logger, 'error');
    const { srv, adapter } = await smtpServer((n) => (n === 1 ? 'hang' : 'accept'));
    const [e] = await events(1);
    await db.update(s.outboxEvents).set({ attempts: SETTINGS.maxAttempts - 1 }).where(eq(s.outboxEvents.id, e.id));
    const w = worker(adapter, undefined, { sendTimeoutMs: 300 });
    w.start(10);
    await waitFor(() => srv.open === 1);          // claimed: this is attempt 8 of 8, and the send hangs
    await w.stop(50);                              // a deploy restarts the API mid-send
    const after = await row(e.id);
    expect(after).toMatchObject({ status: 'PENDING', attempts: SETTINGS.maxAttempts - 1, lastError: 'shutdown', leaseOwner: null });
    expect(after.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000); // due at once
    expect(await db.$count(s.auditEvents, eq(s.auditEvents.type, 'outbox_failed'))).toBe(0);
    expect(logged(error, 'outbox.failed')).toHaveLength(0);
    expect((await ops()).status).toBe(200);         // a routine restart raises no alert
    await waitFor(() => srv.open === 0, 1000);
    expect(await worker(adapter).runOnce()).toMatchObject({ claimed: 1, sent: 1 }); // the new process sends it
    expect(await row(e.id)).toMatchObject({ status: 'SENT', attempts: SETTINGS.maxAttempts });
  });

  it('a provider failure on the final attempt still ends FAILED (only shutdown gives the attempt back)', async () => {
    const failing = { name: 'failing', send: async () => { throw new Error('provider down'); } };
    const [e] = await events(1);
    await db.update(s.outboxEvents).set({ attempts: SETTINGS.maxAttempts - 1 }).where(eq(s.outboxEvents.id, e.id));
    expect(await createOutboxWorker(failing, SETTINGS).runOnce()).toMatchObject({ failed: 1 });
    expect(await row(e.id)).toMatchObject({ status: 'FAILED', attempts: SETTINGS.maxAttempts, lastError: 'provider down' });
  });

  it('after a hard kill mid-send, a new worker recovers the event once the lease runs out', async () => {
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    await worker(adapter).claim(); // process killed after claiming
    await new Promise((r) => setTimeout(r, 1100)); // real lease (1 s) expires
    expect(await worker(adapter).runOnce()).toMatchObject({ claimed: 1, sent: 1 });
    expect(srv.messages.map((m) => m.messageId)).toEqual([messageIdFor(e.id)]);
  });
});

describe('stalled rendering and the shutdown upper bound', () => {
  /** A second connection holds an exclusive lock, so queries on that table really block */
  async function lockTable(table: 'orders' | 'outbox_events') {
    const c = await pool.connect();
    await c.query('BEGIN');
    await c.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
    let released = false;
    const release = async () => { if (!released) { released = true; await c.query('ROLLBACK'); c.release(); } };
    cleanups.push(release);
    return release;
  }
  const blockedRenders = async () => {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%FROM orders WHERE id = $1%'`);
    return rows[0].n as number;
  };
  const renderBlocked = () => waitFor(async () => (await blockedRenders()) > 0);

  it('an aborted render cancels its query in PostgreSQL at once (not at statement_timeout) and returns the connection', async () => {
    const [e] = await events(1);
    const release = await lockTable('orders');
    const before = pool.totalCount;
    const t0 = Date.now();
    // database time limit 10 s, abort after 200 ms: only a real cancel ends the query early
    await expect(renderEvent(e, 10_000, AbortSignal.timeout(200))).rejects.toThrow('render aborted');
    expect(Date.now() - t0).toBeLessThan(1500);
    await waitFor(async () => (await blockedRenders()) === 0, 1000); // gone while the lock is still held
    expect(pool.waitingCount).toBe(0);
    expect(pool.totalCount).toBeLessThanOrEqual(before + 1);
    expect(pool.idleCount).toBeGreaterThan(0); // the connection came back to the pool, usable
    await release();
    const again = await renderEvent(e, 10_000);
    expect((again as { subject: string }).subject).toContain('received');
  });

  it('a render that hangs on the database times out and counts as a failed attempt', async () => {
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    await lockTable('orders');
    const t0 = Date.now();
    // 5 s lease: this test is about the render timeout, so scheduler pauses must not trigger the pre-send lease check
    const r = await worker(adapter, undefined, { leaseSeconds: 5 }).runOnce();
    expect(Date.now() - t0).toBeLessThan(SETTINGS.sendTimeoutMs + 500);
    expect(r, JSON.stringify(r)).toMatchObject({ claimed: 1, retried: 1, sent: 0 });
    const after = await row(e.id);
    expect(after).toMatchObject({ status: 'PENDING', attempts: 1, leaseOwner: null });
    expect(after.lastError).toMatch(/^render: /);
    expect(srv.messages).toHaveLength(0);
  });

  it('if the cancel request fails, the stuck connection is destroyed within the cleanup limit, never returned to the pool', async () => {
    const [e] = await events(1);
    const release = await lockTable('orders'); // also registered for afterEach cleanup
    try {
      // Follow the one connection the render borrows. (The pool also removes connections that sat idle for 10 s,
      // so counting every 'remove' event would depend on how fast the machine runs the earlier tests.)
      const acquired: unknown[] = [];
      const removed: unknown[] = [];
      const onAcquire = (c: unknown) => acquired.push(c);
      const onRemove = (c: unknown) => removed.push(c);
      pool.on('acquire', onAcquire);
      pool.on('remove', onRemove);
      try {
        const t0 = Date.now();
        // cancel sent to a dead address: PostgreSQL never hears it, the query keeps waiting on the lock
        await expect(renderEvent(e, 10_000, AbortSignal.timeout(200), {
          cancelConnectionString: 'postgresql://kova:kova@127.0.0.1:1/kova', cleanupMs: 300,
        })).rejects.toThrow('render aborted');
        expect(Date.now() - t0).toBeLessThan(1200);     // abort 200 ms + cleanup 300 ms + slack, not 10 s
        expect(acquired).toHaveLength(1);                // the render borrowed exactly one connection
        expect(removed).toContain(acquired[0]);          // and that connection was destroyed, not returned for reuse
        expect(pool.waitingCount).toBe(0);
        const { rows } = await pool.query('SELECT 1 AS ok'); // the pool still serves other work, lock still held
        expect(rows[0].ok).toBe(1);
        // the failed cancel connection did not crash anything; give its error time to surface
        await new Promise((r) => setTimeout(r, 100));
      } finally {
        pool.off('acquire', onAcquire);
        pool.off('remove', onRemove);
      }
    } finally {
      await release(); // released even if an assertion above fails
    }
    // the server-side query ends once the lock goes (or at statement_timeout); nothing is left waiting
    await waitFor(async () => (await blockedRenders()) === 0, 2000);
    expect(((await renderEvent(e, 10_000)) as { subject: string }).subject).toContain('received');
  });

  it('stop() during a stalled render returns promptly and releases the event unsent, attempt returned', async () => {
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    const release = await lockTable('orders');
    const w = worker(adapter, undefined, { sendTimeoutMs: 5_000, leaseSeconds: 11 }); // render limit far above the grace
    w.start(10);
    await renderBlocked();
    const t0 = Date.now();
    expect(await w.stop(100, 1_000)).toEqual({ timedOut: false });
    expect(Date.now() - t0).toBeLessThan(800);
    expect(await row(e.id)).toMatchObject({ status: 'PENDING', attempts: 0, leaseOwner: null, leaseUntil: null });
    // the render query was cancelled, not left waiting for its 5 s statement_timeout, while the lock is still held
    await waitFor(async () => (await blockedRenders()) === 0, 1000);
    await release();
    expect(srv.messages).toHaveLength(0);
  });

  it('stop() has a hard upper bound even when the database blocks the result write; the lease then recovers the event', async () => {
    const error = vi.spyOn(logger, 'error');
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    const unlockOrders = await lockTable('orders');
    const w = worker(adapter, undefined, { sendTimeoutMs: 5_000, leaseSeconds: 11 });
    w.start(10);
    await renderBlocked();
    const unlockOutbox = await lockTable('outbox_events'); // the release write after the abort will block too
    const t0 = Date.now();
    expect(await w.stop(100, 300)).toEqual({ timedOut: true });
    expect(Date.now() - t0).toBeLessThan(700); // grace 100 + hard limit 300 + slack
    const stuck = logged(error, 'outbox.stop_timeout');
    expect(stuck).toHaveLength(1);
    expect(stuck[0][0]).toMatchObject({ eventIds: [e.id] });
    await unlockOutbox(); await unlockOrders();
    // the abandoned write lands once the database frees up; the event is never lost
    await waitFor(async () => (await row(e.id)).status === 'PENDING', 3000);
    expect((await worker(adapter).runOnce()).sent).toBe(1);
    expect(srv.messages.map((m) => m.messageId)).toEqual([messageIdFor(e.id)]);
  });
});

describe('/health/ops for the external monitor', () => {
  const pending = (minutesAgo: number) => events(1).then(([e]) =>
    db.execute(sql`UPDATE outbox_events SET next_attempt_at = now() - make_interval(mins => ${minutesAgo}), created_at = now() - interval '3 days' WHERE id = ${e.id}`));

  it('needs the monitor token', async () => {
    expect((await request(app).get('/api/v1/health/ops')).status).toBe(401);
    expect((await request(app).get('/api/v1/health/ops').set('X-Monitor-Token', 'wrong-token-wrong-token-xx')).status).toBe(401);
    const res = await ops();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', outboxFailed: 0, outboxMaxOverdueMinutes: 0, expiredHoldsWaiting: 0, problems: [] });
  });

  it('alerts on a PENDING event due 16 minutes ago but not 14', async () => {
    await pending(14);
    expect((await ops()).status).toBe(200);
    await pending(16);
    const res = await ops();
    expect(res.status).toBe(503);
    expect(res.body.problems).toEqual(['outbox_stale']);
    expect(res.body.outboxMaxOverdueMinutes).toBeGreaterThanOrEqual(16);
  });

  it('ignores scheduled retries and creation time, and alerts on a lease expired 16 minutes ago but not a live one', async () => {
    const [future] = await events(1);
    await db.execute(sql`UPDATE outbox_events SET next_attempt_at = now() + interval '6 hours', created_at = now() - interval '5 days' WHERE id = ${future.id}`);
    const [live] = await events(1);
    await db.execute(sql`UPDATE outbox_events SET status = 'SENDING', lease_owner = 'w', lease_until = now() + interval '1 minute' WHERE id = ${live.id}`);
    expect((await ops()).status).toBe(200);
    await db.execute(sql`UPDATE outbox_events SET lease_until = now() - interval '16 minutes' WHERE id = ${live.id}`);
    expect((await ops()).body.problems).toEqual(['outbox_stale']);
  });

  it('reports stalled hold cleanup after 10 minutes, and /health/ready stays 200 throughout', async () => {
    const u = await makeUser();
    const { store } = await makeStore('Late Store');
    const { order } = await makeOrder(u.id, [{ sellerId: store.id, items: [{ unitPriceKobo: 500_000 }] }]);
    await db.execute(sql`UPDATE orders SET reserved_until = now() - interval '9 minutes' WHERE id = ${order.id}`);
    expect((await ops()).status).toBe(200);
    await db.execute(sql`UPDATE orders SET reserved_until = now() - interval '11 minutes' WHERE id = ${order.id}`);
    const res = await ops();
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ expiredHoldsWaiting: 1, problems: ['expiry_cleanup_stalled'] });
    expect((await request(app).get('/api/v1/health/ready')).status).toBe(200);
  });
});

describe('outbox:list and outbox:retry', () => {
  async function failedEvent() {
    const [e] = await events(1);
    await db.execute(sql`UPDATE outbox_events SET status = 'FAILED', attempts = 8, last_error = 'provider down' WHERE id = ${e.id}`);
    return e;
  }

  it('lists events with their order number and filters by status', async () => {
    const f = await failedEvent();
    await events(1);
    const failed = await listEvents({ status: 'failed' });
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ id: f.id, status: 'FAILED', attempts: 8, lastError: 'provider down' });
    expect(String(failed[0].orderNumber)).toMatch(/^KV-T-/);
    expect(await listEvents()).toHaveLength(2);
    await expect(listEvents({ status: 'BROKEN' })).rejects.toThrow(/Unknown status/);
  });

  it('retries only FAILED events, refuses SENDING, SENT and unknown ids, audits each reset, and the event then sends', async () => {
    const { srv, adapter } = await smtpServer();
    const f = await failedEvent();
    const [sending, sent] = await events(2);
    await db.execute(sql`UPDATE outbox_events SET status = 'SENDING', lease_owner = 'w', lease_until = now() + interval '1 minute' WHERE id = ${sending.id}`);
    await db.execute(sql`UPDATE outbox_events SET status = 'SENT', sent_at = now() WHERE id = ${sent.id}`);
    const missing = randomUUID();
    const r = await retryEvents({ ids: [f.id, sending.id, sent.id, missing] });
    expect(r.reset.map((x) => x.id)).toEqual([f.id]);
    expect(r.skipped).toEqual(expect.arrayContaining([{ id: sending.id, status: 'SENDING' }, { id: sent.id, status: 'SENT' }]));
    expect(r.notFound).toEqual([missing]);
    expect(await row(f.id)).toMatchObject({ status: 'PENDING', attempts: 0, leaseOwner: null });
    expect(await row(sending.id)).toMatchObject({ status: 'SENDING', leaseOwner: 'w' }); // untouched
    const audit = await db.select().from(s.auditEvents).where(eq(s.auditEvents.type, 'outbox_retry'));
    expect(audit).toHaveLength(1);
    expect(audit[0].meta).toMatchObject({ eventId: f.id, previousError: 'provider down' });
    await expect(retryEvents({ ids: ['not-a-uuid'] })).rejects.toThrow(/Not an event id/);
    expect((await worker(adapter).runOnce()).sent).toBe(1);
    expect(srv.messages.map((m) => m.messageId)).toEqual([messageIdFor(f.id)]);
  });

  it('the CLI only previews --all-failed until --yes is given', async () => {
    const f = await failedEvent();
    const run = (...a: string[]) => execFileSync('npx', ['tsx', 'src/scripts/outbox-retry.ts', ...a], { env: process.env, encoding: 'utf8' });
    expect(run('--all-failed')).toMatch(/1 FAILED event\(s\) would be retried.*--yes/s);
    expect((await row(f.id)).status).toBe('FAILED');
    expect(run('--all-failed', '--yes')).toMatch(/Reset 1 FAILED/);
    expect((await row(f.id)).status).toBe('PENDING');
    const list = execFileSync('npx', ['tsx', 'src/scripts/outbox-list.ts', '--status', 'PENDING'], { env: process.env, encoding: 'utf8' });
    expect(list).toContain(f.id);
  }, 60_000);

  it('emails the owner at most once a day while events are FAILED (secondary alert)', async () => {
    const { srv, adapter } = await smtpServer();
    expect(await maybeSendOwnerAlert(adapter, 300)).toBe(false); // nothing failed
    await failedEvent();
    expect(await maybeSendOwnerAlert(adapter, 300)).toBe(true);
    expect(await maybeSendOwnerAlert(adapter, 300)).toBe(false);
    expect(srv.messages).toHaveLength(1);
    expect(srv.messages[0]).toMatchObject({ to: 'owner@test.ng' });
    expect(srv.messages[0].subject).toMatch(/1 email event/);
    expect(await redis.exists(OWNER_ALERT_KEYS.sending)).toBe(0); // reservation released
  });

  it('a failed owner alert does not silence the next attempt', async () => {
    await failedEvent();
    const down = await smtpServer(() => 'reject');
    expect(await maybeSendOwnerAlert(down.adapter, 300)).toBe(false);
    const day = new Date().toISOString().slice(0, 10);
    expect(await redis.exists(OWNER_ALERT_KEYS.sent(day))).toBe(0);
    expect(await redis.exists(OWNER_ALERT_KEYS.sending)).toBe(0);
    const hang = await smtpServer(() => 'hang'); // a timed-out attempt leaves nothing behind either
    expect(await maybeSendOwnerAlert(hang.adapter, 300)).toBe(false);
    expect(await redis.exists(OWNER_ALERT_KEYS.sent(day))).toBe(0);
    const up = await smtpServer();
    expect(await maybeSendOwnerAlert(up.adapter, 300)).toBe(true);
    expect(up.srv.messages).toHaveLength(1);
    expect(await redis.exists(OWNER_ALERT_KEYS.sent(day))).toBe(1);
  });

  it('two instances checking at once send one owner alert; a reservation left by a crashed instance expires', async () => {
    await failedEvent();
    const { srv, adapter } = await smtpServer(() => ({ delayMs: 50 }));
    const results = await Promise.all([maybeSendOwnerAlert(adapter, 300), maybeSendOwnerAlert(adapter, 300)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(srv.messages).toHaveLength(1);

    await redis.flushdb();
    await redis.set(OWNER_ALERT_KEYS.sending, 'crashed-instance', 'PX', 300); // died mid-send
    expect(await maybeSendOwnerAlert(adapter, 300)).toBe(false);
    await new Promise((r) => setTimeout(r, 350));
    expect(await maybeSendOwnerAlert(adapter, 300)).toBe(true);
  });
});

describe('owner alert: failures and hangs never crash the API or outlive shutdown', () => {
  async function failedEvent() {
    const [e] = await events(1);
    await db.execute(sql`UPDATE outbox_events SET status = 'FAILED', attempts = 8, last_error = 'provider down' WHERE id = ${e.id}`);
  }
  const stages = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter((c) => c[1] === 'outbox.owner_alert_failed').map((c) => (c[0] as { stage: string }).stage);
  const day = () => new Date().toISOString().slice(0, 10);
  /** Real connections, with one method patched to inject a failure */
  const patched = (patch: (c: AlertConnections) => void) => (ms: number) => { const c = openAlertConnections(ms); patch(c); return c; };
  /** Real database, Redis pointed at a server that accepts and never answers */
  const silentRedis = (port: number) => (ms: number): AlertConnections => {
    const c = openAlertConnections(ms);
    c.redis.disconnect();
    const r = new Redis(`redis://127.0.0.1:${port}/15`, { lazyConnect: true, connectTimeout: ms, commandTimeout: ms, maxRetriesPerRequest: 0, enableOfflineQueue: false, retryStrategy: () => null });
    r.on('error', () => undefined);
    return { db: c.db, redis: r };
  };
  const silentDb = (port: number) => (ms: number): AlertConnections => {
    const c = openAlertConnections(ms);
    const d = new pgLib.Client({ host: '127.0.0.1', port, user: 'kova', database: 'kova', connectionTimeoutMillis: ms, query_timeout: ms, statement_timeout: ms });
    d.on('error', () => undefined);
    return { db: d, redis: c.redis };
  };

  it('never uses the shared database pool or Redis client', async () => {
    await failedEvent();
    const { srv, adapter } = await smtpServer();
    const shared = [vi.spyOn(pool, 'connect'), vi.spyOn(pool, 'query'), vi.spyOn(db, 'execute'),
      vi.spyOn(redis, 'exists'), vi.spyOn(redis, 'set'), vi.spyOn(redis, 'eval'), vi.spyOn(redis, 'connect')];
    expect(await maybeSendOwnerAlert(adapter, 300)).toBe(true);
    expect(srv.messages).toHaveLength(1);
    shared.forEach((s) => expect(s).not.toHaveBeenCalled());
  });

  it('a rejected step at every stage is logged and returns without throwing', async () => {
    const error = vi.spyOn(logger, 'error');
    const { srv, adapter } = await smtpServer();
    expect(await maybeSendOwnerAlert(adapter, 300, { connect: patched((c) => { vi.spyOn(c.db, 'query').mockRejectedValueOnce(new Error('connection terminated')); }) })).toBe(false);
    await failedEvent();
    expect(await maybeSendOwnerAlert(adapter, 300, { connect: patched((c) => { vi.spyOn(c.redis, 'exists').mockRejectedValueOnce(new Error('ECONNRESET')); }) })).toBe(false);
    expect(await maybeSendOwnerAlert(adapter, 300, { connect: patched((c) => { vi.spyOn(c.redis, 'set').mockRejectedValueOnce(new Error('READONLY')); }) })).toBe(false);
    expect(srv.messages).toHaveLength(0);
    expect(await redis.exists(OWNER_ALERT_KEYS.sent(day()))).toBe(0);
    expect(await maybeSendOwnerAlert(adapter, 300, { connect: patched((c) => {
      const realSet = c.redis.set.bind(c.redis);
      vi.spyOn(c.redis, 'set').mockImplementation(((...a: Parameters<typeof c.redis.set>) => (String(a[0]).includes(':sent:') ? Promise.reject(new Error('OOM')) : realSet(...a))) as typeof c.redis.set);
      vi.spyOn(c.redis, 'eval').mockRejectedValueOnce(new Error('ECONNRESET'));
    }) })).toBe(true); // delivered: a failed marker or cleanup does not turn it into a failure
    expect(stages(error)).toEqual(['count', 'check_sent', 'reserve', 'mark_sent', 'release']);
    expect(srv.messages).toHaveLength(1);
  });

  it('a Redis server that never answers: the step times out, the connection is destroyed, nothing is sent', async () => {
    const error = vi.spyOn(logger, 'error');
    await failedEvent();
    const silent = await startSilentTcp(); cleanups.push(silent.close);
    const { srv, adapter } = await smtpServer();
    let conns!: AlertConnections;
    const factory = silentRedis(silent.port);
    const t0 = Date.now();
    expect(await maybeSendOwnerAlert(adapter, 300, { opTimeoutMs: 200, connect: (ms) => (conns = factory(ms)) })).toBe(false);
    expect(Date.now() - t0).toBeLessThan(700);
    expect(stages(error)).toEqual(['check_sent']);
    expect((conns.redis as unknown as { stream: { destroyed: boolean } }).stream.destroyed).toBe(true); // our socket is gone
    await waitFor(() => silent.closes.length === 1, 1000); // and the server saw it close
    expect(srv.messages).toHaveLength(0);
  });

  it('a database that never answers the connection: bounded, connection destroyed', async () => {
    const error = vi.spyOn(logger, 'error');
    const silent = await startSilentTcp(); cleanups.push(silent.close);
    const { adapter } = await smtpServer();
    let conns!: AlertConnections;
    const factory = silentDb(silent.port);
    const t0 = Date.now();
    expect(await maybeSendOwnerAlert(adapter, 300, { opTimeoutMs: 200, connect: (ms) => (conns = factory(ms)) })).toBe(false);
    expect(Date.now() - t0).toBeLessThan(700);
    expect(stages(error)).toEqual(['count']);
    expect((conns.db as unknown as { connection: { stream: { destroyed: boolean } } }).connection.stream.destroyed).toBe(true);
    await waitFor(() => silent.closes.length === 1, 1000);
  });

  it('a real query blocked on a lock: bounded, and the query does not stay running in PostgreSQL', async () => {
    const error = vi.spyOn(logger, 'error');
    await failedEvent();
    const locker = await pool.connect();
    await locker.query('BEGIN');
    await locker.query('LOCK TABLE outbox_events IN ACCESS EXCLUSIVE MODE');
    cleanups.push(async () => { await locker.query('ROLLBACK').catch(() => undefined); locker.release(); });
    const { adapter } = await smtpServer();
    const t0 = Date.now();
    expect(await maybeSendOwnerAlert(adapter, 300, { opTimeoutMs: 300 })).toBe(false);
    expect(Date.now() - t0).toBeLessThan(900);
    expect(stages(error)).toEqual(['count']);
    await waitFor(async () => {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%status = ''FAILED''%'`);
      return rows[0].n === 0;
    }, 2000); // ended while the lock is still held (statement_timeout and the closed connection)
  });

  it('the scheduled check leaves no unhandled rejection when everything fails', async () => {
    const unhandled: unknown[] = [];
    const on = (r: unknown) => unhandled.push(r);
    process.on('unhandledRejection', on);
    try {
      const { adapter } = await smtpServer();
      const sched = createOwnerAlertScheduler(adapter, 300, 60_000, { connect: patched((c) => { vi.spyOn(c.db, 'connect').mockRejectedValue(new Error('database down')); }) });
      await sched.tick();
      await sched.tick();
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
      expect(await sched.stop(100)).toEqual({ timedOut: false, settled: true });
    } finally {
      process.off('unhandledRejection', on);
    }
  });

  it('stop() waits for a check that finishes in time', async () => {
    await failedEvent();
    const slow = await smtpServer(() => ({ delayMs: 50 }));
    const sched = createOwnerAlertScheduler(slow.adapter, 2_000, 60_000);
    let finished = false;
    void sched.tick()!.then(() => { finished = true; });
    await waitFor(() => slow.srv.open === 1);
    expect(await sched.stop(1_000)).toEqual({ timedOut: false, settled: true });
    expect(finished).toBe(true);
    expect(slow.srv.messages).toHaveLength(1);
    expect(sched.tick()).toBeNull(); // stopped: no new checks
  });

  it('stop() during a Redis step that hangs: aborts it, destroys its connections, and the check has ended when stop returns', async () => {
    await failedEvent();
    const silent = await startSilentTcp(); cleanups.push(silent.close);
    const { adapter } = await smtpServer();
    const sched = createOwnerAlertScheduler(adapter, 300, 60_000, { opTimeoutMs: 10_000, connect: silentRedis(silent.port) });
    void sched.tick();
    await waitFor(() => silent.closes.length === 0 && sched.active());
    await new Promise((r) => setTimeout(r, 100)); // the Redis step is now waiting on the silent server
    const t0 = Date.now();
    expect(await sched.stop(150, 1_000)).toEqual({ timedOut: true, settled: true });
    expect(Date.now() - t0).toBeLessThan(600);   // not the 10 s step limit
    expect(sched.active()).toBe(false);          // nothing of the check is still running
    await waitFor(() => silent.closes.length === 1, 1000);
  });

  it('stop() during a send that hangs: same, and the provider connection is closed', async () => {
    await failedEvent();
    const hang = await smtpServer(() => 'hang');
    const sched = createOwnerAlertScheduler(hang.adapter, 10_000, 60_000);
    void sched.tick();
    await waitFor(() => hang.srv.open === 1);
    const t0 = Date.now();
    expect(await sched.stop(150, 1_000)).toEqual({ timedOut: true, settled: true });
    expect(Date.now() - t0).toBeLessThan(600);
    expect(sched.active()).toBe(false);
    await waitFor(() => hang.srv.open === 0, 1000);
  });

  it('in the shutdown sequence, database and Redis close only after the alert check has ended', async () => {
    await failedEvent();
    const silent = await startSilentTcp(); cleanups.push(silent.close);
    const { adapter } = await smtpServer();
    const sched = createOwnerAlertScheduler(adapter, 300, 60_000, { opTimeoutMs: 10_000, connect: silentRedis(silent.port) });
    const order: string[] = [];
    void sched.tick()!.then(() => order.push('alert:ended'));
    await new Promise((r) => setTimeout(r, 150));
    const server = http.createServer((_q, s) => s.end('ok'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const exits: number[] = [];
    const shutdown = createShutdown({
      server, requests: trackRequests(server),
      stopBackground: () => sched.stop(200, 1_000),
      closeResources: async () => { order.push(sched.active() ? 'resources:closed-while-alert-active' : 'resources:closed'); },
      exit: (c) => exits.push(c),
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      drainMs: 100, afterCutMs: 100, closeMs: 300, forceMs: 3_000,
    });
    await shutdown('SIGTERM');
    expect(order).toEqual(['alert:ended', 'resources:closed']);
    expect(exits).toEqual([0]);
  });
});

describe('order.created is never sent after the order stopped awaiting payment', () => {
  const info = () => vi.spyOn(logger, 'info');

  it('an order that was cancelled or expired before its order.created email went out: nothing sent, recorded SKIPPED (never SENT)', async () => {
    const spy = info();
    const { srv, adapter } = await smtpServer();
    const [cancelled, expired] = await events(2);
    await db.update(s.orders).set({ status: 'CANCELLED' }).where(eq(s.orders.id, cancelled.aggregateId));
    await db.update(s.orders).set({ status: 'CANCELLED', cancelReason: 'payment_timeout' }).where(eq(s.orders.id, expired.aggregateId));
    expect(await worker(adapter).runOnce()).toMatchObject({ claimed: 2, notSent: 2, sent: 0, retried: 0 });
    expect(srv.messages).toHaveLength(0);
    for (const e of [cancelled, expired]) {
      const r = await row(e.id);
      expect(r).toMatchObject({ status: 'SKIPPED', leaseOwner: null, sentAt: null, skippedReason: 'order no longer awaiting payment' });
      expect(r.skippedAt).toBeInstanceOf(Date);
    }
    expect(logged(spy, 'outbox.not_sent')).toHaveLength(2);
  });

  it('an order whose hold has passed but which the sweep has not tidied yet counts as no longer awaiting payment', async () => {
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    await db.update(s.orders).set({ reservedUntil: new Date(Date.now() - 1000) }).where(eq(s.orders.id, e.aggregateId));
    expect(await worker(adapter).runOnce()).toMatchObject({ notSent: 1, sent: 0 });
    expect(srv.messages).toHaveLength(0);
  });

  it('the late retry case from the review: order.created fails, the order expires, the retry sends nothing; order.expired still goes out', async () => {
    const { srv, adapter } = await smtpServer((n) => (n === 1 ? 'reject' : 'accept'));
    const [created] = await events(1);
    expect(await worker(adapter).runOnce()).toMatchObject({ retried: 1 }); // first send refused by the provider
    await db.update(s.orders).set({ status: 'CANCELLED', cancelReason: 'payment_timeout' }).where(eq(s.orders.id, created.aggregateId));
    const [expiredEvent] = await db.insert(s.outboxEvents)
      .values({ type: 'order.expired', aggregateId: created.aggregateId, payload: { orderId: created.aggregateId } }).returning();
    await makeDue();
    expect(await worker(adapter).runOnce()).toMatchObject({ claimed: 2, sent: 1, notSent: 1 });
    expect(srv.messages).toHaveLength(1);
    expect(srv.messages[0].messageId).toBe(messageIdFor(expiredEvent.id));
    // SKIPPED, not SENT; the first attempt's provider error stays as history
    expect(await row(created.id)).toMatchObject({ status: 'SKIPPED', sentAt: null, skippedReason: 'order no longer awaiting payment', lastError: expect.stringContaining('mailbox unavailable') });
  });

  it('an order cancelled while its email is being built: the final check before the provider call skips it', async () => {
    const { srv, adapter } = await smtpServer();
    const [e] = await events(1);
    const w = worker(adapter, {
      // rendering saw the order still awaiting payment; it is cancelled before the provider call
      beforeSend: async () => { await db.update(s.orders).set({ status: 'CANCELLED' }).where(eq(s.orders.id, e.aggregateId)); },
    });
    expect(await w.runOnce()).toMatchObject({ claimed: 1, notSent: 1, sent: 0 });
    expect(srv.messages).toHaveLength(0);
    expect(await row(e.id)).toMatchObject({ status: 'SKIPPED', sentAt: null, skippedReason: 'order no longer awaiting payment' });
  });

  it('the final check reads the same order as rendering (aggregate_id), even if the payload names another order', async () => {
    const { srv, adapter } = await smtpServer();
    const [e, other] = await events(2);
    // the payload points at another order that is still awaiting payment; this event's own order gets cancelled
    // after rendering. Checking the payload's order would wrongly let the email go out.
    await db.update(s.outboxEvents).set({ payload: { orderId: other.aggregateId } }).where(eq(s.outboxEvents.id, e.id));
    await db.update(s.outboxEvents).set({ nextAttemptAt: new Date(Date.now() + 3_600_000) }).where(eq(s.outboxEvents.id, other.id));
    const w = worker(adapter, {
      beforeSend: async () => { await db.update(s.orders).set({ status: 'CANCELLED' }).where(eq(s.orders.id, e.aggregateId)); },
    });
    expect(await w.runOnce()).toMatchObject({ claimed: 1, notSent: 1, sent: 0 });
    expect(srv.messages).toHaveLength(0);
    expect(await row(e.id)).toMatchObject({ status: 'SKIPPED', skippedReason: 'order no longer awaiting payment' });
  });

  it('the database refuses an inconsistent SKIPPED row: no reason, no time, or a sent_at', async () => {
    const [e] = await events(1);
    const set = (v: Partial<typeof s.outboxEvents.$inferInsert>) => db.update(s.outboxEvents).set(v).where(eq(s.outboxEvents.id, e.id));
    await expect(set({ status: 'SKIPPED' })).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(set({ status: 'SKIPPED', skippedAt: new Date() })).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(set({ status: 'SKIPPED', skippedAt: new Date(), skippedReason: 'x', sentAt: new Date() })).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(set({ status: 'SENT', skippedReason: 'x' })).rejects.toMatchObject({ cause: { code: '23514' } });
    await set({ status: 'SKIPPED', skippedAt: new Date(), skippedReason: 'x' });
  });

  it('outbox:list shows SKIPPED events with their reason; outbox:retry never resets them; /health/ops is not affected', async () => {
    const { adapter } = await smtpServer();
    const [e] = await events(1);
    await db.update(s.orders).set({ status: 'CANCELLED' }).where(eq(s.orders.id, e.aggregateId));
    await worker(adapter).runOnce();
    const listed = await listEvents({ status: 'skipped' });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: e.id, status: 'SKIPPED', sentAt: null, skippedReason: 'order no longer awaiting payment' });
    expect(await listEvents({ status: 'sent' })).toHaveLength(0);
    const r = await retryEvents({ ids: [e.id] });
    expect(r.reset).toHaveLength(0);
    expect(r.skipped).toEqual([{ id: e.id, status: 'SKIPPED' }]);
    expect((await row(e.id)).status).toBe('SKIPPED');
    expect((await ops()).body).toMatchObject({ ok: true, outboxFailed: 0 });
  });

  it('order.created for an order still awaiting payment is sent as before', async () => {
    const { srv, adapter } = await smtpServer();
    await events(1);
    expect(await worker(adapter).runOnce()).toMatchObject({ sent: 1, notSent: 0 });
    expect(srv.messages).toHaveLength(1);
  });
});

describe('end to end: checkout and cancel emails', () => {
  it('emails the buyer when an order is placed and when it is cancelled; a refused checkout queues nothing', async () => {
    const { srv, adapter } = await smtpServer();
    await makeRates();
    const cat = await makeCategory();
    const { store } = await makeStore('KOVA Studio');
    const { variants } = await makeProduct(store.id, cat.id, 'monolith-pack', [{ price: 200_000, stock: 5 }]);
    const u = await makeUser({ email: 'buyer@test.ng' });
    const address = { firstName: 'Ada', lastName: 'Obi', phone: '+234 803 123 4567', addressLine1: '22 Akin Adesola Street', city: 'Victoria Island', state: 'Lagos', country: 'Nigeria' };
    await bag.addItem(u.id, variants[0].id, 1);
    const total = (await bag.getBag(u.id)).summary.total;

    await expect(placeOrder(u.id, randomUUID(), { address, saveAddress: false, expectedTotal: total + 1 })).rejects.toMatchObject({ code: 'TOTAL_CHANGED' });
    expect(await db.$count(s.outboxEvents)).toBe(0);

    const { order } = await placeOrder(u.id, randomUUID(), { address: { ...address }, saveAddress: false, expectedTotal: total });
    const w = worker(adapter);
    expect((await w.runOnce()).sent).toBe(1);
    expect(srv.messages[0]).toMatchObject({ to: 'buyer@test.ng', subject: `KOVA order ${order.orderNumber} received` });
    expect(srv.messages[0].raw).toContain(order.orderNumber);

    await cancelOrder(u.id, order.orderNumber);
    expect((await w.runOnce()).sent).toBe(1);
    expect(srv.messages[1]).toMatchObject({ to: 'buyer@test.ng', subject: `KOVA order ${order.orderNumber} cancelled` });
  });
});
