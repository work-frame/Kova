import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { AppError } from '../../shared/errors.js';
import * as bag from '../bag/bag.service.js';
import { expireIfDue, releaseOrder } from './expiry.service.js';
import { orderViews } from './orders.view.js';

const notFound = () => new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.');

/** Unpaid orders past their hold are expired before being shown, so none appears "awaiting payment" wrongly. */
async function expireDue(userId: string) {
  const { rows } = await db.execute(sql`
    SELECT id FROM orders WHERE user_id = ${userId} AND status = 'PENDING_PAYMENT' AND reserved_until < clock_timestamp()`);
  for (const r of rows) await expireIfDue(r.id as string);
}

export async function listOrders(userId: string, page: number, pageSize: number) {
  await expireDue(userId);
  const total = await db.$count(s.orders, eq(s.orders.userId, userId));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const rows = await db.select({ id: s.orders.id }).from(s.orders).where(eq(s.orders.userId, userId))
    .orderBy(desc(s.orders.createdAt), desc(s.orders.id)).limit(pageSize).offset((safePage - 1) * pageSize);
  return { items: await orderViews(db, rows.map((r) => r.id)), total, page: safePage, pageSize, totalPages };
}

async function ownOrderId(userId: string, orderNumber: string) {
  const [row] = await db.select({ id: s.orders.id }).from(s.orders)
    .where(and(eq(s.orders.userId, userId), eq(s.orders.orderNumber, orderNumber)));
  if (!row) throw notFound();
  return row.id;
}

export async function getOrder(userId: string, orderNumber: string) {
  const id = await ownOrderId(userId, orderNumber);
  await expireIfDue(id);
  return (await orderViews(db, [id]))[0];
}

/** Cancel an unpaid order (idempotent). Paid orders are refunded in the payments phase, not here. */
export async function cancelOrder(userId: string, orderNumber: string) {
  const id = await ownOrderId(userId, orderNumber);
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute(sql`
      SELECT status, reserved_until < clock_timestamp() AS expired, clock_timestamp() AS now
      FROM orders WHERE id = ${id} FOR UPDATE`);
    const o = rows[0] as { status: string; expired: boolean; now: string };
    if (o.status === 'CANCELLED') return;
    if (o.status !== 'PENDING_PAYMENT') throw new AppError(409, 'ORDER_ALREADY_PAID', 'This order has been paid. Contact support to cancel it.');
    await releaseOrder(tx, id, o.expired ? 'payment_timeout' : 'customer', userId, new Date(o.now));
  });
  return (await orderViews(db, [id]))[0];
}

/** Put an order's items back in the bag at today's prices, within stock and the 10-unit limit. */
export async function reorder(userId: string, orderNumber: string) {
  const id = await ownOrderId(userId, orderNumber);
  const items = await db.select().from(s.orderItems).where(eq(s.orderItems.orderId, id));
  const notAdded: { name: string; reason: string; message: string }[] = [];
  for (const it of items) {
    if (!it.variantId) { notAdded.push({ name: it.productName, reason: 'ITEM_NOT_AVAILABLE', message: 'No longer sold.' }); continue; }
    try {
      await bag.addItem(userId, it.variantId, it.quantity);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      notAdded.push({ name: it.productName, reason: e.code, message: e.message });
    }
  }
  return { bag: await bag.getBag(userId), notAdded };
}
