import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { env } from '../../config/env.js';
import { logger } from '../../shared/logger.js';
import { Redis } from 'ioredis';
import pg from 'pg';
import { bounded } from './worker.js';
import type { EmailAdapter } from './adapters.js';

/**
 * Operational status for the external monitor (design section 17). Each figure is one statement in its own short
 * transaction, so now() is the time of the request.
 */
export async function opsStatus(cfg = { staleMinutes: env.OPS_OUTBOX_STALE_MINUTES, graceMinutes: env.OPS_EXPIRY_GRACE_MINUTES }) {
  const failed = await db.execute(sql`SELECT count(*)::int AS n FROM outbox_events WHERE status = 'FAILED'`);
  const overdue = await db.execute(sql`
    SELECT coalesce(max(extract(epoch FROM now() -
             CASE WHEN status = 'PENDING' THEN next_attempt_at ELSE lease_until END)) / 60, 0)::float AS m
    FROM outbox_events
    WHERE (status = 'PENDING' AND next_attempt_at <= now())
       OR (status = 'SENDING' AND lease_until < now())`);
  const holds = await db.execute(sql`
    SELECT count(*)::int AS n FROM orders
    WHERE status = 'PENDING_PAYMENT' AND reserved_until < now() - make_interval(mins => ${cfg.graceMinutes})`);
  const outboxFailed = Number(failed.rows[0].n);
  const outboxMaxOverdueMinutes = Math.round(Number(overdue.rows[0].m) * 10) / 10;
  const expiredHoldsWaiting = Number(holds.rows[0].n);
  const problems = [
    ...(outboxFailed > 0 ? ['outbox_failed'] : []),
    ...(outboxMaxOverdueMinutes > cfg.staleMinutes ? ['outbox_stale'] : []),
    ...(expiredHoldsWaiting > 0 ? ['expiry_cleanup_stalled'] : []),
  ];
  return { ok: problems.length === 0, problems, outboxFailed, outboxMaxOverdueMinutes, expiredHoldsWaiting };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** outbox:list. Newest first; joins the order number so a person can find the customer's order. */
export async function listEvents(opts: { status?: string; limit?: number } = {}) {
  const status = opts.status?.toUpperCase();
  if (status && !['PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED'].includes(status)) throw new Error(`Unknown status "${opts.status}". Use PENDING, SENDING, SENT, FAILED or SKIPPED.`);
  const lim = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const { rows } = await db.execute(sql`
    SELECT e.id, e.type, o.order_number AS "orderNumber", e.status, e.attempts, e.last_error AS "lastError",
           e.created_at AS "createdAt", e.next_attempt_at AS "nextAttemptAt", e.sent_at AS "sentAt",
           e.skipped_at AS "skippedAt", e.skipped_reason AS "skippedReason"
    FROM outbox_events e LEFT JOIN orders o ON o.id = e.aggregate_id
    WHERE ${status ? sql`e.status = ${status}` : sql`true`}
    ORDER BY e.created_at DESC LIMIT ${lim}`);
  return rows;
}

/**
 * outbox:retry. Only FAILED events are reset (to PENDING, attempts 0, due now, lease cleared). Anything else is left
 * alone and reported: resetting a SENDING event would break the lease of the worker sending it, and a SENT event
 * would email the customer again. Each reset is audited.
 */
export async function retryEvents(target: { ids: string[] } | { allFailed: true }, actor = 'cli') {
  const ids = 'ids' in target ? target.ids : [];
  for (const id of ids) if (!UUID.test(id)) throw new Error(`Not an event id: ${id}`);
  return db.transaction(async (tx) => {
    const reset = (await tx.execute(sql`
      UPDATE outbox_events
      SET status = 'PENDING', attempts = 0, next_attempt_at = now(), lease_owner = NULL, lease_until = NULL
      WHERE status = 'FAILED' AND ${'ids' in target ? sql`id IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})` : sql`true`}
      RETURNING id, type, last_error AS "lastError"`)).rows as { id: string; type: string; lastError: string | null }[];
    for (const r of reset) {
      await tx.insert(s.auditEvents).values({ type: 'outbox_retry', meta: { eventId: r.id, type: r.type, previousError: r.lastError, actor } });
    }
    const resetIds = new Set(reset.map((r) => r.id));
    const others = ids.filter((i) => !resetIds.has(i));
    const skipped = others.length
      ? ((await tx.execute(sql`SELECT id, status FROM outbox_events WHERE id IN (${sql.join(others.map((i) => sql`${i}::uuid`), sql`, `)})`)).rows as { id: string; status: string }[])
      : [];
    const found = new Set(skipped.map((r) => r.id));
    return { reset, skipped, notFound: others.filter((i) => !found.has(i)) };
  });
}

/**
 * Secondary alert only (the external monitor is primary): one email a day across all instances while any events are
 * FAILED. Sent directly, not through the outbox; it may fail for the same reason the events failed.
 *
 * Two Redis keys:
 *   sent:<day>   set only AFTER the provider accepted the email; while it exists, no more alerts that day
 *   sending      short reservation (send timeout + 30 s) so two instances never send at once; removed after every
 *                attempt, and expires by itself if the process dies mid-send
 * A failed delivery therefore leaves nothing behind, and the next check (every 10 minutes) tries again.
 */
export const OWNER_ALERT_KEYS = {
  sent: (day: string) => `kova:outbox:owner-alert:sent:${day}`,
  sending: 'kova:outbox:owner-alert:sending',
};

const alertFailed = (stage: string, err: unknown) => logger.error({ err, stage }, 'outbox.owner_alert_failed');

/** The connections one owner-alert check uses. Its own, never the app's shared pool or Redis client. */
export type AlertConnections = { db: pg.Client; redis: Redis };

/**
 * Opens the check's own short-lived connections. Every operation on them is limited: connect and query/command time
 * limits on the client side, statement_timeout on the database side. Errors are handled so a dead connection never
 * crashes the process.
 */
export function openAlertConnections(opMs: number): AlertConnections {
  const db = new pg.Client({
    connectionString: env.DATABASE_URL, connectionTimeoutMillis: opMs, query_timeout: opMs, statement_timeout: opMs,
  });
  db.on('error', () => undefined);
  const r = new Redis(env.REDIS_URL, {
    lazyConnect: true, connectTimeout: opMs, commandTimeout: opMs, maxRetriesPerRequest: 0,
    enableOfflineQueue: false, retryStrategy: () => null,
  });
  r.on('error', () => undefined);
  return { db, redis: r };
}

/**
 * Ends both connections at once: any operation still pending on them fails immediately. The sockets are destroyed, not
 * just ended: a polite close waits for the other side to answer, which a frozen server never does.
 */
function destroyConnections(c: AlertConnections) {
  const redisSocket = (c.redis as unknown as { stream?: { destroy(): void } }).stream;
  try { c.redis.disconnect(); } catch { /* already closed */ }
  try { redisSocket?.destroy(); } catch { /* already closed */ }
  const dbSocket = (c.db as unknown as { connection?: { stream?: { destroy(): void } } }).connection?.stream;
  try { dbSocket?.destroy(); } catch { /* already closed */ }
  c.db.end().catch(() => undefined);
}

export type AlertOptions = {
  /** Limit for each database or Redis step, including connecting (default 5 s) */
  opTimeoutMs?: number;
  /** Aborted by the scheduler at shutdown: the check's connections are destroyed and it ends at once */
  signal?: AbortSignal;
  /** Opens the check's connections (tests wrap it to inject failures) */
  connect?: (opMs: number) => AlertConnections;
};

/**
 * Never rejects, and never outlives its limits: every step is caught and logged with its stage name, and every
 * database or Redis step is bounded. A step that times out, or a shutdown abort, destroys the check's own connections,
 * so the operation itself ends (not just the wait for it). The check never touches the shared pool or Redis client,
 * so shutdown can close those without racing it.
 */
export async function maybeSendOwnerAlert(adapter: EmailAdapter, sendTimeoutMs: number, opts: AlertOptions = {}): Promise<boolean> {
  if (!env.OWNER_ALERT_EMAIL) return false;
  const opMs = opts.opTimeoutMs ?? 5_000;
  const signal = opts.signal ?? new AbortController().signal;
  if (signal.aborted) return false;
  const c = (opts.connect ?? openAlertConnections)(opMs);
  let healthy = true;
  /** Run one bounded step; on timeout or abort the connections are destroyed so the step really stops */
  const step = async <T>(stage: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await bounded(run(), signal, opMs, stage);
    } catch (err) {
      healthy = false;
      destroyConnections(c);
      throw err;
    }
  };
  try {
    let n: number;
    try {
      n = await step('count', async () => {
        await c.db.connect();
        const { rows } = await c.db.query(`SELECT count(*)::int AS n FROM outbox_events WHERE status = 'FAILED'`);
        return Number(rows[0].n);
      });
    } catch (err) { alertFailed('count', err); return false; }
    if (n === 0) return false;
    const day = new Date().toISOString().slice(0, 10);
    try {
      const already = await step('check_sent', async () => { await c.redis.connect(); return c.redis.exists(OWNER_ALERT_KEYS.sent(day)); });
      if (already) return false;
    } catch (err) { alertFailed('check_sent', err); return false; }
    const token = randomUUID();
    try {
      if ((await step('reserve', () => c.redis.set(OWNER_ALERT_KEYS.sending, token, 'PX', sendTimeoutMs + 30_000, 'NX'))) !== 'OK') return false;
    } catch (err) { alertFailed('reserve', err); return false; }

    let sent = false;
    try {
      await adapter.send(
        { to: env.OWNER_ALERT_EMAIL, subject: `KOVA: ${n} email event(s) failed`, text: `${n} outbox event(s) are FAILED.\nInspect: npm run outbox:list -- --status FAILED\nRetry:   npm run outbox:retry -- <eventId>` },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(sendTimeoutMs)]), idempotencyKey: `owner-alert-${day}`, messageId: `<owner-alert.${day}@kova.ng>` },
      );
      sent = true;
    } catch (err) {
      alertFailed('send', err); // nothing marked: the next check retries
    }
    if (sent) {
      // If this fails the alert was still delivered; the next check may send one more (logged, harmless)
      try { await step('mark_sent', () => c.redis.set(OWNER_ALERT_KEYS.sent(day), '1', 'EX', 2 * 86400)); } catch (err) { alertFailed('mark_sent', err); }
    }
    try {
      // release our reservation only; if this fails it expires after send timeout + 30 s
      await step('release', () => c.redis.eval(`if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`, 1, OWNER_ALERT_KEYS.sending, token));
    } catch (err) { alertFailed('release', err); }
    return sent;
  } finally {
    // Close politely within the step limit after a clean check; otherwise (or if that stalls) destroy at once
    if (!healthy || signal.aborted) destroyConnections(c);
    else {
      const closed = await Promise.race([
        Promise.allSettled([c.db.end(), c.redis.quit()]).then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), opMs).unref()),
      ]);
      if (!closed) destroyConnections(c);
    }
  }
}

/**
 * Runs the owner-alert check every intervalMs. One check at a time; anything thrown is caught and logged.
 * stop(limitMs): no new checks; wait for a check in progress up to limitMs; past that, abort it (its own connections are
 * destroyed, so it cannot keep using anything) and wait up to settleMs for it to finish. The check never uses the
 * shared pool or Redis client, so closing those afterwards cannot race it.
 */
export function createOwnerAlertScheduler(adapter: EmailAdapter, sendTimeoutMs: number, intervalMs = 10 * 60_000, opts: Omit<AlertOptions, 'signal'> = {}) {
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;
  let ctl: AbortController | null = null;
  let stopped = false;
  function tick(): Promise<void> | null {
    if (stopped || inFlight) return inFlight;
    const current = new AbortController();
    ctl = current;
    inFlight = Promise.resolve()
      .then(() => maybeSendOwnerAlert(adapter, sendTimeoutMs, { ...opts, signal: current.signal }))
      .then(() => undefined, (err) => alertFailed('scheduler', err))
      .finally(() => { inFlight = null; ctl = null; });
    return inFlight;
  }
  const within = (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms).unref())]);
  return {
    tick,
    /** True while a check is running */
    active: () => inFlight !== null,
    start() { stopped = false; timer = setInterval(() => void tick(), intervalMs); timer.unref(); },
    async stop(limitMs: number, settleMs = 1_000): Promise<{ timedOut: boolean; settled: boolean }> {
      stopped = true;
      if (timer) { clearInterval(timer); timer = null; }
      const running = inFlight;
      if (!running) return { timedOut: false, settled: true };
      if (await within(running, limitMs)) return { timedOut: false, settled: true };
      ctl?.abort('shutdown');
      const settled = await within(running, settleMs);
      if (settled) logger.warn('owner alert still running at shutdown; aborted it and closed its connections');
      else logger.error('owner alert did not finish after abort; its connections are closed, continuing');
      return { timedOut: true, settled };
    },
  };
}
