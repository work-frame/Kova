import { sql, type SQL } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { db, type Tx } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { violatedConstraint } from '../../db/errors.js';
import { auditTx, type AuditActor, type AuditType } from '../../shared/audit.js';
import { AppError } from '../../shared/errors.js';
import { busy, withTxRetry } from '../../shared/txRetry.js';
import { assertImageUrl } from './image-url.js';
import { productSlugBase, productSlugCandidates, skuHasPrefix } from './names.js';
import type { Permission } from './permissions.js';
import type { CreateProductBody, ListSellerProductsQuery, UpdateProductBody } from './products.schemas.js';
import { STORE_QUOTAS } from './quotas.js';
import type { WriteHooks } from './seller.service.js';
import {
  assertProductOp, findStoreProduct, lockStoreForWrite, PROFILE_EDIT_STATUSES, type ProductOp, type StoreContext,
} from './store-context.js';

/** Rounds for picking a free slug when parallel requests take the same one (5.1 of the step 3 plan) */
export const SLUG_ATTEMPTS = 5;

export type ProductRow = typeof s.products.$inferSelect;
export type ProductHooks = WriteHooks & {
  /** Tests only: runs after the slug is chosen, before the insert */
  afterSlugChosen?: (slug: string, round: number) => Promise<void>;
};

// ---- Shared by every product write ----

/** Unique constraints whose clash is the seller's to fix. The database decides; the message explains. */
const CLASHES: Record<string, () => AppError> = {
  products_sku_unique: () => new AppError(409, 'SKU_TAKEN', 'This model SKU is already in use.', { sku: 'This SKU is already in use.' }),
  product_variants_sku_unique: () => new AppError(409, 'SKU_TAKEN', 'This variant SKU is already in use.', { sku: 'This SKU is already in use.' }),
  product_variants_combo_uq: () => new AppError(409, 'VARIANT_EXISTS', 'This product already has a variant with this colour and size.'),
  product_colors_product_code_idx: () => new AppError(409, 'COLOR_CODE_TAKEN', 'This product already has a colour with this code.', { code: 'Already used.' }),
  product_sizes_product_code_idx: () => new AppError(409, 'SIZE_CODE_TAKEN', 'This product already has a size with this code.', { code: 'Already used.' }),
  // One Idempotency-Key on two variants at once: they share no variant lock, so the index decides (step 4)
  inventory_movements_seller_request_idx: () => requestIdReused(),
};

/** One fixed sentence: it says nothing about the request that used the key first */
export const requestIdReused = () =>
  new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request. Use a new key.');

export type LockedProduct = { tx: Tx; product: ProductRow; store: StoreContext };

/**
 * One write on one product: store FOR SHARE, member FOR SHARE, product FOR UPDATE (lock order 6, 6b, 7), then role,
 * store status and product status again under those locks. `guard` also takes the store's quota guard (6c), which the
 * product limit needs. A stock change does not touch the product row, so it takes that lock FOR SHARE (`productLock`)
 * and checkouts of the same product do not wait for it. Runs in withTxRetry; a unique clash becomes a clear error after
 * the full rollback.
 */
export async function productWrite<T>(
  ctx: StoreContext, productId: string, op: ProductOp, hooks: WriteHooks,
  fn: (locked: LockedProduct) => Promise<T>,
  opts: { permission?: readonly Permission[]; guard?: boolean; productLock?: 'share' | 'update' } = {},
): Promise<T> {
  try {
    return await withTxRetry(async (tx) => {
      const store = await lockStoreForWrite(tx, ctx, opts.permission ?? ['products.write'], { statuses: PROFILE_EDIT_STATUSES });
      if (opts.guard) await lockQuotaGuard(tx, ctx.sellerId);
      const { status } = await findStoreProduct(tx, ctx.sellerId, productId, opts.productLock ?? 'update');
      assertProductOp(op, status, store.status);
      await hooks.afterLock?.();
      const [product] = await tx.select().from(s.products).where(sql`${s.products.id} = ${productId}`);
      const result = await fn({ tx, product, store });
      await hooks.beforeCommit?.();
      return result;
    }, { label: `seller.product.${op}`, attempts: hooks.attempts });
  } catch (e) {
    throw CLASHES[violatedConstraint(e) ?? '']?.() ?? e;
  }
}

async function lockQuotaGuard(tx: Tx, sellerId: string): Promise<void> {
  const { rows } = await tx.execute(sql`SELECT 1 FROM seller_quota_guards WHERE seller_id = ${sellerId} FOR UPDATE`);
  if (!rows.length) throw new Error(`store ${sellerId} has no quota guard row`);
}

export const quotaReached = (what: string, limit: number) =>
  new AppError(409, 'QUOTA_REACHED', `The limit is ${limit.toLocaleString('en-NG')} ${what}.`).with({ limit });

/** Call with the quota guard locked, so parallel creates and restores count one after the other (6.7a) */
async function assertProductQuota(tx: Tx, sellerId: string): Promise<void> {
  const { rows } = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM products WHERE seller_id = ${sellerId} AND status <> 'ARCHIVED'`);
  if (rows[0].n >= STORE_QUOTAS.products) throw quotaReached('products per store, not counting archived ones', STORE_QUOTAS.products);
}

/** A SKU must start with the store's own prefix and a hyphen (7.4) */
export async function assertSkuPrefix(tx: Tx, sellerId: string, sku: string): Promise<void> {
  const { rows } = await tx.execute<{ sku_prefix: string }>(sql`SELECT sku_prefix FROM sellers WHERE id = ${sellerId}`);
  const prefix = rows[0].sku_prefix;
  if (!skuHasPrefix(sku, prefix)) throw AppError.validation({ sku: `The SKU must start with ${prefix}-.` });
}

async function assertCategory(tx: Tx, categoryId: string): Promise<void> {
  const { rows } = await tx.execute(sql`SELECT 1 FROM categories WHERE id = ${categoryId}`);
  if (!rows.length) throw AppError.validation({ categoryId: 'This category does not exist.' });
}

export async function assertOwnColor(tx: Tx, productId: string, colorId: string, field = 'colorId'): Promise<void> {
  const { rows } = await tx.execute(sql`SELECT 1 FROM product_colors WHERE id = ${colorId} AND product_id = ${productId}`);
  if (!rows.length) throw AppError.validation({ [field]: 'This colour does not belong to this product.' });
}

export async function imagesOf(tx: Tx, productId: string) {
  return tx.select({ url: s.productImages.url, alt: s.productImages.alt, colorId: s.productImages.colorId }).from(s.productImages)
    .where(sql`${s.productImages.productId} = ${productId}`).orderBy(s.productImages.sortOrder, s.productImages.id);
}

export const activeIncomplete = (what: string) =>
  new AppError(422, 'ACTIVE_PRODUCT_INCOMPLETE', `A live product must keep ${what}. Archive the product to take it off sale.`);

/**
 * The product_updated row (9.1). Field names always; `values` holds old and new values for the D4 fields of an ACTIVE
 * product and for the model SKU, never for anything else.
 */
export async function auditProductUpdate(
  tx: Tx, actor: AuditActor, product: ProductRow, fields: string[], values: Record<string, { old: unknown; new: unknown }> = {}, extra: Record<string, unknown> = {},
) {
  await auditTx(tx, 'product_updated', {
    ...actor, sellerId: product.sellerId,
    meta: { productId: product.id, fields, ...(Object.keys(values).length ? { values } : {}), ...extra },
  });
}

// ---- Create and edit ----

async function freeSlug(tx: Tx, name: string): Promise<string> {
  const base = productSlugBase(name);
  const batch = 50;
  for (let from = 1; ; from += batch) {
    const candidates = productSlugCandidates(base, from, batch);
    const { rows } = await tx.execute<{ slug: string }>(
      sql`SELECT slug FROM products WHERE slug IN (${sql.join(candidates.map((c) => sql`${c}`), sql`, `)})`);
    const taken = new Set(rows.map((r) => r.slug));
    const free = candidates.find((c) => !taken.has(c));
    if (free) return free;
  }
}

/** POST /seller/products: always a DRAFT. A slug taken by a parallel request runs the whole transaction again. */
export async function createProduct(ctx: StoreContext, actor: AuditActor, body: CreateProductBody, hooks: ProductHooks = {}) {
  for (let round = 1; round <= SLUG_ATTEMPTS; round++) {
    try {
      const id = await withTxRetry(async (tx) => {
        await lockStoreForWrite(tx, ctx, 'products.write', { statuses: PROFILE_EDIT_STATUSES });
        await lockQuotaGuard(tx, ctx.sellerId);
        await hooks.afterLock?.();
        await assertProductQuota(tx, ctx.sellerId);
        await assertCategory(tx, body.categoryId);
        if (body.sku) await assertSkuPrefix(tx, ctx.sellerId, body.sku);
        const slug = await freeSlug(tx, body.name);
        await hooks.afterSlugChosen?.(slug, round);
        const [product] = await tx.insert(s.products).values({ ...body, sku: body.sku ?? null, sellerId: ctx.sellerId, slug, status: 'DRAFT' })
          .returning({ id: s.products.id });
        await auditTx(tx, 'product_created', { ...actor, sellerId: ctx.sellerId, meta: { productId: product.id, slug } });
        await hooks.beforeCommit?.();
        return product.id;
      }, { label: 'seller.product.create', attempts: hooks.attempts });
      return await getProduct(ctx.sellerId, id);
    } catch (e) {
      const constraint = violatedConstraint(e);
      if (constraint === 'products_slug_unique') continue;
      throw CLASHES[constraint ?? '']?.() ?? e;
    }
  }
  throw busy();
}

const CONTENT_FIELDS = ['categoryId', 'name', 'subtitle', 'description', 'sku', 'materials', 'careInstructions', 'specifications'] as const;
/** Fields whose old and new values are recorded on an ACTIVE product (D4). Images are handled next to them. */
const D4_FIELDS: readonly string[] = ['name', 'description', 'categoryId'];
const plain = (v: unknown) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/**
 * PATCH /seller/products/:productId. On an ACTIVE product the edit applies at once (D4 Option A). Old values are read
 * from the row locked FOR UPDATE, new values from the row as written; one audit row, only if something changed.
 */
export async function updateProduct(
  ctx: StoreContext, productId: string, actor: AuditActor, body: UpdateProductBody, imageOrigins: readonly string[], hooks: WriteHooks = {},
) {
  body.images?.forEach((im, i) => assertImageUrl(im.url, imageOrigins, `images.${i}.url`));
  await productWrite(ctx, productId, 'edit', hooks, async ({ tx, product, store }) => {
    const changed = CONTENT_FIELDS.filter((f) => body[f] !== undefined && plain(body[f]) !== plain(product[f]));
    const oldImages = body.images ? await imagesOf(tx, productId) : [];
    const newImages = body.images?.map((im) => ({ url: im.url, alt: im.alt, colorId: im.colorId ?? null }));
    const imagesChanged = newImages !== undefined && plain(newImages) !== plain(oldImages);
    if (!changed.length && !imagesChanged) return;

    if (changed.includes('sku')) {
      assertProductOp('sku', product.status, store.status); // Q7b-A: fixed once the product is live
      if (body.sku) await assertSkuPrefix(tx, ctx.sellerId, body.sku);
    }
    if (changed.includes('categoryId')) await assertCategory(tx, body.categoryId!);
    const live = product.status === 'ACTIVE';
    if (live && changed.includes('subtitle') && !body.subtitle) throw activeIncomplete('a subtitle');
    if (live && changed.includes('description') && !body.description) throw activeIncomplete('a description');
    if (live && imagesChanged && !newImages.length) throw activeIncomplete('at least 1 image');

    const [written] = await tx.update(s.products)
      .set({ ...Object.fromEntries(changed.map((f) => [f, body[f]])), updatedAt: sql`clock_timestamp()` })
      .where(sql`${s.products.id} = ${productId}`).returning();
    const values: Record<string, { old: unknown; new: unknown }> = {};
    for (const f of changed) {
      if (f === 'sku' || (live && D4_FIELDS.includes(f))) values[f] = { old: product[f], new: written[f] };
    }
    if (imagesChanged) {
      for (const [i, im] of newImages.entries()) if (im.colorId) await assertOwnColor(tx, productId, im.colorId, `images.${i}.colorId`);
      await tx.execute(sql`DELETE FROM product_images WHERE product_id = ${productId}`);
      if (newImages.length) await tx.insert(s.productImages).values(newImages.map((im, i) => ({ ...im, productId, sortOrder: i })));
      if (live) values.images = { old: oldImages.map((im) => im.url), new: (await imagesOf(tx, productId)).map((im) => im.url) };
    }
    await auditProductUpdate(tx, actor, product, [...changed, ...(imagesChanged ? ['images'] : [])], values);
  });
  return getProduct(ctx.sellerId, productId);
}

// ---- Status changes ----

export type SubmitCheck = 'CATEGORY' | 'NAME' | 'SUBTITLE' | 'DESCRIPTION' | 'IMAGE' | 'ACTIVE_VARIANT';

/** What still stops this product from going live (3.4). Used by submit, restore (as information, Q15) and approve (Q9). */
export async function failedSubmitChecks(tx: Tx, productId: string): Promise<SubmitCheck[]> {
  const { rows } = await tx.execute<Record<SubmitCheck, boolean>>(sql`
    SELECT EXISTS (SELECT 1 FROM categories c WHERE c.id = p.category_id) AS "CATEGORY",
           btrim(p.name) <> '' AS "NAME", btrim(p.subtitle) <> '' AS "SUBTITLE", btrim(p.description) <> '' AS "DESCRIPTION",
           EXISTS (SELECT 1 FROM product_images i WHERE i.product_id = p.id) AS "IMAGE",
           EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active AND v.price_kobo > 0 AND v.sku <> '') AS "ACTIVE_VARIANT"
    FROM products p WHERE p.id = ${productId}`);
  return (Object.entries(rows[0]) as [SubmitCheck, boolean][]).filter(([, passed]) => !passed).map(([check]) => check);
}

const checkText: Record<SubmitCheck, string> = {
  CATEGORY: 'a category', NAME: 'a name', SUBTITLE: 'a subtitle', DESCRIPTION: 'a description', IMAGE: 'at least 1 image',
  ACTIVE_VARIANT: 'at least 1 variant that is switched on',
};
export const submitChecksFailed = (failed: SubmitCheck[]) =>
  new AppError(422, 'SUBMIT_CHECKS_FAILED', `This product still needs ${failed.map((c) => checkText[c]).join(', ')}.`).with({ failedChecks: failed });

async function changeStatus(
  ctx: StoreContext, productId: string, op: 'submit' | 'withdraw' | 'archive', actor: AuditActor, hooks: WriteHooks,
  set: PgUpdateSetSource<typeof s.products>, audit: AuditType, check?: (tx: Tx) => Promise<void>,
) {
  await productWrite(ctx, productId, op, hooks, async ({ tx, product }) => {
    await check?.(tx);
    await tx.update(s.products).set({ ...set, updatedAt: sql`clock_timestamp()` }).where(sql`${s.products.id} = ${productId}`);
    await auditTx(tx, audit, { ...actor, sellerId: ctx.sellerId, meta: { productId, from: product.status } });
  });
  return getProduct(ctx.sellerId, productId);
}

/** DRAFT or REJECTED -> PENDING_REVIEW, after the submit checks */
export const submitProduct = (ctx: StoreContext, productId: string, actor: AuditActor, hooks: WriteHooks = {}) =>
  changeStatus(ctx, productId, 'submit', actor, hooks,
    { status: 'PENDING_REVIEW', submittedAt: sql`clock_timestamp()`, reviewNote: null }, 'product_submitted', async (tx) => {
      const failed = await failedSubmitChecks(tx, productId);
      if (failed.length) throw submitChecksFailed(failed);
    });

/** PENDING_REVIEW -> DRAFT */
export const withdrawProduct = (ctx: StoreContext, productId: string, actor: AuditActor, hooks: WriteHooks = {}) =>
  changeStatus(ctx, productId, 'withdraw', actor, hooks, { status: 'DRAFT', submittedAt: null }, 'product_withdrawn');

/** ACTIVE, DRAFT or REJECTED (M2-A) -> ARCHIVED. Never touches holds: orders already placed keep their stock. */
export const archiveProduct = (ctx: StoreContext, productId: string, actor: AuditActor, hooks: WriteHooks = {}) =>
  changeStatus(ctx, productId, 'archive', actor, hooks, { status: 'ARCHIVED' }, 'product_archived');

/**
 * ARCHIVED -> PENDING_REVIEW, never straight to ACTIVE. Counts toward the product limit again, so it takes the quota
 * guard. The submit checks do not stop it (Q15): what fails is returned, approve refuses it, and the seller can
 * withdraw to DRAFT and fix it.
 */
export async function restoreProduct(ctx: StoreContext, productId: string, actor: AuditActor, hooks: WriteHooks = {}) {
  const failedChecks = await productWrite(ctx, productId, 'restore', hooks, async ({ tx, product }) => {
    await assertProductQuota(tx, ctx.sellerId);
    await tx.update(s.products)
      .set({ status: 'PENDING_REVIEW', submittedAt: sql`clock_timestamp()`, reviewNote: null, updatedAt: sql`clock_timestamp()` })
      .where(sql`${s.products.id} = ${productId}`);
    const failed = await failedSubmitChecks(tx, productId);
    await auditTx(tx, 'product_restored', { ...actor, sellerId: ctx.sellerId, meta: { productId, from: product.status, failedChecks: failed } });
    return failed;
  }, { guard: true });
  return { ...(await getProduct(ctx.sellerId, productId)), failedChecks };
}

// ---- Reads ----

/** One product with everything in it, read in one statement so its parts agree. Amounts are in kobo, as the names say. */
export async function readProduct(where: SQL): Promise<Record<string, unknown>> {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    SELECT p.id, p.seller_id AS "sellerId", p.slug, p.sku, p.name, p.subtitle, p.description, p.materials,
           p.care_instructions AS "careInstructions", p.specifications, p.status, p.review_note AS "reviewNote",
           p.submitted_at AS "submittedAt", p.reviewed_at AS "reviewedAt", p.min_price_kobo AS "minPriceKobo",
           p.created_at AS "createdAt", p.updated_at AS "updatedAt",
           jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name) AS category,
           CASE WHEN NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active)
                THEN 'NO_ACTIVE_VARIANT' END AS "notVisible",
           COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'name', x.name, 'hex', x.hex, 'sortOrder', x.sort_order)
                     ORDER BY x.sort_order, x.id) FROM product_colors x WHERE x.product_id = p.id), '[]') AS colors,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'label', x.label, 'detail', x.detail, 'sortOrder', x.sort_order)
                     ORDER BY x.sort_order, x.id) FROM product_sizes x WHERE x.product_id = p.id), '[]') AS sizes,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'url', x.url, 'alt', x.alt, 'colorId', x.color_id, 'sortOrder', x.sort_order)
                     ORDER BY x.sort_order, x.id) FROM product_images x WHERE x.product_id = p.id), '[]') AS images,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('id', v.id, 'colorId', v.color_id, 'sizeId', v.size_id, 'sku', v.sku,
                       'priceKobo', v.price_kobo, 'compareAtKobo', v.compare_at_kobo, 'isActive', v.is_active, 'stock', v.stock,
                       'held', v.stock - a.n, 'available', a.n) ORDER BY v.created_at, v.id)
                     FROM product_variants v CROSS JOIN LATERAL (SELECT variant_available(v.id, statement_timestamp()) AS n) a
                     WHERE v.product_id = p.id), '[]') AS variants
    FROM products p JOIN categories c ON c.id = p.category_id
    WHERE ${where}`);
  if (!rows[0]) throw AppError.notFound('Product');
  return rows[0];
}

export async function getProduct(sellerId: string, productId: string) {
  const { sellerId: _s, ...product } = await readProduct(sql`p.id = ${productId} AND p.seller_id = ${sellerId}`);
  return product;
}

export async function listProducts(sellerId: string, q: ListSellerProductsQuery) {
  const like = q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const where = sql`p.seller_id = ${sellerId}
    ${q.status ? sql`AND p.status = ${q.status}` : sql``}
    ${like ? sql`AND (p.name ILIKE ${like} OR p.sku ILIKE ${like}
      OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.sku ILIKE ${like}))` : sql``}`;
  const { rows: [{ total }] } = await db.execute<{ total: number }>(sql`SELECT count(*)::int AS total FROM products p WHERE ${where}`);
  const { rows: items } = await db.execute<Record<string, unknown>>(sql`
    SELECT p.id, p.slug, p.sku, p.name, p.status, p.review_note AS "reviewNote", p.min_price_kobo AS "minPriceKobo",
           p.updated_at AS "updatedAt", c.name AS "categoryName",
           (SELECT i.url FROM product_images i WHERE i.product_id = p.id ORDER BY i.sort_order, i.id LIMIT 1) AS image,
           v.n AS "variantCount", v.stock AS "totalStock",
           CASE WHEN v.active = 0 THEN 'NO_ACTIVE_VARIANT' END AS "notVisible"
    FROM products p JOIN categories c ON c.id = p.category_id
    CROSS JOIN LATERAL (SELECT count(*)::int AS n, COALESCE(sum(stock), 0)::int AS stock, (count(*) FILTER (WHERE is_active))::int AS active
                        FROM product_variants WHERE product_id = p.id) v
    WHERE ${where}
    ORDER BY p.updated_at DESC, p.id
    LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`);
  return { items, page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize) };
}
