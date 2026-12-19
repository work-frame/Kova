import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { logger } from '../../shared/logger.js';
import { SendAbortedError, type EmailAdapter } from './adapters.js';
import { isSkip, messageIdFor, renderEvent, stillWanted, type OutboxRow } from './messages.js';

/**
 * Outbox worker: claim, lease, send, record (design section 2a, gates G3 and G4).
 *
 * - Transaction A: events abandoned at the attempt limit become FAILED; then a batch is claimed (SKIP LOCKED) and the
 *   transaction commits. attempts goes up at claim time, so crashes count too.
 * - Send: every event of the batch in parallel, each with its own AbortController timeout. No transaction or row lock
 *   is held. The lease is checked twice: before rendering, and again after rendering, right before the provider call.
 *   Each time it must still have send timeout + margin left, otherwise the event is released unsent with its attempt
 *   given back. (Rendering can itself take up to the send timeout, so one check before rendering is not enough.)
 * - An email that no longer applies (e.g. order.created after the order expired) is recorded SKIPPED, with
 *   skipped_at and skipped_reason, and nothing is sent; sent_at stays NULL. It is checked when rendering and again
 *   immediately before the last lease check and the provider call.
 * - A send interrupted by shutdown is retried. On the final attempt the attempt is given back instead of ending the
 *   event FAILED: a routine restart must never fail an email for good.
 * - Record: one short UPDATE per event, guarded by lease_owner = me AND status = 'SENDING' (fencing). A guard that
 *   matches nothing means the lease was lost: logged as outbox.lease_lost, nothing else is done.
 * - One batch at a time per worker. Delivery is AT LEAST ONCE: a worker paused past its lease can send an email that
 *   another worker also sends. Fencing stops the stale worker writing a result; it cannot stop its send. Only a
 *   provider that honours the idempotency key (the event id) can drop the second copy; SMTP has no such mechanism.
 * - Every stage of an event (lease check, render, send) can be aborted, and rendering has a time limit, so stop() has
 *   a real upper bound (graceMs + hardLimitMs).
 */

/** Waits after failed attempt n (1-based): 1 min, 5 min, 30 min, 2 h, then 6 h for every later attempt */
export const BACKOFF_SECONDS = [60, 300, 1800, 7200, 21600];
export const backoffSeconds = (attempts: number) => BACKOFF_SECONDS[Math.min(Math.max(attempts, 1), BACKOFF_SECONDS.length) - 1];

export type OutboxSettings = {
  batchSize: number;
  sendTimeoutMs: number;
  leaseSeconds: number;
  maxAttempts: number;
  /** Lease safety rule: lease >= 2 x send timeout + recordMarginMs (design: 30 s) */
  recordMarginMs?: number;
  /** Pre-send rule: lease must have send timeout + preSendMarginMs left (design: 10 s) */
  preSendMarginMs?: number;
};

export type OutboxHooks = {
  /** Test hooks: pause points to simulate a frozen process (design section 15) */
  beforeLeaseCheck?: (e: OutboxRow) => Promise<void>;
  /** After rendering, before the second lease check */
  beforeSend?: (e: OutboxRow) => Promise<void>;
  /** After the second lease check, immediately before the provider call */
  beforeProviderCall?: (e: OutboxRow) => Promise<void>;
};

class StageAborted extends Error {
  constructor(readonly reason: string) { super(reason); this.name = 'StageAborted'; }
}

/**
 * Settle with p, or reject when the signal aborts or ms passes, whichever happens first. Cleanup (abort listener and
 * timer) runs the moment the wrapper settles, by any of the three routes, not when p eventually settles. p itself is
 * not cancelled here: callers that can cancel their operation listen to the same signal (see renderEvent).
 */
export function bounded<T>(p: Promise<T>, signal: AbortSignal, ms?: number, label = 'operation'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      p.catch(() => undefined); // its late rejection must not become unhandled
      reject(new StageAborted(String(signal.reason ?? 'aborted')));
      return;
    }
    let done = false;
    let timer: NodeJS.Timeout | null = null;
    const onAbort = () => finish(() => reject(new StageAborted(String(signal.reason ?? 'aborted'))));
    function finish(settle: () => void) {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', onAbort);
      if (timer) clearTimeout(timer);
      settle();
    }
    signal.addEventListener('abort', onAbort, { once: true });
    if (ms) timer = setTimeout(() => finish(() => reject(new Error(`${label} timeout`))), ms);
    p.then((v) => finish(() => resolve(v)), (e) => finish(() => reject(e)));
  });
}

export type BatchResult = { skipped?: boolean; abandonedFailed: number; claimed: number; sent: number; retried: number; failed: number; released: number; leaseLost: number; notSent: number };

export function assertLeaseRule(st: OutboxSettings) {
  const margin = st.recordMarginMs ?? 30_000;
  if (st.leaseSeconds * 1000 < 2 * st.sendTimeoutMs + margin) {
    throw new Error(
      `Outbox lease too short: OUTBOX_LEASE_SECONDS=${st.leaseSeconds} must be at least 2 x send timeout + ${margin / 1000} s ` +
      `(${(2 * st.sendTimeoutMs + margin) / 1000} s for a ${st.sendTimeoutMs / 1000} s timeout).`,
    );
  }
}

export function createOutboxWorker(adapter: EmailAdapter, settings: OutboxSettings, opts: { owner?: string; hooks?: OutboxHooks } = {}) {
  assertLeaseRule(settings);
  const me = opts.owner ?? `w-${randomUUID()}`;
  const preSendMargin = settings.preSendMarginMs ?? 10_000;
  const hooks = opts.hooks ?? {};
  const controllers = new Map<string, AbortController>();
  let current: Promise<BatchResult> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let stopping = false;

  /** Transaction A: fail events abandoned on their final attempt, then claim a batch. Commits before any send. */
  async function claim(): Promise<{ abandoned: OutboxRow[]; claimed: OutboxRow[] }> {
    return db.transaction(async (tx) => {
      const abandoned = (await tx.execute(sql`
        UPDATE outbox_events
        SET status = 'FAILED', lease_owner = NULL, lease_until = NULL,
            last_error = 'Abandoned: worker lease expired on the final attempt'
        WHERE status = 'SENDING' AND lease_until < now() AND attempts >= ${settings.maxAttempts}
        RETURNING id, type, aggregate_id AS "aggregateId", attempts`)).rows as OutboxRow[];
      for (const e of abandoned) {
        logger.error({ eventId: e.id, type: e.type, aggregateId: e.aggregateId, attempts: e.attempts }, 'outbox.failed');
        await tx.insert(s.auditEvents).values({ type: 'outbox_failed', meta: { eventId: e.id, type: e.type, aggregateId: e.aggregateId, reason: 'abandoned' } });
      }
      const claimed = (await tx.execute(sql`
        UPDATE outbox_events
        SET status = 'SENDING', lease_owner = ${me}, lease_until = now() + make_interval(secs => ${settings.leaseSeconds}),
            attempts = attempts + 1
        WHERE id IN (
          SELECT id FROM outbox_events
          WHERE (status = 'PENDING' AND next_attempt_at <= now())
             OR (status = 'SENDING' AND lease_until < now() AND attempts < ${settings.maxAttempts})
          ORDER BY next_attempt_at
          LIMIT ${settings.batchSize}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id, type, aggregate_id AS "aggregateId", payload, status, attempts,
                  next_attempt_at AS "nextAttemptAt", lease_owner AS "leaseOwner", lease_until AS "leaseUntil"`)).rows as OutboxRow[];
      return { abandoned, claimed };
    });
  }

  const leaseLost = (e: OutboxRow, step: string) => {
    logger.warn({ eventId: e.id, type: e.type, owner: me, step }, 'outbox.lease_lost');
    return 'leaseLost' as const;
  };

  async function recordSent(e: OutboxRow) {
    const r = await db.execute(sql`
      UPDATE outbox_events SET status = 'SENT', sent_at = now(), lease_owner = NULL, lease_until = NULL, last_error = NULL
      WHERE id = ${e.id} AND lease_owner = ${me} AND status = 'SENDING'`);
    return r.rowCount ? ('sent' as const) : leaseLost(e, 'record_sent');
  }

  async function recordFailure(e: OutboxRow, error: string, opts: { interruptedByShutdown?: boolean } = {}) {
    const lastError = error.slice(0, 500);
    if (opts.interruptedByShutdown && e.attempts >= settings.maxAttempts) {
      // The final attempt was cut short by our own shutdown, not by the provider: give the attempt back and leave the
      // event due, so it is retried after the restart instead of ending FAILED
      const r = await db.execute(sql`
        UPDATE outbox_events
        SET status = 'PENDING', attempts = attempts - 1, last_error = ${lastError}, lease_owner = NULL, lease_until = NULL,
            next_attempt_at = now()
        WHERE id = ${e.id} AND lease_owner = ${me} AND status = 'SENDING'`);
      return r.rowCount ? ('retried' as const) : leaseLost(e, 'record_retry');
    }
    if (e.attempts >= settings.maxAttempts) {
      return db.transaction(async (tx) => {
        const r = await tx.execute(sql`
          UPDATE outbox_events SET status = 'FAILED', last_error = ${lastError}, lease_owner = NULL, lease_until = NULL
          WHERE id = ${e.id} AND lease_owner = ${me} AND status = 'SENDING'`);
        if (!r.rowCount) return leaseLost(e, 'record_failed');
        logger.error({ eventId: e.id, type: e.type, aggregateId: e.aggregateId, attempts: e.attempts, lastError }, 'outbox.failed');
        await tx.insert(s.auditEvents).values({ type: 'outbox_failed', meta: { eventId: e.id, type: e.type, aggregateId: e.aggregateId, attempts: e.attempts, lastError } });
        return 'failed' as const;
      });
    }
    const r = await db.execute(sql`
      UPDATE outbox_events
      SET status = 'PENDING', last_error = ${lastError}, lease_owner = NULL, lease_until = NULL,
          next_attempt_at = now() + make_interval(secs => ${backoffSeconds(e.attempts)})
      WHERE id = ${e.id} AND lease_owner = ${me} AND status = 'SENDING'`);
    return r.rowCount ? ('retried' as const) : leaseLost(e, 'record_retry');
  }

  /** The email no longer applies (see renderEvent and stillWanted): record it SKIPPED, never SENT, without sending */
  async function recordSkipped(e: OutboxRow, reason: string) {
    const r = await db.execute(sql`
      UPDATE outbox_events SET status = 'SKIPPED', skipped_at = now(), skipped_reason = ${reason.slice(0, 500)},
             lease_owner = NULL, lease_until = NULL
      WHERE id = ${e.id} AND lease_owner = ${me} AND status = 'SENDING'`);
    if (!r.rowCount) return leaseLost(e, 'record_skipped');
    logger.info({ eventId: e.id, type: e.type, aggregateId: e.aggregateId, reason }, 'outbox.not_sent');
    return 'notSent' as const;
  }

  /** Too little lease left to send safely: give the event back unsent, with its attempt returned */
  async function release(e: OutboxRow) {
    const r = await db.execute(sql`
      UPDATE outbox_events SET status = 'PENDING', attempts = attempts - 1, lease_owner = NULL, lease_until = NULL
      WHERE id = ${e.id} AND lease_owner = ${me} AND status = 'SENDING'`);
    return r.rowCount ? ('released' as const) : leaseLost(e, 'release');
  }

  async function processEvent(e: OutboxRow): Promise<'sent' | 'retried' | 'failed' | 'released' | 'leaseLost' | 'notSent'> {
    // One controller for the whole event: shutdown can abort the lease check, the render or the send
    const ctl = new AbortController();
    controllers.set(e.id, ctl);
    try {
      return await processStages(e, ctl);
    } finally {
      controllers.delete(e.id);
    }
  }

  /**
   * The lease must still be ours with at least send timeout + margin left. Returns null when it is, otherwise the
   * outcome to report (lease lost, or released unsent with the attempt given back).
   */
  async function leaseCheck(e: OutboxRow, ctl: AbortController, step: 'lease_check' | 'pre_send_check') {
    const { rows } = await bounded(db.execute(sql`
      SELECT extract(epoch FROM lease_until - clock_timestamp()) * 1000 AS "leftMs"
      FROM outbox_events WHERE id = ${e.id} AND lease_owner = ${me} AND status = 'SENDING'`), ctl.signal);
    if (!rows.length) return leaseLost(e, step);
    if (Number(rows[0].leftMs) < settings.sendTimeoutMs + preSendMargin) {
      logger.warn({ eventId: e.id, leftMs: Math.round(Number(rows[0].leftMs)), step }, 'outbox.released_unsent');
      return release(e);
    }
    return null;
  }

  async function processStages(e: OutboxRow, ctl: AbortController) {
    // Before the send: an abort (shutdown) releases the event unsent with its attempt returned
    let mail;
    try {
      if (hooks.beforeLeaseCheck) await bounded(hooks.beforeLeaseCheck(e), ctl.signal);
      const first = await leaseCheck(e, ctl, 'lease_check');
      if (first) return first;
      try {
        // Bounded three ways: the worker stops waiting, the query is cancelled, and statement_timeout backs both up
        // renderSignal fires on shutdown or at the time limit; renderEvent then cancels its query in PostgreSQL
        const renderSignal = AbortSignal.any([ctl.signal, AbortSignal.timeout(settings.sendTimeoutMs)]);
        mail = await bounded(renderEvent(e, settings.sendTimeoutMs, renderSignal), ctl.signal, settings.sendTimeoutMs, 'render');
      } catch (err) {
        if (err instanceof StageAborted) throw err;
        return recordFailure(e, `render: ${(err as Error).message}`);
      }
      if (isSkip(mail)) return recordSkipped(e, mail.skip);
      if (hooks.beforeSend) await bounded(hooks.beforeSend(e), ctl.signal);
      // The order may have changed while the email was built: ask again whether it still applies
      let late;
      try {
        const recheckSignal = AbortSignal.any([ctl.signal, AbortSignal.timeout(settings.sendTimeoutMs)]);
        late = await bounded(stillWanted(e, settings.sendTimeoutMs, recheckSignal), ctl.signal, settings.sendTimeoutMs, 'recheck');
      } catch (err) {
        if (err instanceof StageAborted) throw err;
        return recordFailure(e, `recheck: ${(err as Error).message}`);
      }
      if (late) return recordSkipped(e, late.skip);
      // Rendering and the recheck may have used lease time: check again, as the last step before the provider call
      const second = await leaseCheck(e, ctl, 'pre_send_check');
      if (second) return second;
      if (hooks.beforeProviderCall) await bounded(hooks.beforeProviderCall(e), ctl.signal);
    } catch (err) {
      if (err instanceof StageAborted) {
        logger.warn({ eventId: e.id, reason: err.reason }, 'outbox.released_unsent');
        return release(e);
      }
      throw err;
    }

    // The send: outcome unknown on abort, so it counts as a failed attempt and is retried with the same key. A send cut
    // short by our own shutdown never ends the event FAILED (see recordFailure).
    const timeout = setTimeout(() => ctl.abort('timeout'), settings.sendTimeoutMs);
    try {
      await adapter.send(mail, { signal: ctl.signal, idempotencyKey: e.id, messageId: messageIdFor(e.id) });
    } catch (err) {
      const msg = err instanceof SendAbortedError || ctl.signal.aborted ? String(ctl.signal.reason ?? 'timeout') : (err as Error).message || String(err);
      return recordFailure(e, msg, { interruptedByShutdown: ctl.signal.aborted && ctl.signal.reason === 'shutdown' });
    } finally {
      clearTimeout(timeout);
    }
    return recordSent(e);
  }

  async function batch(): Promise<BatchResult> {
    const { abandoned, claimed } = await claim();
    const res: BatchResult = { abandonedFailed: abandoned.length, claimed: claimed.length, sent: 0, retried: 0, failed: 0, released: 0, leaseLost: 0, notSent: 0 };
    const outcomes = await Promise.allSettled(claimed.map(processEvent));
    outcomes.forEach((o, i) => {
      if (o.status === 'fulfilled') res[o.value] += 1;
      else logger.error({ err: o.reason, eventId: claimed[i].id }, 'outbox.record_error'); // lease expires; event is reclaimed
    });
    return res;
  }

  /** Run one batch. Never starts a second batch while one is in flight. */
  async function runOnce(): Promise<BatchResult> {
    if (current) return { skipped: true, abandonedFailed: 0, claimed: 0, sent: 0, retried: 0, failed: 0, released: 0, leaseLost: 0, notSent: 0 };
    current = batch();
    try {
      return await current;
    } finally {
      current = null;
    }
  }

  function start(pollMs: number) {
    stopping = false;
    const tick = async () => {
      timer = null;
      if (stopping) return;
      let full = false;
      try {
        const r = await runOnce();
        full = r.claimed === settings.batchSize;
      } catch (err) {
        logger.error({ err }, 'outbox.batch_error');
      }
      if (!stopping) timer = setTimeout(tick, full ? 0 : pollMs);
    };
    timer = setTimeout(tick, 0);
  }

  /**
   * Graceful stop with a hard upper bound of graceMs + hardLimitMs:
   * 1. no new claims; wait up to graceMs for the batch in flight;
   * 2. abort every event still running: unsent events are released (attempt returned), sends in progress are
   *    recorded as failed attempts ('shutdown') and retried later with the same idempotency key; on the final
   *    attempt the attempt is given back instead, so a restart never ends an event FAILED;
   * 3. wait at most hardLimitMs for those writes. If the database itself is stuck, give up: the events stay SENDING
   *    until their lease expires and another worker reclaims them (the crash-recovery path). Logged as
   *    outbox.stop_timeout with their ids.
   */
  async function stop(graceMs = 5_000, hardLimitMs = 2_000): Promise<{ timedOut: boolean }> {
    stopping = true;
    if (timer) { clearTimeout(timer); timer = null; }
    const inFlight = current;
    if (!inFlight) return { timedOut: false };
    const settled = (ms: number) => Promise.race([
      inFlight.then(() => true, () => true),
      new Promise<boolean>((r) => { const t = setTimeout(() => r(false), ms); t.unref(); }),
    ]);
    if (await settled(graceMs)) return { timedOut: false };
    for (const ctl of controllers.values()) ctl.abort('shutdown');
    if (await settled(hardLimitMs)) return { timedOut: false };
    logger.error({ owner: me, eventIds: [...controllers.keys()] }, 'outbox.stop_timeout');
    return { timedOut: true };
  }

  return { owner: me, runOnce, start, stop, claim, inFlight: () => current !== null };
}

export type OutboxWorker = ReturnType<typeof createOutboxWorker>;
