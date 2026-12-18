/**
 * Shutdown waits for background work before closing the database (fix for the Claude Code review of step 4):
 * the expiry sweep stops between orders and is waited for (bounded), and tracked background writes are waited for
 * (bounded) before database and Redis close.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { startExpiryJob, stopExpiryJob } from '../src/modules/orders/expiry.service.js';
import { backgroundWork, trackBackground } from '../src/shared/background.js';
import { closeAfterBackgroundWrites } from '../src/shared/shutdown.js';
import { makeOrder, makeStore } from './fixtures.js';
import { closeConnections, makeUser, resetDatabase } from './helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c(); // first open any gate a test left closed
  await stopExpiryJob(2_000);
});

/** n unpaid orders whose 30-minute hold has already passed */
async function expiredOrders(n: number) {
  const u = await makeUser();
  const { store } = await makeStore('Sweep Store');
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const { order } = await makeOrder(u.id, [{ sellerId: store.id, items: [{ unitPriceKobo: 1_000_000 }] }]);
    ids.push(order.id);
  }
  await db.update(s.orders).set({ reservedUntil: new Date(Date.now() - 60_000) }).where(inArray(s.orders.id, ids));
  return ids;
}
const statuses = async (ids: string[]) =>
  (await db.select({ status: s.orders.status }).from(s.orders).where(inArray(s.orders.id, ids))).map((r) => r.status).sort();

function gate() {
  let open!: () => void;
  let reached!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  const atGate = new Promise<void>((r) => { reached = r; });
  return { open, atGate, wait: async () => { reached(); await opened; } };
}

describe('the expiry sweep at shutdown', () => {
  it('stopExpiryJob waits for the order in progress, and the sweep stops before the next one', async () => {
    const ids = await expiredOrders(3);
    const g = gate();
    let calls = 0;
    startExpiryJob(10, { beforeEachOrder: async () => { calls += 1; if (calls === 1) await g.wait(); } });
    await g.atGate;                            // a sweep is running, about to expire its first order
    let stopped: boolean | undefined;
    const stopping = stopExpiryJob(2_000).then((v) => { stopped = v; });
    await new Promise((r) => setTimeout(r, 100));
    expect(stopped).toBeUndefined();           // still waiting for the sweep
    g.open();
    await stopping;
    expect(stopped).toBe(true);
    expect(calls).toBe(1);                     // it stopped before the second order
    expect(await statuses(ids)).toEqual(['CANCELLED', 'PENDING_PAYMENT', 'PENDING_PAYMENT']); // one finished, none cut off
  });

  it('stopExpiryJob is bounded: a sweep that does not finish in time is reported, not waited for forever', async () => {
    await expiredOrders(1);
    const g = gate();
    cleanups.push(g.open); // let it finish after the test
    startExpiryJob(10, { beforeEachOrder: () => g.wait() });
    await g.atGate;
    const t0 = Date.now();
    expect(await stopExpiryJob(200)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(600);
  });

  it('sweeps never overlap inside one process, and nothing new starts once stopping', async () => {
    await expiredOrders(2);
    let running = 0;
    let maxRunning = 0;
    let started = 0;
    startExpiryJob(5, {
      beforeEachOrder: async () => {
        started += 1; running += 1; maxRunning = Math.max(maxRunning, running);
        await new Promise((r) => setTimeout(r, 40));
        running -= 1;
      },
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(await stopExpiryJob(2_000)).toBe(true);
    expect(maxRunning).toBe(1);
    const after = started;
    await new Promise((r) => setTimeout(r, 60));
    expect(started).toBe(after);
  });
});

describe('background writes at shutdown', () => {
  it('database and Redis close only after a tracked background write has finished', async () => {
    const events: string[] = [];
    let finish!: () => void;
    const slow = new Promise<void>((r) => { finish = r; });
    const write = trackBackground(async () => {
      await slow;
      await db.insert(s.auditEvents).values({ type: 'login_failed', meta: { case: 'shutdown-drain' } });
      events.push('write');
    });
    const closing = closeAfterBackgroundWrites({
      drain: (ms) => backgroundWork.drain(ms), drainMs: 2_000, warn: (m) => events.push(`warn:${m}`),
      close: async () => { events.push('close'); },
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(events).toEqual([]);                // close waits
    finish();
    await closing;
    await write;
    expect(events).toEqual(['write', 'close']);
    expect(await db.$count(s.auditEvents, eq(s.auditEvents.type, 'login_failed'))).toBe(1); // the row was not lost
  });

  it('is bounded: a write that does not finish in time is reported and the close goes ahead', async () => {
    const events: string[] = [];
    let finish!: () => void;
    const never = new Promise<void>((r) => { finish = r; });
    const write = trackBackground(() => never);
    cleanups.push(async () => { finish(); await write; }); // settle it so the next reset is not held up
    const t0 = Date.now();
    await closeAfterBackgroundWrites({
      drain: (ms) => backgroundWork.drain(ms), drainMs: 150, warn: (m) => events.push(`warn:${m}`),
      close: async () => { events.push('close'); },
    });
    expect(Date.now() - t0).toBeLessThan(600);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatch(/^warn:closing database and Redis with background writes still running: 1 background/);
    expect(events[1]).toBe('close');
  });

  it('with nothing running, closes at once', async () => {
    const t0 = Date.now();
    let closed = false;
    await closeAfterBackgroundWrites({ drain: (ms) => backgroundWork.drain(ms), drainMs: 1_000, warn: () => {}, close: async () => { closed = true; } });
    expect(closed).toBe(true);
    expect(Date.now() - t0).toBeLessThan(200);
  });
});
