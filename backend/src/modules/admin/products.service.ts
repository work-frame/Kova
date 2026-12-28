import { sql } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { auditTx, type AuditActor, type AuditType } from '../../shared/audit.js';
import { AppError } from '../../shared/errors.js';
import { withTxRetry } from '../../shared/txRetry.js';
import type { StoreStatus } from '../seller/permissions.js';
import { recomputeMinPrice } from '../seller/min-price.js';
import { failedSubmitChecks, readProduct, submitChecksFailed } from '../seller/products.service.js';
import { productStatusNotAllowed, statusNotAllowed, type ProductStatus } from '../seller/store-context.js';
import type { ReviewHooks } from './sellers.service.js';

/** Product review emails (9.2), to the store owner */
type ProductEmail = 'product.approved' | 'product.rejected' | 'product.taken_down';

/**
 * One review decision (6.6): store FOR UPDATE, product FOR UPDATE (positions 6 and 7), check, change, audit and email in
 * one transaction. The product's store is read first without a lock, to know which store to lock; a trigger stops
 * seller_id from ever changing.
 */
async function decide(productId: string, actor: AuditActor, hooks: ReviewHooks, d: {
  from: ProductStatus; to: ProductStatus; audit: AuditType; email: ProductEmail; reason: string | null;
  check?: (tx: Tx, storeStatus: StoreStatus) => Promise<void>;
}) {
  const { rows: found } = await db.execute<{ sellerId: string }>(sql`SELECT seller_id AS "sellerId" FROM products WHERE id = ${productId}`);
  if (!found[0]) throw AppError.notFound('Product');
  const { sellerId } = found[0];
  await withTxRetry(async (tx) => {
    const { rows: [store] } = await tx.execute<{ status: StoreStatus }>(sql`SELECT status FROM sellers WHERE id = ${sellerId} FOR UPDATE`);
    const { rows: [product] } = await tx.execute<{ status: ProductStatus }>(sql`SELECT status FROM products WHERE id = ${productId} FOR UPDATE`);
    if (!store || !product) throw AppError.notFound('Product');
    await hooks.afterLock?.();
    if (product.status !== d.from) throw productStatusNotAllowed(product.status);
    await d.check?.(tx, store.status);
    await tx.update(s.products).set({
      status: d.to, reviewNote: d.reason, reviewedAt: sql`clock_timestamp()`, reviewedBy: actor.userId, updatedAt: sql`clock_timestamp()`,
    }).where(sql`${s.products.id} = ${productId}`);
    await auditTx(tx, d.audit, { ...actor, sellerId, meta: { productId, from: d.from, ...(d.reason ? { reason: d.reason } : {}) } });
    await tx.insert(s.outboxEvents).values({ type: d.email, aggregateId: productId, payload: { productId, sellerId, ...(d.reason ? { reason: d.reason } : {}) } });
    await hooks.beforeCommit?.();
  }, { label: `admin.${d.audit}`, attempts: hooks.attempts });
  return getProduct(productId);
}

/** Needs an APPROVED store, and the submit checks run again under the locks (Q9) */
export const approveProduct = (productId: string, actor: AuditActor, hooks: ReviewHooks = {}) =>
  decide(productId, actor, hooks, {
    from: 'PENDING_REVIEW', to: 'ACTIVE', audit: 'product_approved', email: 'product.approved', reason: null,
    check: async (tx, storeStatus) => {
      if (storeStatus !== 'APPROVED') throw statusNotAllowed(storeStatus);
      const failed = await failedSubmitChecks(tx, productId);
      if (failed.length) throw submitChecksFailed(failed);
      await recomputeMinPrice(tx, productId);
    },
  });

export const rejectProduct = (productId: string, actor: AuditActor, body: { reason: string }, hooks: ReviewHooks = {}) =>
  decide(productId, actor, hooks, { from: 'PENDING_REVIEW', to: 'REJECTED', audit: 'product_rejected', email: 'product.rejected', reason: body.reason });

/** ACTIVE -> REJECTED. Bag lines become unavailable and checkout refuses, by the existing rules; placed orders are not touched. */
export const takeDownProduct = (productId: string, actor: AuditActor, body: { reason: string }, hooks: ReviewHooks = {}) =>
  decide(productId, actor, hooks, { from: 'ACTIVE', to: 'REJECTED', audit: 'product_taken_down', email: 'product.taken_down', reason: body.reason });

export async function getProduct(productId: string) {
  const product = await readProduct(sql`p.id = ${productId}`);
  const { rows } = await db.execute<Record<string, unknown>>(
    sql`SELECT id AS "sellerId", store_name AS "storeName", slug, status FROM sellers WHERE id = ${product.sellerId as string}`);
  return { ...product, store: rows[0] };
}

/** The review queue: PENDING_REVIEW by default, oldest submission first */
export async function listProducts(q: { status: ProductStatus; page: number; pageSize: number }) {
  const { rows: [{ total }] } = await db.execute<{ total: number }>(sql`SELECT count(*)::int AS total FROM products WHERE status = ${q.status}`);
  const { rows: items } = await db.execute<Record<string, unknown>>(sql`
    SELECT p.id, p.slug, p.sku, p.name, p.status, p.submitted_at AS "submittedAt", p.review_note AS "reviewNote",
           p.min_price_kobo AS "minPriceKobo", c.name AS "categoryName",
           jsonb_build_object('sellerId', s.id, 'storeName', s.store_name, 'status', s.status) AS store
    FROM products p JOIN sellers s ON s.id = p.seller_id JOIN categories c ON c.id = p.category_id
    WHERE p.status = ${q.status}
    ORDER BY p.submitted_at ASC NULLS LAST, p.created_at, p.id
    LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`);
  return { items, page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize) };
}
