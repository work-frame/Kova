/**
 * Development seed: loads the current KOVA catalogue (exported from the frontend mocks),
 * the first-party store "KOVA Studio", an admin, a demo buyer, delivery rates and coupons.
 * Safe to run repeatedly: existing records (matched by unique keys) are left alone.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import argon2 from 'argon2';
import { count, eq, sql } from 'drizzle-orm';
import { db, pool } from './client.js';
import * as s from './schema.js';

const here = dirname(fileURLToPath(import.meta.url));

type SeedColor = { id: string; name: string; hex: string; image?: string };
type SeedSize = { id: string; label: string; detail?: string };
type SeedVariant = {
  sku: string; colorId?: string; sizeId?: string;
  price: number; compareAtPrice?: number; stock: number; inStock: boolean;
};
type SeedProduct = {
  slug: string; sku?: string; isTrending?: boolean; isBestSeller?: boolean; createdAt?: string; name: string; subtitle: string; category: string; badge?: string;
  rating: number; reviewCount: number; description: string; editorialNote?: string;
  materials: string[]; careInstructions: string[]; specifications: { label: string; value: string }[];
  images: string[]; colors: SeedColor[]; sizes?: SeedSize[]; variants: SeedVariant[]; isFeatured?: boolean;
};
type SeedCategory = { slug: string; name: string; eyebrow?: string; description: string; image: string };

const catalogue = JSON.parse(readFileSync(join(here, 'seed-data/catalogue.json'), 'utf8')) as {
  categories: SeedCategory[];
  products: SeedProduct[];
};

const kobo = (naira: number) => Math.round(naira * 100);

async function ensureUser(
  email: string,
  data: { firstName: string; lastName: string; role?: 'ADMIN' | 'CUSTOMER'; phone?: string },
  password: string,
) {
  const [existing] = await db.select().from(s.users).where(eq(s.users.email, email));
  if (existing) return existing;
  const [created] = await db
    .insert(s.users)
    .values({
      email,
      passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
      firstName: data.firstName,
      lastName: data.lastName,
      phone: data.phone,
      role: data.role ?? 'CUSTOMER',
      emailVerifiedAt: new Date(),
    })
    .returning();
  return created;
}

async function main() {
  const devPassword = process.env.SEED_ADMIN_PASSWORD || 'admin-dev-password';

  const admin = await ensureUser(process.env.SEED_ADMIN_EMAIL || 'admin@kova.ng',
    { firstName: 'KOVA', lastName: 'Admin', role: 'ADMIN' }, devPassword);
  const studioOwner = await ensureUser('studio@kova.ng',
    { firstName: 'KOVA', lastName: 'Studio', phone: '+234 803 555 0100' }, devPassword);
  await ensureUser('adaeze.okafor@kova-demo.ng',
    { firstName: 'Adaeze', lastName: 'Okafor', phone: '+234 803 555 0142' }, 'demo-buyer-password');

  // First-party store, with its OWNER member and quota guard in the same transaction (the database checks at commit
  // that every store has exactly one owner member; docs/seller-portal.md section 5.3a)
  let [studio] = await db.select().from(s.sellers).where(eq(s.sellers.slug, 'kova-studio'));
  if (!studio) {
    studio = await db.transaction(async (tx) => {
      const [store] = await tx
        .insert(s.sellers)
        .values({
          userId: studioOwner.id,
          storeName: 'KOVA Studio',
          slug: 'kova-studio',
          description: 'Precision objects for daily motion. Designed in Lagos.',
          contactEmail: 'studio@kova.ng',
          contactPhone: '+234 803 555 0100',
          businessCity: 'Lekki',
          businessState: 'Lagos',
          commissionBps: 0, // first-party store pays no commission
          status: 'APPROVED',
          approvedAt: new Date(),
          skuPrefix: 'KV', // reserved for KOVA Studio (section 7.4)
        })
        .returning();
      await tx.insert(s.sellerMembers).values({ sellerId: store.id, userId: studioOwner.id, role: 'OWNER' });
      await tx.insert(s.sellerQuotaGuards).values({ sellerId: store.id });
      return store;
    });
  }

  // Categories
  await db
    .insert(s.categories)
    .values(catalogue.categories.map((c, i) => ({
      slug: c.slug, name: c.name, eyebrow: c.eyebrow, description: c.description, imageUrl: c.image, sortOrder: i,
    })))
    .onConflictDoUpdate({ target: s.categories.slug, set: { eyebrow: sql`excluded.eyebrow` } });
  const categoryRows = await db.select().from(s.categories);
  const categoryId = new Map(categoryRows.map((c) => [c.slug, c.id]));

  // Products (each in its own transaction)
  let created = 0;
  for (const p of catalogue.products) {
    const merch = {
      sku: p.sku, isTrending: Boolean(p.isTrending), isBestSeller: Boolean(p.isBestSeller),
      ...(p.createdAt ? { createdAt: new Date(p.createdAt) } : {}),
    };
    const [exists] = await db.select({ id: s.products.id }).from(s.products).where(eq(s.products.slug, p.slug));
    if (exists) {
      // Fill fields added after the first seed (model code, merchandising flags)
      await db.update(s.products).set(merch).where(eq(s.products.id, exists.id));
      continue;
    }
    const catId = categoryId.get(p.category);
    if (!catId) throw new Error(`Unknown category ${p.category} for ${p.slug}`);

    await db.transaction(async (tx) => {
      const [product] = await tx
        .insert(s.products)
        .values({
          sellerId: studio.id,
          categoryId: catId,
          slug: p.slug,
          ...merch,
          name: p.name,
          subtitle: p.subtitle,
          description: p.description,
          editorialNote: p.editorialNote,
          badge: p.badge,
          materials: p.materials,
          careInstructions: p.careInstructions,
          specifications: p.specifications,
          status: 'ACTIVE',
          isFeatured: Boolean(p.isFeatured),
          ratingAvg: p.rating,
          reviewCount: p.reviewCount,
          minPriceKobo: Math.min(...p.variants.map((v) => kobo(v.price))),
        })
        .returning();

      const colorIds = new Map<string, string>();
      for (const [i, c] of p.colors.entries()) {
        const [color] = await tx
          .insert(s.productColors)
          .values({ productId: product.id, code: c.id, name: c.name, hex: c.hex, sortOrder: i })
          .returning();
        colorIds.set(c.id, color.id);
        if (c.image) {
          await tx.insert(s.productImages).values({
            productId: product.id, colorId: color.id, url: c.image, alt: `${p.name} in ${c.name}`, sortOrder: i,
          });
        }
      }

      const sizeIds = new Map<string, string>();
      for (const [i, sz] of (p.sizes ?? []).entries()) {
        const [size] = await tx
          .insert(s.productSizes)
          .values({ productId: product.id, code: sz.id, label: sz.label, detail: sz.detail, sortOrder: i })
          .returning();
        sizeIds.set(sz.id, size.id);
      }

      for (const [i, url] of p.images.entries()) {
        if (p.colors.some((c) => c.image === url)) continue; // already stored as a colour photo
        await tx.insert(s.productImages).values({ productId: product.id, url, alt: p.name, sortOrder: 100 + i });
      }

      const variants = await tx.insert(s.productVariants).values(
        p.variants.map((v) => ({
          productId: product.id,
          colorId: v.colorId ? colorIds.get(v.colorId) : null,
          sizeId: v.sizeId ? sizeIds.get(v.sizeId) : null,
          sku: v.sku,
          priceKobo: kobo(v.price),
          compareAtKobo: v.compareAtPrice ? kobo(v.compareAtPrice) : null,
          stock: v.inStock ? v.stock : 0,
        })),
      ).returning();
      // Opening stock goes into the ledger too, so its sum equals stock from the start (section 7.3a)
      const opening = variants.filter((v) => v.stock > 0)
        .map((v) => ({ variantId: v.id, sellerId: studio.id, delta: v.stock, stockAfter: v.stock, reason: 'OPENING' as const }));
      if (opening.length) await tx.insert(s.inventoryMovements).values(opening);
    });
    created++;
  }

  // Delivery rates (placeholders until courier contracts are signed)
  await db
    .insert(s.shippingRates)
    .values([
      { code: 'standard', name: 'Standard Delivery', carrierLabel: 'Nationwide courier, insured', etaLabel: '3-5 business days', zone: 'DOMESTIC', priceKobo: kobo(5000), freeOverKobo: kobo(350000), sortOrder: 0 },
      { code: 'express', name: 'Express Delivery', carrierLabel: 'Express courier, major cities', etaLabel: '1-2 business days', zone: 'DOMESTIC', priceKobo: kobo(12000), sortOrder: 1 },
      { code: 'priority', name: 'Same-Day Lagos', carrierLabel: 'KOVA dispatch rider, Lagos only', etaLabel: 'Same day if ordered by 12 noon', zone: 'DOMESTIC', priceKobo: kobo(15000), allowedStates: ['Lagos'], sortOrder: 2 },
      { code: 'international', name: 'International Express', carrierLabel: 'Worldwide express courier, tracked', etaLabel: '5-10 business days', zone: 'INTERNATIONAL', priceKobo: kobo(95000), sortOrder: 3 },
    ])
    .onConflictDoNothing({ target: s.shippingRates.code });

  await db
    .insert(s.coupons)
    .values([
      { code: 'KOVA10', description: '10% Studio Welcome Allowance', type: 'PERCENT', value: 10 },
      { code: 'STUDIO15', description: '15% Trade & Architect Member Discount', type: 'PERCENT', value: 15 },
    ])
    .onConflictDoNothing({ target: s.coupons.code });

  const [[{ products }], [{ variants }]] = await Promise.all([
    db.select({ products: count() }).from(s.products),
    db.select({ variants: count() }).from(s.productVariants),
  ]);
  console.log(`Seed done: admin=${admin.email}, store=${studio.storeName}, products=${products} (+${created} new), variants=${variants}`);
}

try {
  await main();
} finally {
  await pool.end();
}
