import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import * as s from '../../db/schema.js';
import type { AuditActor } from '../../shared/audit.js';
import { AppError } from '../../shared/errors.js';
import { assertImageUrl } from './image-url.js';
import type {
  createColorBody, CreateImageBody, createSizeBody, updateColorBody, UpdateImageBody, updateSizeBody,
} from './products.schemas.js';
import { activeIncomplete, assertOwnColor, auditProductUpdate, getProduct, imagesOf, productWrite, quotaReached, type ProductRow } from './products.service.js';
import { STORE_QUOTAS } from './quotas.js';
import type { WriteHooks } from './seller.service.js';
import type { StoreContext } from './store-context.js';

/**
 * Colours, sizes and images of a product (6.3). Every write holds the product row FOR UPDATE, so the limits and the
 * "in use" checks cannot be passed by a parallel request. Each returns the whole product.
 */

const PARTS = {
  color: { table: s.productColors, column: sql`color_id`, name: 'Colour', field: 'colors', what: 'colours per product', limit: STORE_QUOTAS.coloursPerProduct, inUse: 'COLOR_IN_USE' },
  size: { table: s.productSizes, column: sql`size_id`, name: 'Size', field: 'sizes', what: 'sizes per product', limit: STORE_QUOTAS.sizesPerProduct, inUse: 'SIZE_IN_USE' },
} as const;
type Part = keyof typeof PARTS;

/** Rows so far, and the place after the last one */
async function countAndNext(tx: Tx, table: (typeof PARTS)[Part]['table'] | typeof s.productImages, productId: string) {
  const { rows } = await tx.execute<{ n: number; next: number }>(
    sql`SELECT count(*)::int AS n, COALESCE(max(sort_order) + 1, 0)::int AS next FROM ${table} WHERE product_id = ${productId}`);
  return rows[0];
}

const touch = (tx: Tx, productId: string) =>
  tx.execute(sql`UPDATE products SET updated_at = clock_timestamp() WHERE id = ${productId}`);

/** Only the fields that were sent and differ from the stored row */
function changesOf<B extends object>(body: B, row: Record<string, unknown>): Partial<B> {
  return Object.fromEntries(Object.entries(body).filter(([k, v]) => v !== undefined && v !== row[k])) as Partial<B>;
}

type Create = z.infer<typeof createColorBody> | z.infer<typeof createSizeBody>;
type Update = z.infer<typeof updateColorBody> | z.infer<typeof updateSizeBody>;

async function createPart(part: Part, ctx: StoreContext, productId: string, actor: AuditActor, body: Create, hooks: WriteHooks) {
  const p = PARTS[part];
  await productWrite(ctx, productId, 'parts', hooks, async ({ tx, product }) => {
    const { n, next } = await countAndNext(tx, p.table, productId);
    if (n >= p.limit) throw quotaReached(p.what, p.limit);
    // The schemas give each table its own required fields; the union cannot be told apart by the compiler here
    await tx.insert(p.table).values({ ...body, sortOrder: body.sortOrder ?? next, productId } as never);
    await touch(tx, productId);
    await auditProductUpdate(tx, actor, product, [p.field]);
  });
  return getProduct(ctx.sellerId, productId);
}

async function updatePart(part: Part, ctx: StoreContext, productId: string, partId: string, actor: AuditActor, body: Update, hooks: WriteHooks) {
  const p = PARTS[part];
  await productWrite(ctx, productId, 'parts', hooks, async ({ tx, product }) => {
    const [row] = await tx.select().from(p.table as typeof s.productColors).where(sql`id = ${partId} AND product_id = ${productId}`);
    if (!row) throw AppError.notFound(p.name);
    const changes = changesOf(body, row);
    if (!Object.keys(changes).length) return;
    await tx.update(p.table).set(changes as never).where(sql`id = ${partId} AND product_id = ${productId}`);
    await touch(tx, productId);
    await auditProductUpdate(tx, actor, product, [p.field]);
  });
  return getProduct(ctx.sellerId, productId);
}

/** Refused while any variant uses it, on or off (6.3). Photos of a deleted colour stay, without a colour. */
async function deletePart(part: Part, ctx: StoreContext, productId: string, partId: string, actor: AuditActor, hooks: WriteHooks) {
  const p = PARTS[part];
  await productWrite(ctx, productId, 'parts', hooks, async ({ tx, product }) => {
    const { rows: used } = await tx.execute(sql`SELECT 1 FROM product_variants WHERE product_id = ${productId} AND ${p.column} = ${partId} LIMIT 1`);
    if (used.length) throw new AppError(409, p.inUse, `A variant uses this ${p.name.toLowerCase()}, so it cannot be deleted.`);
    const { rowCount } = await tx.execute(sql`DELETE FROM ${p.table} WHERE id = ${partId} AND product_id = ${productId}`);
    if (!rowCount) throw AppError.notFound(p.name);
    await touch(tx, productId);
    await auditProductUpdate(tx, actor, product, [p.field]);
  });
  return getProduct(ctx.sellerId, productId);
}

export const createColor = (ctx: StoreContext, productId: string, actor: AuditActor, body: z.infer<typeof createColorBody>, hooks: WriteHooks = {}) =>
  createPart('color', ctx, productId, actor, body, hooks);
export const updateColor = (ctx: StoreContext, productId: string, id: string, actor: AuditActor, body: z.infer<typeof updateColorBody>, hooks: WriteHooks = {}) =>
  updatePart('color', ctx, productId, id, actor, body, hooks);
export const deleteColor = (ctx: StoreContext, productId: string, id: string, actor: AuditActor, hooks: WriteHooks = {}) =>
  deletePart('color', ctx, productId, id, actor, hooks);
export const createSize = (ctx: StoreContext, productId: string, actor: AuditActor, body: z.infer<typeof createSizeBody>, hooks: WriteHooks = {}) =>
  createPart('size', ctx, productId, actor, body, hooks);
export const updateSize = (ctx: StoreContext, productId: string, id: string, actor: AuditActor, body: z.infer<typeof updateSizeBody>, hooks: WriteHooks = {}) =>
  updatePart('size', ctx, productId, id, actor, body, hooks);
export const deleteSize = (ctx: StoreContext, productId: string, id: string, actor: AuditActor, hooks: WriteHooks = {}) =>
  deletePart('size', ctx, productId, id, actor, hooks);

/** Image edits: on an ACTIVE product the audit row keeps the old and new list of URLs (D4) */
async function imageWrite(
  ctx: StoreContext, productId: string, actor: AuditActor, hooks: WriteHooks,
  write: (tx: Tx, product: ProductRow) => Promise<boolean>,
) {
  await productWrite(ctx, productId, 'edit', hooks, async ({ tx, product }) => {
    const live = product.status === 'ACTIVE';
    const urls = async () => (await imagesOf(tx, productId)).map((im) => im.url);
    const before = live ? await urls() : [];
    if (!(await write(tx, product))) return;
    await touch(tx, productId);
    await auditProductUpdate(tx, actor, product, ['images'], live ? { images: { old: before, new: await urls() } } : {});
  });
  return getProduct(ctx.sellerId, productId);
}

export function createImage(ctx: StoreContext, productId: string, actor: AuditActor, body: CreateImageBody, origins: readonly string[], hooks: WriteHooks = {}) {
  assertImageUrl(body.url, origins);
  return imageWrite(ctx, productId, actor, hooks, async (tx) => {
    const { n, next } = await countAndNext(tx, s.productImages, productId);
    if (n >= STORE_QUOTAS.imagesPerProduct) throw quotaReached('images per product', STORE_QUOTAS.imagesPerProduct);
    if (body.colorId) await assertOwnColor(tx, productId, body.colorId);
    await tx.insert(s.productImages).values({ ...body, sortOrder: body.sortOrder ?? next, productId });
    return true;
  });
}

export function updateImage(ctx: StoreContext, productId: string, imageId: string, actor: AuditActor, body: UpdateImageBody, origins: readonly string[], hooks: WriteHooks = {}) {
  if (body.url !== undefined) assertImageUrl(body.url, origins);
  return imageWrite(ctx, productId, actor, hooks, async (tx) => {
    const mine = sql`${s.productImages.id} = ${imageId} AND ${s.productImages.productId} = ${productId}`;
    const [row] = await tx.select().from(s.productImages).where(mine);
    if (!row) throw AppError.notFound('Image');
    const changes = changesOf(body, row);
    if (!Object.keys(changes).length) return false;
    if (changes.colorId) await assertOwnColor(tx, productId, changes.colorId);
    await tx.update(s.productImages).set(changes).where(mine);
    return true;
  });
}

/** The last image of an ACTIVE product cannot be deleted (Q17) */
export function deleteImage(ctx: StoreContext, productId: string, imageId: string, actor: AuditActor, hooks: WriteHooks = {}) {
  return imageWrite(ctx, productId, actor, hooks, async (tx, product) => {
    const { rowCount } = await tx.execute(sql`DELETE FROM product_images WHERE id = ${imageId} AND product_id = ${productId}`);
    if (!rowCount) throw AppError.notFound('Image');
    if (product.status === 'ACTIVE' && !(await imagesOf(tx, productId)).length) throw activeIncomplete('at least 1 image');
    return true;
  });
}
