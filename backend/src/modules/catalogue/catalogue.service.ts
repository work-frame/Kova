import { and, asc, desc, eq, exists, gte, ilike, inArray, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { AppError } from '../../shared/errors.js';
import { toKobo, toNaira } from '../../shared/money.js';
import type { ListProductsQuery } from './catalogue.schemas.js';

/**
 * Public catalogue. A product is visible only when:
 *   - its status is ACTIVE (admin-approved),
 *   - its seller is APPROVED (suspending a store hides all its products at once),
 *   - it has at least one active variant (something to buy).
 * Every public query goes through `visible()` so no endpoint can forget a rule.
 */

/** Exact stock is not public (competitors could track sales). Above this, clients see this number. */
export const PUBLIC_STOCK_CAP = 10;

const activeVariantExists = () =>
  exists(
    db.select({ x: sql`1` }).from(s.productVariants)
      .where(and(eq(s.productVariants.productId, s.products.id), eq(s.productVariants.isActive, true))),
  );

function visible(): SQL {
  return and(eq(s.products.status, 'ACTIVE'), eq(s.sellers.status, 'APPROVED'), activeVariantExists())!;
}

/** Base FROM for public queries: products + seller + category */
const base = () =>
  db.select({ id: s.products.id }).from(s.products)
    .innerJoin(s.sellers, eq(s.sellers.id, s.products.sellerId))
    .innerJoin(s.categories, eq(s.categories.id, s.products.categoryId));

const escapeLike = (q: string) => q.replace(/[\\%_]/g, (c) => `\\${c}`);

function filters(q: ListProductsQuery): SQL[] {
  const where: SQL[] = [visible()];
  if (q.category && q.category !== 'all') where.push(eq(s.categories.slug, q.category));
  if (q.search) {
    const like = `%${escapeLike(q.search)}%`;
    where.push(or(
      ilike(s.products.name, like),
      ilike(s.products.subtitle, like),
      ilike(s.products.sku, like),
      ilike(s.categories.name, like),
    )!);
  }
  if (q.minPrice !== undefined) where.push(gte(s.products.minPriceKobo, toKobo(q.minPrice)));
  if (q.maxPrice !== undefined) where.push(lte(s.products.minPriceKobo, toKobo(q.maxPrice)));
  if (q.colors?.length) {
    where.push(exists(
      db.select({ x: sql`1` }).from(s.productColors)
        .where(and(eq(s.productColors.productId, s.products.id), inArray(s.productColors.code, q.colors))),
    ));
  }
  if (q.inStockOnly) {
    where.push(exists(
      db.select({ x: sql`1` }).from(s.productVariants).where(and(
        eq(s.productVariants.productId, s.products.id),
        eq(s.productVariants.isActive, true),
        sql`variant_available(${s.productVariants.id}, statement_timestamp()) > 0`,
      )),
    ));
  }
  if (q.minRating) where.push(gte(s.products.ratingAvg, q.minRating));
  return where;
}

function orderBy(sort: ListProductsQuery['sort']) {
  // products.id last: stable order, so pages never repeat or skip items
  switch (sort) {
    case 'newest': return [desc(s.products.createdAt), asc(s.products.id)];
    case 'price-asc': return [asc(s.products.minPriceKobo), asc(s.products.id)];
    case 'price-desc': return [desc(s.products.minPriceKobo), asc(s.products.id)];
    case 'rating-desc': return [desc(s.products.ratingAvg), desc(s.products.reviewCount), asc(s.products.id)];
    default: return [desc(s.products.isFeatured), desc(s.products.salesCount), desc(s.products.createdAt), asc(s.products.id)];
  }
}

export async function listProducts(q: ListProductsQuery) {
  const where = and(...filters(q));
  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` }).from(s.products)
    .innerJoin(s.sellers, eq(s.sellers.id, s.products.sellerId))
    .innerJoin(s.categories, eq(s.categories.id, s.products.categoryId))
    .where(where);

  const totalPages = Math.max(1, Math.ceil(total / q.pageSize));
  const page = Math.min(q.page, totalPages);
  const rows = await base().where(where).orderBy(...orderBy(q.sort)).limit(q.pageSize).offset((page - 1) * q.pageSize);
  return { items: await loadProducts(rows.map((r) => r.id)), total, page, pageSize: q.pageSize, totalPages };
}

/** Which of these product ids are currently public (used by the wishlist and bag). */
export async function visibleProductIds(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = await base().where(and(visible(), inArray(s.products.id, ids)));
  return new Set(rows.map((r) => r.id));
}

export async function getProduct(slug: string) {
  const [row] = await base().where(and(visible(), eq(s.products.slug, slug)));
  if (!row) throw new AppError(404, 'PRODUCT_NOT_FOUND', 'The requested product could not be found.');
  const [product] = await loadProducts([row.id]);
  return product;
}

export async function relatedProducts(slug: string, limit: number) {
  const [me] = await db
    .select({ id: s.products.id, categoryId: s.products.categoryId }).from(s.products)
    .innerJoin(s.sellers, eq(s.sellers.id, s.products.sellerId))
    .where(and(visible(), eq(s.products.slug, slug)));
  if (!me) throw new AppError(404, 'PRODUCT_NOT_FOUND', 'The requested product could not be found.');
  // Same category first, then the rest of the catalogue
  const rows = await base()
    .where(and(visible(), ne(s.products.id, me.id)))
    .orderBy(
      desc(sql`${s.products.categoryId} = ${me.categoryId}`),
      desc(s.products.isFeatured), desc(s.products.ratingAvg), asc(s.products.id),
    )
    .limit(limit);
  return loadProducts(rows.map((r) => r.id));
}

export async function homeHighlights(limit = 8) {
  const pick = async (cond: SQL, ...order: SQL[]) =>
    loadProducts((await base().where(and(visible(), cond)).orderBy(...order, asc(s.products.id)).limit(limit)).map((r) => r.id));
  const [featured, trending, bestSellers] = await Promise.all([
    pick(eq(s.products.isFeatured, true), desc(s.products.createdAt)),
    pick(eq(s.products.isTrending, true), desc(s.products.salesCount)),
    // Real sales lead; curated picks fill the list until orders exist
    pick(or(sql`${s.products.salesCount} > 0`, eq(s.products.isBestSeller, true))!,
      desc(s.products.salesCount), desc(s.products.isBestSeller), desc(s.products.ratingAvg)),
  ]);
  return { featured, trending, bestSellers };
}

export async function listCategories() {
  // Written with explicit aliases: Drizzle drops table names inside single-table selects
  const visibleCount = sql<number>`(
    SELECT count(*)::int FROM products p
    JOIN sellers sl ON sl.id = p.seller_id
    WHERE p.category_id = categories.id
      AND p.status = 'ACTIVE' AND sl.status = 'APPROVED'
      AND EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active)
  )`;
  const rows = await db
    .select({ c: s.categories, productCount: visibleCount })
    .from(s.categories)
    .orderBy(asc(s.categories.sortOrder), asc(s.categories.name));
  return rows.map(({ c, productCount }) => ({
    id: c.id, slug: c.slug, name: c.name, eyebrow: c.eyebrow ?? '', description: c.description ?? '',
    image: c.imageUrl ?? '', productCount,
  }));
}

/** Options for the shop filters: colours on sale (with product counts) and the price range. */
export async function filterOptions() {
  const colours = await db
    .select({
      id: s.productColors.code,
      name: sql<string>`min(${s.productColors.name})`,
      hex: sql<string>`min(${s.productColors.hex})`,
      productCount: sql<number>`count(DISTINCT ${s.products.id})::int`,
    })
    .from(s.productColors)
    .innerJoin(s.products, eq(s.products.id, s.productColors.productId))
    .innerJoin(s.sellers, eq(s.sellers.id, s.products.sellerId))
    .where(visible())
    .groupBy(s.productColors.code)
    .orderBy(asc(s.productColors.code));
  const [range] = await db
    .select({ min: sql<number | null>`min(${s.products.minPriceKobo})`, max: sql<number | null>`max(${s.products.minPriceKobo})` })
    .from(s.products)
    .innerJoin(s.sellers, eq(s.sellers.id, s.products.sellerId))
    .where(visible());
  return {
    colors: colours,
    priceRange: { min: toNaira(range?.min ?? 0), max: toNaira(range?.max ?? 0) },
  };
}

export async function productReviews(slug: string, q: { sort: string; page: number; pageSize: number }) {
  const [row] = await base().where(and(visible(), eq(s.products.slug, slug)));
  if (!row) throw new AppError(404, 'PRODUCT_NOT_FOUND', 'The requested product could not be found.');
  const where = and(eq(s.reviews.productId, row.id), eq(s.reviews.isHidden, false));
  const order = {
    newest: [desc(s.reviews.createdAt)],
    helpful: [desc(s.reviews.helpfulCount), desc(s.reviews.createdAt)],
    'rating-desc': [desc(s.reviews.rating), desc(s.reviews.createdAt)],
    'rating-asc': [asc(s.reviews.rating), desc(s.reviews.createdAt)],
  }[q.sort] ?? [desc(s.reviews.createdAt)];

  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(s.reviews).where(where);
  const totalPages = Math.max(1, Math.ceil(total / q.pageSize));
  const page = Math.min(q.page, totalPages);
  const rows = await db
    .select({
      r: s.reviews, firstName: s.users.firstName, lastName: s.users.lastName,
      city: s.addresses.city, state: s.addresses.state,
    })
    .from(s.reviews)
    .innerJoin(s.users, eq(s.users.id, s.reviews.userId))
    .leftJoin(s.addresses, and(eq(s.addresses.userId, s.users.id), eq(s.addresses.isDefault, true)))
    .where(where)
    .orderBy(...order, asc(s.reviews.id))
    .limit(q.pageSize)
    .offset((page - 1) * q.pageSize);

  return {
    items: rows.map(({ r, firstName, lastName, city, state }) => ({
      id: r.id,
      productId: r.productId,
      // First name + last initial only: reviews are public
      author: `${firstName} ${lastName.charAt(0)}.`,
      location: [city, state].filter(Boolean).join(', '),
      verifiedPurchase: r.isVerified,
      rating: r.rating,
      title: r.title,
      body: r.body,
      variantPurchased: '',
      helpfulCount: r.helpfulCount,
      createdAt: r.createdAt.toISOString(),
    })),
    total, page, pageSize: q.pageSize, totalPages,
  };
}

/**
 * Load full product cards for the given ids (5 queries for any number of products, no N+1).
 * Returns them in the same order as `ids`, shaped like the frontend `Product` type.
 */
export async function loadProducts(ids: string[]) {
  if (!ids.length) return [];
  const [products, colours, sizes, variants, images] = await Promise.all([
    db.select({ p: s.products, categorySlug: s.categories.slug, categoryName: s.categories.name,
      sellerName: s.sellers.storeName, sellerSlug: s.sellers.slug })
      .from(s.products)
      .innerJoin(s.categories, eq(s.categories.id, s.products.categoryId))
      .innerJoin(s.sellers, eq(s.sellers.id, s.products.sellerId))
      .where(inArray(s.products.id, ids)),
    db.select().from(s.productColors).where(inArray(s.productColors.productId, ids)).orderBy(asc(s.productColors.sortOrder)),
    db.select().from(s.productSizes).where(inArray(s.productSizes.productId, ids)).orderBy(asc(s.productSizes.sortOrder)),
    db.select({ v: s.productVariants, available: sql<number>`variant_available(${s.productVariants.id}, statement_timestamp())` })
      .from(s.productVariants)
      .where(and(inArray(s.productVariants.productId, ids), eq(s.productVariants.isActive, true)))
      .orderBy(asc(s.productVariants.priceKobo), asc(s.productVariants.sku)),
    db.select().from(s.productImages).where(inArray(s.productImages.productId, ids))
      .orderBy(asc(s.productImages.sortOrder), asc(s.productImages.id)),
  ]);

  const group = <T extends { productId: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.productId, [...(m.get(r.productId) ?? []), r]);
    return m;
  };
  // Stock shown to shoppers is what's available now: stock minus unexpired holds (design section 4)
  const variantRows = variants.map(({ v, available }) => ({ ...v, stock: Math.max(0, available) }));
  const byColours = group(colours), bySizes = group(sizes), byVariants = group(variantRows), byImages = group(images);

  const shaped = products.map(({ p, categorySlug, categoryName, sellerName, sellerSlug }) => {
    const pColours = byColours.get(p.id) ?? [];
    const pSizes = bySizes.get(p.id) ?? [];
    const pVariants = byVariants.get(p.id) ?? [];
    const pImages = byImages.get(p.id) ?? [];
    const colourCode = new Map(pColours.map((c) => [c.id, c.code]));
    const sizeCode = new Map(pSizes.map((z) => [z.id, z.code]));
    const cheapest = pVariants[0];

    return {
      id: p.id,
      slug: p.slug,
      sku: p.sku ?? cheapest?.sku ?? '',
      name: p.name,
      subtitle: p.subtitle,
      category: categorySlug,
      categoryName,
      seller: { name: sellerName, slug: sellerSlug },
      price: cheapest ? toNaira(cheapest.priceKobo) : 0,
      ...(cheapest?.compareAtKobo ? { compareAtPrice: toNaira(cheapest.compareAtKobo) } : {}),
      ...(p.badge ? { badge: p.badge } : {}),
      rating: Math.round(p.ratingAvg * 10) / 10,
      reviewCount: p.reviewCount,
      description: p.description,
      editorialNote: p.editorialNote ?? '',
      materials: p.materials,
      careInstructions: p.careInstructions,
      specifications: p.specifications,
      images: pImages.map((i) => i.url),
      colors: pColours.map((c) => {
        const photo = pImages.find((i) => i.colorId === c.id);
        return { id: c.code, name: c.name, hex: c.hex, ...(photo ? { image: photo.url } : {}) };
      }),
      sizes: pSizes.map((z) => ({ id: z.code, label: z.label, ...(z.detail ? { detail: z.detail } : {}) })),
      variants: pVariants.map((v) => ({
        id: v.id,
        sku: v.sku,
        colorId: v.colorId ? colourCode.get(v.colorId) ?? '' : '',
        sizeId: v.sizeId ? sizeCode.get(v.sizeId) ?? '' : '',
        price: toNaira(v.priceKobo),
        ...(v.compareAtKobo ? { compareAtPrice: toNaira(v.compareAtKobo) } : {}),
        stock: Math.min(v.stock, PUBLIC_STOCK_CAP),
        inStock: v.stock > 0,
      })),
      isFeatured: p.isFeatured,
      isTrending: p.isTrending,
      isBestSeller: p.isBestSeller,
      createdAt: p.createdAt.toISOString(),
    };
  });
  const order = new Map(ids.map((id, i) => [id, i]));
  return shaped.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}
