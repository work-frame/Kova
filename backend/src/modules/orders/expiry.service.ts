import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import * as s from '../../db/schema.js';
import type { Exec } from '../bag/bag.service.js';
import { logger } from '../../shared/logger.js';

export type CancelReason = 'customer' | 'payment_timeout' | 'admin';

/**
 * Cancel an unpaid order and give back what it held, in the caller's transaction. The caller must already hold
 * the order row lock (global lock order: orders first). Releases stock holds and the coupon use, writes the
 * timeline and an outbox event. Status-only changes: the money check (section 7a) is not involved.
 */
export async function releaseOrder(tx: Exec, orderId: string, reason: CancelReason, actorUserId: string | null, at: Date) {
  await tx.update(s.orders).set({ status: 'CANCELLED', cancelReason: reason, cancelledAt: at, updatedAt: at }).where(eq(s.orders.id, orderId));
  await tx.update(s.sellerOrders).set({ status: 'CANCELLED', updatedAt: at }).where(eq(s.sellerOrders.orderId, orderId));
  await tx.update(s.stockReservations)
    .set({ status: 'RELEASED', releasedAt: at, releaseReason: reason })
    .where(and(eq(s.stockReservations.orderId, orderId), eq(s.stockReservations.status, 'ACTIVE')));
  await tx.update(s.couponRedemptions).set({ status: 'RELEASED', updatedAt: at })
    .where(and(eq(s.couponRedemptions.orderId, orderId), eq(s.couponRedemptions.status, 'RESERVED')));
  await tx.insert(s.orderEvents).values({
    orderId, status: 'CANCELLED', actorUserId,
    note: reason === 'payment_timeout' ? 'Cancelled: payment not received within 30 minutes.' : reason === 'customer' ? 'Cancelled by you.' : 'Cancelled by KOVA.',
  });
  await tx.insert(s.outboxEvents).values({
    type: reason === 'payment_timeout' ? 'order.expired' : 'order.cancelled', aggregateId: orderId, payload: { orderId, reason },
  });
}

/**
 * Expire one unpaid order whose hold has passed, if nobody else is working on it (SKIP LOCKED).
 * Returns true if this call expired it. Used by the sweep and when a customer reads an expired order.
 */
export async function expireIfDue(orderId: string) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.execute(sql`
      SELECT id, clock_timestamp() AS now FROM orders
      WHERE id = ${orderId} AND status = 'PENDING_PAYMENT' AND reserved_until < clock_timestamp()
      FOR UPDATE SKIP LOCKED`);
    if (!rows.length) return false;
    await releaseOrder(tx, orderId, 'payment_timeout', null, new Date(rows[0].now as string));
    return true;
  });
}

export type SweepOptions = {
  /** Checked before each order: true stops the sweep there (shutdown) */
  shouldStop?: () => boolean;
  /** Test hook: runs before each order's transaction */
  beforeEachOrder?: () => Promise<void>;
};

/**
 * Tidy expired holds (design section 10). Correctness never depends on this: expired holds stop counting at
 * their expiry time. Each order is claimed with SKIP LOCKED in its own short transaction, so several API
 * instances can run this at once without expiring an order twice or waiting on each other.
 */
export async function sweepExpiredOrders(limit = 100, opts: SweepOptions = {}) {
  let expired = 0;
  for (let i = 0; i < limit; i++) {
    if (opts.shouldStop?.()) break; // shutdown: stop between orders, never inside one
    if (opts.beforeEachOrder) await opts.beforeEachOrder();
    const done = await db.transaction(async (tx) => {
      const { rows } = await tx.execute(sql`
        SELECT id, clock_timestamp() AS now FROM orders
        WHERE status = 'PENDING_PAYMENT' AND reserved_until < now()
        ORDER BY reserved_until
        LIMIT 1
        FOR UPDATE SKIP LOCKED`);
      if (!rows.length) return false;
      await releaseOrder(tx, rows[0].id as string, 'payment_timeout', null, new Date(rows[0].now as string));
      return true;
    });
    if (!done) break;
    expired++;
  }
  if (expired) logger.info({ expired }, 'expired unpaid orders released');
  return expired;
}

let timer: NodeJS.Timeout | undefined;
let running: Promise<void> | null = null;
let stopping = false;

/**
 * Background loop, started by server.ts. A sweep never overlaps the previous one in this process (several API
 * instances may still sweep at once; SKIP LOCKED keeps that safe).
 */
export function startExpiryJob(intervalMs = 60_000, opts: Pick<SweepOptions, 'beforeEachOrder'> = {}) {
  stopping = false;
  timer = setInterval(() => {
    if (running || stopping) return;
    running = sweepExpiredOrders(100, { shouldStop: () => stopping, beforeEachOrder: opts.beforeEachOrder })
      .then(() => undefined, (err) => { logger.error({ err }, 'expiry sweep failed'); })
      .finally(() => { running = null; });
  }, intervalMs);
  timer.unref();
}

/**
 * Stop the loop. A sweep already running finishes the order it is on (one short transaction) and stops before the
 * next. Waits at most waitMs for that; resolves true if no sweep is left running, false if the limit passed.
 */
export async function stopExpiryJob(waitMs = 5_000): Promise<boolean> {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = undefined;
  const sweep = running;
  if (!sweep) return true;
  return Promise.race([
    sweep.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), waitMs).unref()),
  ]);
}
