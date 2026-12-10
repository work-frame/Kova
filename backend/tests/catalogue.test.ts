import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { app, closeConnections, makeUser, resetDatabase } from './helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

const get = (path: string) => request(app).get(`/api/v1${path}`).set('X-Forwarded-For', '198.51.100.7');

async function seller(status: 'APPROVED' | 'PENDING' | 'SUSPENDED' = 'APPROVED', name = 'Ikoyi Leather') {
  const owner = await makeUser();
  const [row] = await db.insert(s.sellers).values({
    userId: owner.id, storeName: name, slug: name.toLowerCase().replace(/\s+/g, '-'),
    contactEmail: owner.email, contactPhone: '+234 803 000 0000', businessCity: 'Ikeja', businessState: 'Lagos', status,
  }).returning();
  return row;
}

let catCount = 0;
async function category(slug: string, name = slug) {
  const [row] = await db.insert(s.categories).values({ slug, name, eyebrow: 'Daily', sortOrder: catCount++ }).returning();
  return row;
}

type VariantSpec = { color?: string; size?: string; price: number; compareAt?: number; stock?: number; active?: boolean };
type ProductSpec = {
  sellerId: string; categoryId: string; slug: string; name?: string; subtitle?: string; sku?: string;
  status?: 'ACTIVE' | 'DRAFT' | 'PENDING_REVIEW' | 'ARCHIVED'; rating?: number; reviews?: number;
  featured?: boolean; trending?: boolean; bestSeller?: boolean; createdAt?: Date;
  colors?: { code: string; name: string; hex: string; image?: string }[]; sizes?: { code: string; label: string }[];
  variants: VariantSpec[];
};

/** Insert a product the way the seller portal will: colours, sizes, variants, images. */
async function product(p: ProductSpec) {
  const active = p.variants.filter((v) => v.active !== false);
  const [row] = await db.insert(s.products).values({
    sellerId: p.sellerId, categoryId: p.categoryId, slug: p.slug, sku: p.sku,
    name: p.name ?? p.slug, subtitle: p.subtitle ?? 'A product', description: 'Built in Lagos.',
    status: p.status ?? 'ACTIVE', ratingAvg: p.rating ?? 0, reviewCount: p.reviews ?? 0,
    isFeatured: p.featured ?? false, isTrending: p.trending ?? false, isBestSeller: p.bestSeller ?? false,
    minPriceKobo: active.length ? Math.min(...active.map((v) => v.price * 100)) : 0,
    reviewNote: 'internal note', salesCount: 7,
    ...(p.createdAt ? { createdAt: p.createdAt } : {}),
  }).returning();
  const colorIds = new Map<string, string>();
  for (const [i, c] of (p.colors ?? []).entries()) {
    const [col] = await db.insert(s.productColors).values({ productId: row.id, code: c.code, name: c.name, hex: c.hex, sortOrder: i }).returning();
    colorIds.set(c.code, col.id);
    if (c.image) await db.insert(s.productImages).values({ productId: row.id, colorId: col.id, url: c.image, alt: c.name, sortOrder: i });
  }
  const sizeIds = new Map<string, string>();
  for (const [i, z] of (p.sizes ?? []).entries()) {
    const [sz] = await db.insert(s.productSizes).values({ productId: row.id, code: z.code, label: z.label, sortOrder: i }).returning();
    sizeIds.set(z.code, sz.id);
  }
  await db.insert(s.productImages).values({ productId: row.id, url: `/images/${p.slug}.jpg`, alt: p.slug, sortOrder: 100 });
  await db.insert(s.productVariants).values(p.variants.map((v, i) => ({
    productId: row.id, sku: `${p.slug}-${i}`.toUpperCase(),
    colorId: v.color ? colorIds.get(v.color) : null, sizeId: v.size ? sizeIds.get(v.size) : null,
    priceKobo: v.price * 100, compareAtKobo: v.compareAt ? v.compareAt * 100 : null,
    stock: v.stock ?? 5, isActive: v.active ?? true,
  })));
  return row;
}

async function catalogue() {
  const shop = await seller();
  const carry = await category('modular-carry', 'Modular Carry');
  const desk = await category('desk-instruments', 'Desk Instruments');
  const base = { sellerId: shop.id };
  const pack = await product({
    ...base, categoryId: carry.id, slug: 'monolith-pack', name: 'Monolith Commuter Pack', sku: 'KV-CR-01',
    rating: 4.9, reviews: 142, featured: true, trending: true, createdAt: new Date('2026-09-01'),
    colors: [{ code: 'obsidian', name: 'Obsidian', hex: '#181817', image: '/images/pack-obsidian.jpg' }, { code: 'sand', name: 'Sand', hex: '#c8b89a' }],
    sizes: [{ code: '20l', label: '20L' }, { code: '26l', label: '26L' }],
    variants: [
      { color: 'obsidian', size: '20l', price: 370000, compareAt: 420000, stock: 40 },
      { color: 'obsidian', size: '26l', price: 395000, stock: 3 },
      { color: 'sand', size: '20l', price: 370000, stock: 0 },
      { color: 'sand', size: '26l', price: 999, active: false },
    ],
  });
  const sling = await product({
    ...base, categoryId: carry.id, slug: 'axis-sling', name: 'Axis Sling 100%', rating: 4.5, reviews: 20,
    bestSeller: true, createdAt: new Date('2026-10-01'),
    colors: [{ code: 'sand', name: 'Sand', hex: '#c8b89a' }], variants: [{ color: 'sand', price: 85000, stock: 0 }],
  });
  const pen = await product({
    ...base, categoryId: desk.id, slug: 'datum-pen', name: 'Datum Pen', rating: 4.1, reviews: 8,
    createdAt: new Date('2026-11-01'),
    colors: [{ code: 'graphite', name: 'Graphite', hex: '#333333' }], variants: [{ color: 'graphite', price: 45000 }],
  });
  return { shop, carry, desk, pack, sling, pen };
}

describe('visibility', () => {
  it('shows only ACTIVE products from APPROVED stores that have something to buy', async () => {
    const { shop, carry } = await catalogue();
    const pending = await seller('PENDING', 'New Store');
    const suspended = await seller('SUSPENDED', 'Banned Store');
    await product({ sellerId: shop.id, categoryId: carry.id, slug: 'draft-bag', status: 'DRAFT', variants: [{ price: 1000 }] });
    await product({ sellerId: shop.id, categoryId: carry.id, slug: 'review-bag', status: 'PENDING_REVIEW', variants: [{ price: 1000 }] });
    await product({ sellerId: shop.id, categoryId: carry.id, slug: 'old-bag', status: 'ARCHIVED', variants: [{ price: 1000 }] });
    await product({ sellerId: shop.id, categoryId: carry.id, slug: 'no-variants', variants: [{ price: 1000, active: false }] });
    await product({ sellerId: pending.id, categoryId: carry.id, slug: 'pending-store-bag', variants: [{ price: 1000 }] });
    await product({ sellerId: suspended.id, categoryId: carry.id, slug: 'suspended-store-bag', variants: [{ price: 1000 }] });

    const res = await get('/products?pageSize=48');
    expect(res.status).toBe(200);
    expect(res.body.data.items.map((p: { slug: string }) => p.slug).sort()).toEqual(['axis-sling', 'datum-pen', 'monolith-pack']);
    expect(res.body.data.total).toBe(3);

    for (const slug of ['draft-bag', 'review-bag', 'old-bag', 'no-variants', 'pending-store-bag', 'suspended-store-bag', 'does-not-exist']) {
      const one = await get(`/products/${slug}`);
      expect(one.status, slug).toBe(404);
      expect(one.body.code).toBe('PRODUCT_NOT_FOUND');
    }
  });

  it('hides every product of a store the moment it is suspended', async () => {
    const { shop } = await catalogue();
    await db.update(s.sellers).set({ status: 'SUSPENDED' }).where(eq(s.sellers.id, shop.id));
    expect((await get('/products')).body.data.total).toBe(0);
    expect((await get('/products/monolith-pack')).status).toBe(404);
  });

  it('counts only visible products per category', async () => {
    const { shop, carry } = await catalogue();
    await product({ sellerId: shop.id, categoryId: carry.id, slug: 'draft-bag', status: 'DRAFT', variants: [{ price: 1000 }] });
    const res = await get('/categories');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      expect.objectContaining({ slug: 'modular-carry', name: 'Modular Carry', eyebrow: 'Daily', productCount: 2 }),
      expect.objectContaining({ slug: 'desk-instruments', productCount: 1 }),
    ]);
  });
});

describe('product detail', () => {
  it('returns the frontend Product shape with naira prices and colour codes', async () => {
    await catalogue();
    const res = await get('/products/monolith-pack');
    expect(res.status).toBe(200);
    const p = res.body.data;
    expect(p).toMatchObject({
      slug: 'monolith-pack', sku: 'KV-CR-01', name: 'Monolith Commuter Pack', category: 'modular-carry',
      categoryName: 'Modular Carry', seller: { name: 'Ikoyi Leather', slug: 'ikoyi-leather' },
      price: 370000, compareAtPrice: 420000, rating: 4.9, reviewCount: 142, isFeatured: true, isTrending: true,
      colors: [
        { id: 'obsidian', name: 'Obsidian', hex: '#181817', image: '/images/pack-obsidian.jpg' },
        { id: 'sand', name: 'Sand', hex: '#c8b89a' },
      ],
      sizes: [{ id: '20l', label: '20L' }, { id: '26l', label: '26L' }],
    });
    expect(p.images).toEqual(['/images/pack-obsidian.jpg', '/images/monolith-pack.jpg']);
    expect(p.variants[0]).toMatchObject({ colorId: 'obsidian', sizeId: '20l', price: 370000, compareAtPrice: 420000 });
  });

  it('hides inactive variants, caps public stock at 10 and marks sold-out variants', async () => {
    await catalogue();
    const { variants } = (await get('/products/monolith-pack')).body.data;
    expect(variants).toHaveLength(3); // the inactive ₦999 variant is not offered
    expect(variants.map((v: { price: number }) => v.price)).not.toContain(999);
    const bySize = (c: string, z: string) => variants.find((v: { colorId: string; sizeId: string }) => v.colorId === c && v.sizeId === z);
    expect(bySize('obsidian', '20l')).toMatchObject({ stock: 10, inStock: true }); // real stock 40
    expect(bySize('obsidian', '26l')).toMatchObject({ stock: 3, inStock: true });
    expect(bySize('sand', '20l')).toMatchObject({ stock: 0, inStock: false });
  });

  it('never exposes internal fields', async () => {
    await catalogue();
    const body = JSON.stringify((await get('/products/monolith-pack')).body);
    for (const field of ['reviewNote', 'internal note', 'salesCount', 'sellerId', 'categoryId', 'minPriceKobo', 'priceKobo', 'status', 'commissionBps', 'contactEmail']) {
      expect(body, field).not.toContain(field);
    }
  });

  it('rejects malformed slugs', async () => {
    expect((await get('/products/..%2Fadmin')).status).toBe(422);
    expect((await get(`/products/${'a'.repeat(200)}`)).status).toBe(422);
  });
});

describe('filters, search and sorting', () => {
  const slugs = (res: request.Response) => res.body.data.items.map((p: { slug: string }) => p.slug);

  it('filters by category', async () => {
    await catalogue();
    expect(slugs(await get('/products?category=desk-instruments'))).toEqual(['datum-pen']);
    expect((await get('/products?category=all')).body.data.total).toBe(3);
    expect((await get('/products?category=unknown')).body.data.total).toBe(0);
  });

  it('searches name, subtitle, model code and category, case-insensitively', async () => {
    await catalogue();
    expect(slugs(await get('/products?search=MONOLITH'))).toEqual(['monolith-pack']);
    expect(slugs(await get('/products?search=kv-cr-01'))).toEqual(['monolith-pack']);
    expect(slugs(await get('/products?search=desk'))).toEqual(['datum-pen']);
  });

  it('treats % and _ in search as plain text, not wildcards', async () => {
    await catalogue();
    expect(slugs(await get(`/products?search=${encodeURIComponent('100%')}`))).toEqual(['axis-sling']);
    expect((await get(`/products?search=${encodeURIComponent('%')}`)).body.data.total).toBe(1);
    expect((await get('/products?search=_')).body.data.total).toBe(0);
  });

  it('filters by price in naira, colours, stock and rating', async () => {
    await catalogue();
    expect(slugs(await get('/products?minPrice=50000&maxPrice=100000'))).toEqual(['axis-sling']);
    expect(slugs(await get('/products?colors=graphite,obsidian&sort=price-asc'))).toEqual(['datum-pen', 'monolith-pack']);
    expect(slugs(await get('/products?colors=sand&colors=graphite&sort=price-asc'))).toEqual(['datum-pen', 'axis-sling', 'monolith-pack']);
    expect(slugs(await get('/products?inStockOnly=true&sort=price-asc'))).toEqual(['datum-pen', 'monolith-pack']);
    expect(slugs(await get('/products?minRating=4.5&sort=rating-desc'))).toEqual(['monolith-pack', 'axis-sling']);
  });

  it('sorts by price, newest and rating', async () => {
    await catalogue();
    expect(slugs(await get('/products?sort=price-asc'))).toEqual(['datum-pen', 'axis-sling', 'monolith-pack']);
    expect(slugs(await get('/products?sort=price-desc'))).toEqual(['monolith-pack', 'axis-sling', 'datum-pen']);
    expect(slugs(await get('/products?sort=newest'))).toEqual(['datum-pen', 'axis-sling', 'monolith-pack']);
    expect(slugs(await get('/products?sort=rating-desc'))).toEqual(['monolith-pack', 'axis-sling', 'datum-pen']);
    expect(slugs(await get('/products'))[0]).toBe('monolith-pack'); // featured first by default
  });

  it('paginates without repeating or skipping products', async () => {
    const { shop, carry } = await catalogue();
    for (let i = 0; i < 9; i++) {
      await product({ sellerId: shop.id, categoryId: carry.id, slug: `tote-${i}`, variants: [{ price: 20000 }] });
    }
    const seen: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const res = await get(`/products?pageSize=5&page=${page}&sort=price-asc`);
      expect(res.body.data).toMatchObject({ total: 12, page, pageSize: 5, totalPages: 3 });
      seen.push(...slugs(res));
    }
    expect(seen).toHaveLength(12);
    expect(new Set(seen).size).toBe(12);
    expect((await get('/products?pageSize=5&page=99')).body.data.page).toBe(3); // clamps to the last page
  });

  it('rejects invalid filters with field errors', async () => {
    await catalogue();
    const cases = ['sort=cheapest', 'pageSize=500', 'page=0', 'minPrice=-5', 'minRating=6', 'minPrice=900&maxPrice=100', 'inStockOnly=maybe', 'colors=%3Cscript%3E', 'category=DROP%20TABLE'];
    for (const qs of cases) {
      const res = await get(`/products?${qs}`);
      expect(res.status, qs).toBe(422);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    }
  });

  it('ignores unknown query parameters', async () => {
    await catalogue();
    expect((await get('/products?utm_source=x&_=123')).status).toBe(200);
  });

  it('lists filter options from visible products only', async () => {
    const { shop, carry } = await catalogue();
    await product({ sellerId: shop.id, categoryId: carry.id, slug: 'draft-bag', status: 'DRAFT',
      colors: [{ code: 'crimson', name: 'Crimson', hex: '#990000' }], variants: [{ color: 'crimson', price: 1 }] });
    const res = await get('/products/filters');
    expect(res.status).toBe(200);
    expect(res.body.data.colors).toEqual([
      { id: 'graphite', name: 'Graphite', hex: '#333333', productCount: 1 },
      { id: 'obsidian', name: 'Obsidian', hex: '#181817', productCount: 1 },
      { id: 'sand', name: 'Sand', hex: '#c8b89a', productCount: 2 },
    ]);
    expect(res.body.data.priceRange).toEqual({ min: 45000, max: 370000 });
  });
});

describe('related products and home', () => {
  it('puts same-category products first and never the product itself', async () => {
    await catalogue();
    const res = await get('/products/monolith-pack/related?limit=4');
    expect(res.status).toBe(200);
    expect(res.body.data.map((p: { slug: string }) => p.slug)).toEqual(['axis-sling', 'datum-pen']);
    expect((await get('/products/draft-thing/related')).status).toBe(404);
  });

  it('returns featured, trending and best sellers', async () => {
    await catalogue();
    const res = await get('/home');
    const names = (k: string) => res.body.data[k].map((p: { slug: string }) => p.slug);
    expect(names('featured')).toEqual(['monolith-pack']);
    expect(names('trending')).toEqual(['monolith-pack']);
    expect(names('bestSellers')).toContain('axis-sling');
  });
});

describe('reviews', () => {
  it('lists visible reviews with a masked author name and city', async () => {
    const { pack } = await catalogue();
    const ada = await makeUser({ firstName: 'Adaeze', lastName: 'Okafor' });
    const tunde = await makeUser({ firstName: 'Tunde', lastName: 'Bello' });
    await db.insert(s.addresses).values({ userId: ada.id, firstName: 'Adaeze', lastName: 'Okafor', phone: '+234 803 000 0001',
      addressLine1: '1 Allen Avenue', city: 'Ikeja', state: 'Lagos', country: 'Nigeria', isDefault: true });
    await db.insert(s.reviews).values([
      { productId: pack.id, userId: ada.id, rating: 5, title: 'Solid', body: 'Survived Danfo season.', isVerified: true, helpfulCount: 3 },
      { productId: pack.id, userId: tunde.id, rating: 1, title: 'Spam', body: 'Buy followers here', isHidden: true },
    ]);
    const res = await get('/products/monolith-pack/reviews');
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(1);
    expect(res.body.data.items[0]).toMatchObject({
      author: 'Adaeze O.', location: 'Ikeja, Lagos', verifiedPurchase: true, rating: 5, title: 'Solid', helpfulCount: 3,
    });
    expect(JSON.stringify(res.body)).not.toContain(ada.email);
    expect(JSON.stringify(res.body)).not.toContain('Okafor');
  });
});

describe('browse rate limit', () => {
  it('allows 120 catalogue requests a minute per IP, then answers 429 with a retry time', async () => {
    await category('modular-carry');
    for (let i = 0; i < 120; i++) expect((await get('/categories')).status).toBe(200);
    const res = await get('/categories');
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // A different visitor is unaffected
    expect((await request(app).get('/api/v1/categories').set('X-Forwarded-For', '198.51.100.8')).status).toBe(200);
  });
});
