/**
 * The test reset (resetDatabase) must never let a background database write from the previous test land after it.
 * Routes start audit writes without waiting (`void audit(...)`); they share this process's pool, so the reset waits
 * until the pool is quiet before truncating.
 */
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, pool } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { audit } from '../src/shared/audit.js';
import { backgroundWork, trackBackground } from '../src/shared/background.js';
import { touchSession } from '../src/modules/auth/sessions.service.js';
import { app, browser, closeConnections, login, makeUser, resetDatabase } from './helpers.js';
import { redis } from '../src/shared/redis.js';

afterAll(closeConnections);
beforeEach(() => resetDatabase());
afterEach(() => { vi.restoreAllMocks(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Make the next audit() pause after it has been called but before it asks for a database connection: exactly the
 * case a pool check cannot see. Returns a function that lets it continue, and a flag set when it reaches the database.
 */
function pauseNextAuditBeforeConnecting() {
  const realInsert = db.insert.bind(db);
  let resume!: () => void;
  const gate = new Promise<void>((r) => { resume = r; });
  const state = { reachedDb: false, resume: () => resume() };
  vi.spyOn(db, 'insert').mockImplementationOnce(((table: Parameters<typeof db.insert>[0]) => ({
    values: (v: never) => gate.then(() => { state.reachedDb = true; return realInsert(table).values(v); }),
  })) as unknown as typeof db.insert);
  return state;
}
const auditRows = async () => Number((await db.execute(sql`SELECT count(*)::int AS n FROM audit_events`)).rows[0].n);

describe('resetDatabase and background writes', () => {
  it('a write still in flight when the reset starts finishes before the reset, never after it', async () => {
    const inFlight = await pool.connect();          // stands in for a background write holding a connection
    let resetDone = false;
    const reset = resetDatabase().then(() => { resetDone = true; });
    await sleep(200);
    expect(resetDone).toBe(false);                   // the reset is waiting for it
    await inFlight.query(`INSERT INTO audit_events (type, meta) VALUES ('login_failed', '{}')`);
    inFlight.release();
    await reset;
    expect(await auditRows()).toBe(0);               // the write landed before the reset, so it was wiped
  });

  it('real failed logins: their background audit writes never survive an immediate reset', async () => {
    const u = await makeUser();
    for (let i = 0; i < 4; i++) {
      const res = await request(app).post('/api/v1/auth/login').set(browser).set('X-Forwarded-For', `198.51.100.${i + 10}`)
        .send({ email: u.email, password: 'Wrong-password-9' });
      expect(res.status).toBe(401);
    }
    await resetDatabase();                           // straight after the last response, as between two tests
    await sleep(300);                                 // give any late write time to land
    expect(await auditRows()).toBe(0);
    expect(await db.$count(s.users)).toBe(0);
  });

  it('an audit called before the reset but paused before asking for a connection finishes before the wipe', async () => {
    const paused = pauseNextAuditBeforeConnecting();
    const write = audit('login_failed', { meta: { case: 'paused-before-connecting' } }); // called: registered at once
    expect(backgroundWork.running).toBe(1);
    expect(pool.totalCount - pool.idleCount).toBe(0);  // invisible to a pool check: no connection asked for yet
    let resetDone = false;
    const reset = resetDatabase().then(() => { resetDone = true; });
    await sleep(200);
    expect(resetDone).toBe(false);                     // the reset waits for the tracked write
    paused.resume();
    await write;
    expect(paused.reachedDb).toBe(true);
    await reset;
    expect(await auditRows()).toBe(0);                 // it landed before the wipe, so it was wiped
  });

  it('an audit called during the reset is held at the gate, never touches the database early, and does not survive', async () => {
    const first = pauseNextAuditBeforeConnecting();
    void audit('login_failed', { meta: { case: 'keeps-the-reset-waiting' } });
    const reset = resetDatabase();
    await sleep(100);                                  // the reset is now waiting, gate closed
    const insertSpy = vi.spyOn(db, 'insert');
    const late = audit('login_failed', { meta: { case: 'called-during-reset' } });
    await sleep(100);
    expect(insertSpy).not.toHaveBeenCalled();          // held at the gate: no database call yet
    expect(backgroundWork.running).toBe(1);            // only the first, paused write is running
    first.resume();
    await reset;
    await late;                                         // the held write ran after the gate opened...
    expect(insertSpy).toHaveBeenCalled();
    expect(await auditRows()).toBe(0);                 // ...and the second wipe removed it
  });

  it('touchSession is tracked and gated the same way', async () => {
    const u = await makeUser();
    const { token } = await login(u.email);
    expect(token).toBeTruthy();
    const [sess] = await db.select().from(s.sessions).where(sql`user_id = ${u.id}`);
    const gate = backgroundWork.hold();
    const updateSpy = vi.spyOn(db, 'update');
    const touch = touchSession(sess.id, new Date(Date.now() - 24 * 3600_000));
    await sleep(50);
    expect(updateSpy).not.toHaveBeenCalled();          // held at the gate
    const released = gate.release();
    expect(released.held).toBe(1);                    // one call waited
    await released.settled;
    await touch;
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('a request already queued for a pool connection is waited for', async () => {
    const max = (pool as unknown as { options: { max: number } }).options.max;
    const held = await Promise.all(Array.from({ length: max }, () => pool.connect()));
    const queued = pool.query(`INSERT INTO audit_events (type, meta) VALUES ('login_failed', '{}')`);
    await sleep(50);
    expect(pool.waitingCount).toBe(1);
    let resetDone = false;
    const reset = resetDatabase().then(() => { resetDone = true; });
    await sleep(200);
    expect(resetDone).toBe(false);
    held.forEach((c) => c.release());                  // the queued insert gets a connection and runs first
    await queued;
    await reset;
    expect(await auditRows()).toBe(0);
  });

  it('a tracked write that never finishes fails the reset with a clear message', async () => {
    const stuck = pauseNextAuditBeforeConnecting();
    const write = audit('login_failed', {});
    try {
      await expect(resetDatabase({ quietLimitMs: 200 })).rejects.toThrow(/1 background database write\(s\) still running after 200 ms/);
    } finally {
      stuck.resume();
      await write;
    }
  });

  /** Make every audit insert wait delayMs (or until resumed, if delayMs is null) before reaching the database */
  function slowAuditInserts(delayMs: number | null) {
    const realInsert = db.insert.bind(db);
    const state = { started: 0, finished: 0, resumeAll: () => undefined as void };
    const waiters: (() => void)[] = [];
    state.resumeAll = () => { waiters.splice(0).forEach((w) => w()); };
    vi.spyOn(db, 'insert').mockImplementation(((table: Parameters<typeof db.insert>[0]) => ({
      values: (v: never) => {
        state.started += 1;
        const wait = delayMs === null ? new Promise<void>((r) => waiters.push(r)) : sleep(delayMs);
        return wait.then(() => realInsert(table).values(v)).then((res) => { state.finished += 1; return res; });
      },
    })) as unknown as typeof db.insert);
    return state;
  }
  /** Start a new audit write every time the reset wipes the tables, so a write is held at the gate in every round */
  function auditOnEveryWipe() {
    const realQuery = pool.query.bind(pool);
    const writes: Promise<void>[] = [];
    vi.spyOn(pool, 'query').mockImplementation(((text: unknown, ...rest: unknown[]) => {
      if (typeof text === 'string' && text.startsWith('TRUNCATE')) writes.push(audit('login_failed', { meta: { case: 'during-wipe' } }));
      return (realQuery as (...a: unknown[]) => unknown)(text, ...rest);
    }) as typeof pool.query);
    return writes;
  }

  it('maximum-round failure: every write released from the gate has settled before the reset reports failure', async () => {
    const inserts = slowAuditInserts(150);
    const writes = auditOnEveryWipe();
    const err = await resetDatabase().then(() => null, (e: Error) => e);
    // checked at the moment the helper gave up, before anything else can run
    const runningAtExit = backgroundWork.running;
    const finishedAtExit = inserts.finished;
    expect(err?.message).toMatch(/kept starting during the reset \(1 held in round 3\); all of them have settled/);
    expect(writes).toHaveLength(3);                    // one held write per round
    expect(finishedAtExit).toBe(3);                    // all three finished before the error was thrown
    expect(runningAtExit).toBe(0);                     // nothing tracked left running
  });

  it('a failure inside a round still waits for the writes it released before throwing', async () => {
    const inserts = slowAuditInserts(150);
    const leaked = await pool.connect();              // makes the quiet-pool wait time out
    let heldWrite: Promise<void> | undefined;
    setTimeout(() => { heldWrite = audit('login_failed', { meta: { case: 'held-then-failure' } }); }, 50);
    try {
      const err = await resetDatabase({ quietLimitMs: 300 }).then(() => null, (e: Error) => e);
      const runningAtExit = backgroundWork.running;
      const finishedAtExit = inserts.finished;
      expect(err?.message).toMatch(/1 database connection\(s\) still in use/);
      expect(heldWrite).toBeDefined();
      expect(finishedAtExit).toBe(1);                  // the held write ran and finished before the throw
      expect(runningAtExit).toBe(0);
    } finally {
      leaked.release();
    }
  });

  it('if released writes cannot settle within the limit, the error says how much work is still running', async () => {
    const inserts = slowAuditInserts(null);            // held writes never reach the database until resumed
    auditOnEveryWipe();
    const t0 = Date.now();
    const err = await resetDatabase({ quietLimitMs: 300 }).then(() => null, (e: Error) => e);
    expect(Date.now() - t0).toBeLessThan(1500);       // bounded, not stuck
    expect(err?.message).toMatch(/could not finish cleanup: 1 background database write\(s\) still running after 300 ms/);
    inserts.resumeAll();                               // let it finish so nothing leaks into the next test
    await backgroundWork.drain(2000);
    expect(backgroundWork.running).toBe(0);
  });

  /** Call fn the first time Redis is flushed during the reset: after the tables have been wiped */
  function onFirstRedisFlush(fn: () => void) {
    const realFlush = redis.flushdb.bind(redis);
    let fired = false;
    vi.spyOn(redis, 'flushdb').mockImplementation((async (...a: unknown[]) => {
      if (!fired) { fired = true; fn(); }
      return (realFlush as (...x: unknown[]) => Promise<'OK'>)(...a);
    }) as typeof redis.flushdb);
  }

  it('a write called after the table wipe but before the reset returns (no write held before it) waits and is wiped', async () => {
    let late: Promise<void> | undefined;
    let lateSettled = false;
    onFirstRedisFlush(() => {
      expect(backgroundWork.gated).toBe(true);        // the gate is still closed after the wipe
      late = audit('login_failed', { meta: { case: 'after-wipe-before-return' } });
      void late.then(() => { lateSettled = true; });
    });
    const insertSpy = vi.spyOn(db, 'insert');
    await resetDatabase();
    expect(late).toBeDefined();
    expect(insertSpy).toHaveBeenCalledTimes(1);       // it ran, but only after the gate rotated...
    expect(lateSettled).toBe(true);                    // ...and settled before the reset returned
    await sleep(200);
    expect(await auditRows()).toBe(0);                 // the next round wiped it
  });

  it('a write called by released work, after the first gate opened, waits at the next gate and is wiped', async () => {
    let nested: Promise<void> | undefined;
    let nestedStartedBeforeRotation = false;
    const realQuery = pool.query.bind(pool);
    let truncates = 0;
    vi.spyOn(pool, 'query').mockImplementation(((text: unknown, ...rest: unknown[]) => {
      if (typeof text === 'string' && text.startsWith('TRUNCATE')) {
        truncates += 1;
        if (truncates === 1) {
          // held at gate 1; once released it writes, then calls another write while the reset is still running
          void trackBackground(async () => {
            await db.insert(s.auditEvents).values({ type: 'login_failed', meta: { case: 'released' } });
            expect(backgroundWork.gated).toBe(true);    // gate 1 is open, but gate 2 is already closed
            nested = audit('login_failed', { meta: { case: 'called-after-first-gate-opened' } });
            nestedStartedBeforeRotation = backgroundWork.running > 1;
          });
        }
      }
      return (realQuery as (...a: unknown[]) => unknown)(text, ...rest);
    }) as typeof pool.query);
    await resetDatabase();
    expect(nested).toBeDefined();
    expect(nestedStartedBeforeRotation).toBe(false);    // it did not start: it waited at gate 2
    expect(truncates).toBe(3);                           // wiped after the released write and after the nested one
    await sleep(200);
    expect(await auditRows()).toBe(0);
    expect(backgroundWork.gated).toBe(false);
  });

  it('no tracked write lands after the final wipe, wherever during the reset it is called', async () => {
    const inserts = slowAuditInserts(30);
    const writes: Promise<void>[] = [];
    const call = (where: string) => writes.push(audit('login_failed', { meta: { case: where } }));
    const realQuery = pool.query.bind(pool);
    let truncates = 0;
    let lastTruncateDone = 0;
    vi.spyOn(pool, 'query').mockImplementation(((text: unknown, ...rest: unknown[]) => {
      const res = (realQuery as (...a: unknown[]) => Promise<unknown>)(text, ...rest);
      if (typeof text === 'string' && text.startsWith('TRUNCATE')) {
        truncates += 1;
        if (truncates === 1) call('during-wipe');
        return res.then((r) => { lastTruncateDone = inserts.finished; return r; });
      }
      return res;
    }) as typeof pool.query);
    onFirstRedisFlush(() => call('after-wipe'));
    call('before-reset');
    const reset = resetDatabase();
    setTimeout(() => call('while-draining'), 5);
    await reset;
    expect(writes).toHaveLength(4);
    expect(inserts.finished).toBe(4);                  // every write finished before the reset returned
    expect(lastTruncateDone).toBe(4);                  // and before the final wipe completed
    expect(backgroundWork.running).toBe(0);
    await sleep(200);
    expect(await auditRows()).toBe(0);
  });

  it('removes the gate when it returns: a write called straight afterwards runs at once', async () => {
    await resetDatabase();
    expect(backgroundWork.gated).toBe(false);
    const insertSpy = vi.spyOn(db, 'insert');
    const w = audit('login_failed', { meta: { case: 'after-reset' } });
    expect(insertSpy).toHaveBeenCalledTimes(1);        // not held
    await w;
    expect(await auditRows()).toBe(1);
  });

  it('removes the gate on failure too', async () => {
    const leaked = await pool.connect();
    try {
      await expect(resetDatabase({ quietLimitMs: 200 })).rejects.toThrow(/still in use/);
      expect(backgroundWork.gated).toBe(false);
    } finally {
      leaked.release();
    }
  });

  it('a connection held past the limit fails the reset with a clear message instead of hanging', async () => {
    const leaked = await pool.connect();
    try {
      await expect(resetDatabase({ quietLimitMs: 200 })).rejects.toThrow(/1 database connection\(s\) still in use/);
    } finally {
      leaked.release();
    }
  });
});
