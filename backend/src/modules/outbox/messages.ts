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
 * Read one row for an email (an order, or a store and its owner): one short read-only transaction with statement_timeout on its own pool connection,
 * committed before the send. Every way out is bounded:
 * - abort (shutdown or the worker's time limit): the running query is cancelled in PostgreSQL; if it has not ended
 *   within cleanupMs (cancel failed, connection unresponsive), the connection is destroyed, which also ends the wait;
 * - any error: ROLLBACK gets cleanupMs; if it does not finish, the connection is destroyed.
 * A connection goes back to the pool only after a clean COMMIT or ROLLBACK; a destroyed one is removed from the pool.
 * If PostgreSQL itself is still waiting (for example on a lock), statement_timeout ends that server-side work.
 */
async function boundedRead<T extends pg.QueryResultRow>(text: string, values: unknown[], timeoutMs: number, signal?: AbortSignal, opts: RenderOptions = {}): Promise<T | undefined> {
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
    const { rows } = await client.query<T>(text, values);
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
function readOrder(orderId: string, timeoutMs: number, signal?: AbortSignal, opts: RenderOptions = {}) {
  return boundedRead<OrderForMail>(
    `SELECT order_number AS "orderNumber", ship_email AS email, ship_first_name AS "firstName", total_kobo AS total,
            (status = 'PENDING_PAYMENT' AND reserved_until > clock_timestamp()) AS "awaitingPayment"
     FROM orders WHERE id = $1`, [orderId], timeoutMs, signal, opts);
}

type SellerForMail = { storeName: string; email: string; firstName: string };

/** Seller lifecycle emails go to the store owner's account email, read when the email is built (9.2) */
function readSeller(sellerId: string, timeoutMs: number, signal?: AbortSignal, opts: RenderOptions = {}) {
  return boundedRead<SellerForMail>(
    `SELECT s.store_name AS "storeName", u.email, u.first_name AS "firstName"
     FROM sellers s JOIN users u ON u.id = s.user_id WHERE s.id = $1`, [sellerId], timeoutMs, signal, opts);
}

const SELLER_EVENT_TYPES = new Set([
  'seller.application_received', 'seller.approved', 'seller.rejected', 'seller.suspended', 'seller.reinstated', 'seller.reopened',
]);

/** Seller lifecycle emails (seller portal 9.2). The reason, where there is one, is the admin's text from the payload. */
async function renderSellerEvent(event: OutboxRow, timeoutMs: number, signal?: AbortSignal, opts?: RenderOptions): Promise<OutgoingMail> {
  const st = await readSeller(event.aggregateId, timeoutMs, signal, opts);
  if (!st) throw new Error(`store ${event.aggregateId} not found`);
  const p = (event.payload ?? {}) as { reason?: string; resubmission?: number; resubmissionsLeft?: number };
  const link = `${env.WEB_APP_URL}/seller`;
  const hi = `Hi ${st.firstName},\n\n`;
  const end = `\n\nKOVA`;
  switch (event.type) {
    case 'seller.application_received':
      return {
        to: st.email,
        subject: `KOVA: we received your application for ${st.storeName}`,
        text: `${hi}${p.resubmission ? 'We received your resubmitted application' : 'Thank you for applying to sell on KOVA. We received your application'} for ${st.storeName}.\nA member of our team will review it and email you the result.\n\nSee its status: ${link}${end}`,
      };
    case 'seller.approved':
      return {
        to: st.email,
        subject: `KOVA: ${st.storeName} is approved`,
        text: `${hi}Good news: ${st.storeName} is approved. You can now add products and send them for review.\n\nOpen your store: ${link}${end}`,
      };
    case 'seller.rejected': {
      const left = p.resubmissionsLeft ?? 0;
      const next = left > 0
        ? `You can update your application and resubmit it (${left} ${left === 1 ? 'resubmission' : 'resubmissions'} left).`
        : 'You have used all resubmissions. Contact KOVA support if you think this should be looked at again.';
      return {
        to: st.email,
        subject: `KOVA: your application for ${st.storeName} was not approved`,
        text: `${hi}We could not approve your application for ${st.storeName}.\n\nReason: ${p.reason ?? 'not given'}\n\n${next}\n\nSee your application: ${link}${end}`,
      };
    }
    case 'seller.suspended':
      return {
        to: st.email,
        subject: `KOVA: ${st.storeName} is suspended`,
        text: `${hi}${st.storeName} has been suspended. Its products are hidden from the catalogue and you cannot make changes. You can still ship orders that were already paid.\n\nReason: ${p.reason ?? 'not given'}\n\nContact KOVA support if you have questions.${end}`,
      };
    case 'seller.reinstated':
      return {
        to: st.email,
        subject: `KOVA: ${st.storeName} is active again`,
        text: `${hi}${st.storeName} is active again. Products that were live before the suspension are visible again.\n\nOpen your store: ${link}${end}`,
      };
    case 'seller.reopened':
      return {
        to: st.email,
        subject: `KOVA: you can resubmit your application for ${st.storeName}`,
        text: `${hi}We reopened your application for ${st.storeName}. You can update it and resubmit it up to 3 more times.\n\nNote from KOVA: ${p.reason ?? ''}\n\nSee your application: ${link}${end}`,
      };
    default:
      throw new Error(`unknown seller event type: ${event.type}`);
  }
}

const PRODUCT_EVENT_TYPES = new Set(['product.approved', 'product.rejected', 'product.taken_down']);

/** Product review emails (seller portal 9.2), to the store owner. aggregate_id is the product id. */
async function renderProductEvent(event: OutboxRow, timeoutMs: number, signal?: AbortSignal, opts?: RenderOptions): Promise<OutgoingMail> {
  const p = await boundedRead<SellerForMail & { productName: string }>(
    `SELECT p.name AS "productName", s.store_name AS "storeName", u.email, u.first_name AS "firstName"
     FROM products p JOIN sellers s ON s.id = p.seller_id JOIN users u ON u.id = s.user_id WHERE p.id = $1`,
    [event.aggregateId], timeoutMs, signal, opts);
  if (!p) throw new Error(`product ${event.aggregateId} not found`);
  const reason = (event.payload as { reason?: string } | null)?.reason ?? 'not given';
  const link = `${env.WEB_APP_URL}/seller`;
  const wrap = (body: string) => `Hi ${p.firstName},\n\n${body}\n\nOpen your store: ${link}\n\nKOVA`;
  switch (event.type) {
    case 'product.approved':
      return { to: p.email, subject: `KOVA: ${p.productName} is approved`,
        text: wrap(`Good news: ${p.productName} from ${p.storeName} is approved and can now be sold on KOVA.`) };
    case 'product.rejected':
      return { to: p.email, subject: `KOVA: ${p.productName} was not approved`,
        text: wrap(`We could not approve ${p.productName} from ${p.storeName}.\n\nReason: ${reason}\n\nYou can edit the product and send it for review again.`) };
    case 'product.taken_down':
      return { to: p.email, subject: `KOVA: ${p.productName} was taken off sale`,
        text: wrap(`We took ${p.productName} from ${p.storeName} off sale. Orders already placed are not affected.\n\nReason: ${reason}\n\nYou can edit the product and send it for review again.`) };
    default:
      throw new Error(`unknown product event type: ${event.type}`);
  }
}

export async function stillWanted(event: OutboxRow, timeoutMs = 30_000, signal?: AbortSignal, opts?: RenderOptions): Promise<SkipMail | null> {
  if (event.type !== 'order.created') return null;
  // The same order renderEvent read: aggregate_id is the canonical order id for order events (not the payload)
  const o = await readOrder(event.aggregateId, timeoutMs, signal, opts);
  if (!o) throw new Error(`order ${event.aggregateId} not found`);
  return o.awaitingPayment ? null : { skip: 'order no longer awaiting payment' };
}

export async function renderEvent(event: OutboxRow, timeoutMs = 30_000, signal?: AbortSignal, opts?: RenderOptions): Promise<OutgoingMail | SkipMail> {
  if (SELLER_EVENT_TYPES.has(event.type)) return renderSellerEvent(event, timeoutMs, signal, opts);
  if (PRODUCT_EVENT_TYPES.has(event.type)) return renderProductEvent(event, timeoutMs, signal, opts);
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
