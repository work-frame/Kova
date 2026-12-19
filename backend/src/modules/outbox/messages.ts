import pg from 'pg';
import { pool } from '../../db/client.js';
import type * as s from '../../db/schema.js';
import { env } from '../../config/env.js';
import { toNaira } from '../../shared/money.js';
import type { OutgoingMail } from './adapters.js';

export type OutboxRow = typeof s.outboxEvents.$inferSelect;

const domain = (env.MAIL_FROM.match(/@([^>\s]+)/)?.[1] ?? 'kova.ng').toLowerCase();
/**
 * Same on every retry of one event. This is NOT a deduplication guarantee: mail servers and clients may still show
 * two copies. Duplicate suppression depends only on the provider honouring the idempotency key (the event id).
 */
export const messageIdFor = (eventId: string) => `<outbox.${eventId}@${domain}>`;

const naira = (kobo: number) => `₦${toNaira(kobo).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

type OrderForMail = { orderNumber: string; email: string; firstName: string; total: number; awaitingPayment: boolean };

/** An event whose email must not go out any more (e.g. order.created for an order that has expired or been cancelled) */
export type SkipMail = { skip: string };
export const isSkip = (m: OutgoingMail | SkipMail): m is SkipMail => 'skip' in m;

export type RenderOptions = {
  /** How long cancelling and rolling back may take before the connection is destroyed instead (default 1 s) */
  cleanupMs?: number;
  /** Where to send the cancel request. Tests point it at a dead address to simulate a failed cancel. */
  cancelConnectionString?: string;
};

/** Ask PostgreSQL to stop the client's running query (protocol CancelRequest on a separate short-lived socket) */
function sendCancel(client: pg.PoolClient, connectionString: string) {
  const active = (client as unknown as { activeQuery?: unknown }).activeQuery;
  if (!active) return;
  // pg 8 implements Client#cancel but its type declarations omit it
  const canceller = new pg.Client({ connectionString }) as unknown as {
    connection: { on(ev: 'error', fn: (e: Error) => void): void; end(): void };
    cancel(target: pg.PoolClient, query: unknown): void;
  };
  canceller.connection.on('error', () => undefined); // a failed cancel must never crash the process
  canceller.cancel(client, active);
  setTimeout(() => { try { canceller.connection.end(); } catch { /* already closed */ } }, 2_000).unref();
}

/**
 * Read the order for an email: one short read-only transaction with statement_timeout on its own pool connection,
 * committed before the send. Every way out is bounded:
 * - abort (shutdown or the worker's time limit): the running query is cancelled in PostgreSQL; if it has not ended
 *   within cleanupMs (cancel failed, connection unresponsive), the connection is destroyed, which also ends the wait;
 * - any error: ROLLBACK gets cleanupMs; if it does not finish, the connection is destroyed.
 * A connection goes back to the pool only after a clean COMMIT or ROLLBACK; a destroyed one is removed from the pool.
 * If PostgreSQL itself is still waiting (for example on a lock), statement_timeout ends that server-side work.
 */
async function readOrder(orderId: string, timeoutMs: number, signal?: AbortSignal, opts: RenderOptions = {}): Promise<OrderForMail | undefined> {
  const cleanupMs = opts.cleanupMs ?? 1_000;
  if (signal?.aborted) throw new Error('render aborted');
  const client = await pool.connect();
  let aborted = false;
  let released = false;
  let killTimer: NodeJS.Timeout | null = null;
  const release = (err?: Error) => { if (!released) { released = true; client.release(err); } };
  const destroy = (why: string) => release(new Error(why)); // pool ends the connection instead of reusing it
  const onAbort = () => {
    aborted = true;
    sendCancel(client, opts.cancelConnectionString ?? env.DATABASE_URL);
    killTimer = setTimeout(() => destroy('render cancel did not complete'), cleanupMs);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) throw new Error('render aborted'); // aborted while waiting for a connection
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`);
    const { rows } = await client.query<OrderForMail>(
      `SELECT order_number AS "orderNumber", ship_email AS email, ship_first_name AS "firstName", total_kobo AS total,
              (status = 'PENDING_PAYMENT' AND reserved_until > clock_timestamp()) AS "awaitingPayment"
       FROM orders WHERE id = $1`, [orderId]);
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    if (!released) {
      const rolledBack = await Promise.race([
        client.query('ROLLBACK').then(() => true, () => false),
        new Promise<boolean>((r) => setTimeout(() => r(false), cleanupMs).unref()),
      ]);
      if (!rolledBack) destroy('rollback did not complete');
    }
    throw aborted ? new Error('render aborted') : err;
  } finally {
    if (killTimer) clearTimeout(killTimer);
    signal?.removeEventListener('abort', onAbort);
    release();
  }
}

/**
 * Build the email for an event. Unknown types throw, so they are retried and end FAILED (visible on /health/ops),
 * never silently dropped.
 *
 * The order is read as it is NOW, and events for one order are not delivered in order (retries back off). So
 * order.created is only sent while the order is still awaiting payment (PENDING_PAYMENT and its hold not yet expired,
 * the same rule the order pages use). Otherwise it returns a skip: a late "we hold your items" email after the order
 * expired or was cancelled would be wrong. The worker records the event SKIPPED without sending anything. The worker
 * asks again just before the provider call (stillWanted), because the order can change while the email is built.
 */
/**
 * Final eligibility check, run by the worker immediately before its last lease check and the provider call. Returns a
 * skip if the email no longer applies; null if it should go out. Only order.created depends on the order's state.
 */
export async function stillWanted(event: OutboxRow, timeoutMs = 30_000, signal?: AbortSignal, opts?: RenderOptions): Promise<SkipMail | null> {
  if (event.type !== 'order.created') return null;
  const orderId = String((event.payload as { orderId?: unknown }).orderId ?? '');
  if (!orderId) throw new Error(`event ${event.id} has no orderId`);
  const o = await readOrder(orderId, timeoutMs, signal, opts);
  if (!o) throw new Error(`order ${orderId} not found`);
  return o.awaitingPayment ? null : { skip: 'order no longer awaiting payment' };
}

export async function renderEvent(event: OutboxRow, timeoutMs = 30_000, signal?: AbortSignal, opts?: RenderOptions): Promise<OutgoingMail | SkipMail> {
  const o = await readOrder(event.aggregateId, timeoutMs, signal, opts);
  if (!o) throw new Error(`order ${event.aggregateId} not found`);
  const link = `${env.WEB_APP_URL}/account/orders/${o.orderNumber}`;
  switch (event.type) {
    case 'order.created':
      if (!o.awaitingPayment) return { skip: 'order no longer awaiting payment' };
      return {
        to: o.email,
        subject: `KOVA order ${o.orderNumber} received`,
        text: `Hi ${o.firstName},\n\nWe've received your order ${o.orderNumber} for ${naira(o.total)}.\nIt's awaiting payment. We hold your items for 30 minutes.\n\nView your order: ${link}\n\nKOVA`,
      };
    case 'order.cancelled':
      return {
        to: o.email,
        subject: `KOVA order ${o.orderNumber} cancelled`,
        text: `Hi ${o.firstName},\n\nYour order ${o.orderNumber} has been cancelled. No payment was taken.\n\nView your order: ${link}\n\nKOVA`,
      };
    case 'order.expired':
      return {
        to: o.email,
        subject: `KOVA order ${o.orderNumber} expired`,
        text: `Hi ${o.firstName},\n\nWe didn't receive payment for order ${o.orderNumber} within 30 minutes, so it has been cancelled and the items released. No payment was taken.\n\nView your order: ${link}\n\nKOVA`,
      };
    default:
      throw new Error(`unknown outbox event type: ${event.type}`);
  }
}
