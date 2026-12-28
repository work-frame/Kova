import { sql } from 'drizzle-orm';
import { STORE } from '../../config/store.js';
import * as s from '../../db/schema.js';
import { auditTx, type AuditActor } from '../../shared/audit.js';
import { AppError } from '../../shared/errors.js';
import { recomputeMinPrice } from './min-price.js';
import { roleAllows, type Permission } from './permissions.js';
import type { CreateVariantBody, UpdateVariantBody } from './products.schemas.js';
import { assertOwnColor, assertSkuPrefix, getProduct, productWrite, quotaReached } from './products.service.js';
import { STORE_QUOTAS } from './quotas.js';
import type { WriteHooks } from './seller.service.js';
import { assertProductOp, permissionDenied, type StoreContext } from './store-context.js';

const naira = (kobo: number) => `N${(kobo / 100).toLocaleString('en-NG')}`;

/**
 * Price rules (7.2) on the RESULT of a write: new values together with the stored ones. Whole kobo, by
 * multiplication only. The limit applies to the compare-at price too (Q13).
 */
export function priceProblem(priceKobo: number, compareAtKobo: number | null): Record<string, string> | null {
  if (priceKobo > STORE.maxUnitPriceKobo) return { priceKobo: `The price is above the ${naira(STORE.maxUnitPriceKobo)} limit.` };
  if (compareAtKobo === null) return null;
  if (compareAtKobo > STORE.maxUnitPriceKobo) return { compareAtKobo: `The compare-at price is above the ${naira(STORE.maxUnitPriceKobo)} limit.` };
  if (compareAtKobo <= priceKobo) return { compareAtKobo: 'The compare-at price must be above the price. Change it or clear it.' };
  if (compareAtKobo > priceKobo * 10) return { compareAtKobo: 'The compare-at price is at most 10 times the price.' };
  return null;
}

/** Above 3 times, or below a third of, the current price */
export const isLargePriceChange = (oldKobo: number, newKobo: number) => newKobo > oldKobo * 3 || newKobo * 3 < oldKobo;

function assertPrices(priceKobo: number, compareAtKobo: number | null) {
  const problem = priceProblem(priceKobo, compareAtKobo);
  if (problem) throw AppError.validation(problem);
}

/**
 * POST /seller/products/:productId/variants. Opening stock goes in as an OPENING movement in the same transaction. On
 * an ACTIVE product the variant always starts switched off (M1-B): asking for it on is refused, not ignored.
 */
export async function createVariant(ctx: StoreContext, productId: string, actor: AuditActor, body: CreateVariantBody, hooks: WriteHooks = {}) {
  assertPrices(body.priceKobo, body.compareAtKobo ?? null);
  await productWrite(ctx, productId, 'parts', hooks, async ({ tx, product }) => {
    const live = product.status === 'ACTIVE';
    if (live && body.isActive) {
      throw new AppError(422, 'VARIANT_STARTS_INACTIVE', 'A new variant of a live product starts switched off. Create it, check it, then switch it on.', { isActive: 'Must be off.' });
    }
    const { rows } = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM product_variants WHERE product_id = ${productId}`);
    if (rows[0].n >= STORE_QUOTAS.variantsPerProduct) throw quotaReached('variants per product', STORE_QUOTAS.variantsPerProduct);
    await assertSkuPrefix(tx, ctx.sellerId, body.sku);
    if (body.colorId) await assertOwnColor(tx, productId, body.colorId);
    if (body.sizeId) {
      const { rows: size } = await tx.execute(sql`SELECT 1 FROM product_sizes WHERE id = ${body.sizeId} AND product_id = ${productId}`);
      if (!size.length) throw AppError.validation({ sizeId: 'This size does not belong to this product.' });
    }
    const [v] = await tx.insert(s.productVariants).values({
      productId, colorId: body.colorId ?? null, sizeId: body.sizeId ?? null, sku: body.sku, priceKobo: body.priceKobo,
      compareAtKobo: body.compareAtKobo ?? null, stock: body.initialStock, isActive: live ? false : body.isActive ?? true,
    }).returning();
    if (v.stock > 0) {
      await tx.insert(s.inventoryMovements).values({
        variantId: v.id, sellerId: ctx.sellerId, delta: v.stock, stockAfter: v.stock, reason: 'OPENING', actorUserId: actor.userId,
      });
    }
    await recomputeMinPrice(tx, productId);
    await auditTx(tx, 'variant_created', { ...actor, sellerId: ctx.sellerId, meta: {
      productId, variantId: v.id, sku: v.sku, priceKobo: v.priceKobo, compareAtKobo: v.compareAtKobo, initialStock: v.stock, isActive: v.isActive,
    } });
  });
  return getProduct(ctx.sellerId, productId);
}

/** The permission each field needs (5.3). Every field sent must be allowed, or the whole request is refused. */
export function variantPermissions(body: UpdateVariantBody): Permission[] {
  const needs = new Set<Permission>();
  if (body.priceKobo !== undefined || body.compareAtKobo !== undefined || body.confirmLargeChange !== undefined) needs.add('prices.write');
  if (body.isActive !== undefined || body.sku !== undefined) needs.add('products.write');
  return [...needs];
}

/**
 * PATCH /seller/variants/:variantId: price, compare-at price, on/off, and SKU while the product is DRAFT or REJECTED.
 * Locks the product, then the variant (positions 7 and 8). Each kind of change writes its own audit row; an edit that
 * changes nothing writes none.
 */
export async function updateVariant(ctx: StoreContext, productId: string, variantId: string, actor: AuditActor, body: UpdateVariantBody, hooks: WriteHooks = {}) {
  const permission = variantPermissions(body);
  if (!permission.every((p) => roleAllows(ctx.role, p))) throw permissionDenied();
  await productWrite(ctx, productId, 'edit', hooks, async ({ tx, product, store }) => {
    const { rows } = await tx.execute(sql`SELECT 1 FROM product_variants WHERE id = ${variantId} AND product_id = ${productId} FOR UPDATE`);
    if (!rows.length) throw AppError.notFound('Variant');
    const [old] = await tx.select().from(s.productVariants).where(sql`${s.productVariants.id} = ${variantId}`);
    const next = {
      priceKobo: body.priceKobo ?? old.priceKobo,
      compareAtKobo: body.compareAtKobo === undefined ? old.compareAtKobo : body.compareAtKobo,
      isActive: body.isActive ?? old.isActive,
      sku: body.sku ?? old.sku,
    };
    const priceChanged = next.priceKobo !== old.priceKobo || next.compareAtKobo !== old.compareAtKobo;
    const toggled = next.isActive !== old.isActive;
    const skuChanged = next.sku !== old.sku;
    if (!priceChanged && !toggled && !skuChanged) return;

    const switchedOn = toggled && next.isActive;
    if (skuChanged) assertProductOp('sku', product.status, store.status); // Q7b-A
    if (skuChanged || switchedOn) await assertSkuPrefix(tx, ctx.sellerId, next.sku);
    if (priceChanged || switchedOn) assertPrices(next.priceKobo, next.compareAtKobo);
    // Q16: every variant of a live product, on or off, so switching it off first does not go round the check
    if (product.status === 'ACTIVE' && isLargePriceChange(old.priceKobo, next.priceKobo) && !body.confirmLargeChange) {
      throw new AppError(422, 'LARGE_PRICE_CHANGE', `This changes the price from ${naira(old.priceKobo)} to ${naira(next.priceKobo)}. Confirm it if that is right.`)
        .with({ oldPriceKobo: old.priceKobo, newPriceKobo: next.priceKobo });
    }
    await tx.update(s.productVariants).set({ ...next, updatedAt: sql`clock_timestamp()` }).where(sql`${s.productVariants.id} = ${variantId}`);
    await recomputeMinPrice(tx, productId);
    const row = { ...actor, sellerId: ctx.sellerId };
    if (priceChanged) {
      await auditTx(tx, 'variant_price_changed', { ...row, meta: {
        productId, variantId, old: { priceKobo: old.priceKobo, compareAtKobo: old.compareAtKobo }, new: { priceKobo: next.priceKobo, compareAtKobo: next.compareAtKobo },
      } });
    }
    if (toggled) await auditTx(tx, 'variant_toggled', { ...row, meta: { productId, variantId, isActive: next.isActive } });
    if (skuChanged) await auditTx(tx, 'variant_sku_changed', { ...row, meta: { productId, variantId, old: old.sku, new: next.sku } });
  }, { permission });
  return getProduct(ctx.sellerId, productId);
}
