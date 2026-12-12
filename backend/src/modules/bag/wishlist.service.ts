import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { AppError } from '../../shared/errors.js';
import { loadProducts, visibleProductIds } from '../catalogue/catalogue.service.js';

export const MAX_WISHLIST = 200;

/**
 * Wishlist entries are per product (primary key user + product, so no duplicates).
 * Products that stop being on sale stay listed as unavailable; hard-deleted products disappear.
 */
export async function listWishlist(userId: string) {
  const rows = await db
    .select({ productId: s.wishlistItems.productId, addedAt: s.wishlistItems.createdAt, slug: s.products.slug, name: s.products.name })
    .from(s.wishlistItems)
    .innerJoin(s.products, eq(s.products.id, s.wishlistItems.productId))
    .where(eq(s.wishlistItems.userId, userId))
    .orderBy(desc(s.wishlistItems.createdAt), asc(s.wishlistItems.productId));
  const ids = rows.map((r) => r.productId);
  const visible = await visibleProductIds(ids);
  const cards = new Map((await loadProducts([...visible])).map((p) => [p.id, p]));
  const hidden = ids.filter((id) => !visible.has(id));
  const photos = hidden.length
    ? await db.select().from(s.productImages).where(inArray(s.productImages.productId, hidden)).orderBy(asc(s.productImages.sortOrder))
    : [];

  return rows.map((r) => visible.has(r.productId)
    ? { productId: r.productId, addedAt: r.addedAt.toISOString(), available: true, product: cards.get(r.productId)! }
    : {
        productId: r.productId, addedAt: r.addedAt.toISOString(), available: false,
        // Enough to recognise it; no prices or stock for something not on sale
        product: { id: r.productId, slug: r.slug, name: r.name, image: photos.find((i) => i.productId === r.productId)?.url ?? '' },
      });
}

export async function addToWishlist(userId: string, productId: string) {
  if (!(await visibleProductIds([productId])).has(productId)) {
    throw new AppError(404, 'PRODUCT_NOT_FOUND', 'The requested product could not be found.');
  }
  return db.transaction(async (tx) => {
    // Serialise one customer's wishlist writes so the size cap holds under parallel requests
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`wishlist:${userId}`}))`);
    const [existing] = await tx.select().from(s.wishlistItems)
      .where(and(eq(s.wishlistItems.userId, userId), eq(s.wishlistItems.productId, productId)));
    if (existing) return { productId, added: false };
    const count = await tx.$count(s.wishlistItems, eq(s.wishlistItems.userId, userId));
    if (count >= MAX_WISHLIST) throw new AppError(422, 'WISHLIST_FULL', `Your wishlist can hold up to ${MAX_WISHLIST} items.`);
    const inserted = await tx.insert(s.wishlistItems).values({ userId, productId }).onConflictDoNothing().returning();
    return { productId, added: inserted.length > 0 };
  });
}

export async function removeFromWishlist(userId: string, productId: string) {
  const removed = await db.delete(s.wishlistItems)
    .where(and(eq(s.wishlistItems.userId, userId), eq(s.wishlistItems.productId, productId))).returning();
  return { productId, removed: removed.length > 0 };
}
