/** Marketplace test data: stores, categories, products with variants, delivery rates, coupons. */
import { db } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { makeUser } from './helpers.js';

export async function makeStore(name: string, status: 'APPROVED' | 'PENDING' | 'SUSPENDED' = 'APPROVED') {
  const owner = await makeUser();
  const [store] = await db.insert(s.sellers).values({
    userId: owner.id, storeName: name, slug: name.toLowerCase().replace(/\s+/g, '-'),
    contactEmail: `${name.replace(/\s+/g, '').toLowerCase()}@stores.test`, contactPhone: '+234 803 000 0000',
    businessCity: 'Ikeja', businessState: 'Lagos', status, commissionBps: 1200,
  }).returning();
  return { store, owner };
}

let n = 0;
export async function makeCategory(slug = `cat-${++n}`) {
  const [row] = await db.insert(s.categories).values({ slug, name: slug }).returning();
  return row;
}

type Variant = { price: number; stock?: number; color?: string; size?: string; active?: boolean };

/** Product with variants. Prices in naira. Returns the product and its variant rows. */
export async function makeProduct(sellerId: string, categoryId: string, slug: string, variants: Variant[],
  opts: { status?: 'ACTIVE' | 'DRAFT' | 'ARCHIVED' } = {}) {
  const [product] = await db.insert(s.products).values({
    sellerId, categoryId, slug, name: slug.replace(/-/g, ' '), subtitle: 'Test item', description: 'Made in Lagos.',
    status: opts.status ?? 'ACTIVE', minPriceKobo: Math.min(...variants.map((v) => v.price * 100)),
  }).returning();
  const colors = new Map<string, string>();
  const sizes = new Map<string, string>();
  for (const v of variants) {
    if (v.color && !colors.has(v.color)) {
      const [c] = await db.insert(s.productColors).values({ productId: product.id, code: v.color, name: v.color.toUpperCase(), hex: '#123456' }).returning();
      colors.set(v.color, c.id);
      await db.insert(s.productImages).values({ productId: product.id, colorId: c.id, url: `/img/${slug}-${v.color}.jpg`, alt: v.color });
    }
    if (v.size && !sizes.has(v.size)) {
      const [z] = await db.insert(s.productSizes).values({ productId: product.id, code: v.size, label: v.size.toUpperCase() }).returning();
      sizes.set(v.size, z.id);
    }
  }
  await db.insert(s.productImages).values({ productId: product.id, url: `/img/${slug}.jpg`, alt: slug, sortOrder: 100 });
  const rows = await db.insert(s.productVariants).values(variants.map((v, i) => ({
    productId: product.id, sku: `${slug}-${i}`.toUpperCase(), priceKobo: v.price * 100, stock: v.stock ?? 20,
    colorId: v.color ? colors.get(v.color) : null, sizeId: v.size ? sizes.get(v.size) : null, isActive: v.active ?? true,
  }))).returning();
  return { product, variants: rows };
}

/** The seeded delivery options (prices in kobo, as in seed.ts). */
export async function makeRates() {
  await db.insert(s.shippingRates).values([
    { code: 'standard', name: 'Standard Delivery', carrierLabel: 'Courier', etaLabel: '3-5 days', zone: 'DOMESTIC', priceKobo: 500_000, freeOverKobo: 35_000_000, sortOrder: 0 },
    { code: 'express', name: 'Express Delivery', carrierLabel: 'Express', etaLabel: '1-2 days', zone: 'DOMESTIC', priceKobo: 1_200_000, sortOrder: 1 },
    { code: 'old-rate', name: 'Retired', carrierLabel: 'x', etaLabel: 'x', zone: 'DOMESTIC', priceKobo: 1, isActive: false, sortOrder: 2 },
    { code: 'international', name: 'International Express', carrierLabel: 'Worldwide', etaLabel: '5-10 days', zone: 'INTERNATIONAL', priceKobo: 9_500_000, sortOrder: 3 },
  ]);
}

export async function makeCoupon(values: Partial<typeof s.coupons.$inferInsert> & { code: string }) {
  const [c] = await db.insert(s.coupons).values({ description: values.code, type: 'PERCENT', value: 10, ...values }).returning();
  return c;
}
