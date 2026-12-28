/** Seller products (seller portal 6.3, 7.2, 7.4; gates S1 and S4): what each request does, stores and records. */
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/client.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { numberedSlug, productSlugBase, productSlugCandidates } from '../src/modules/seller/names.js';
import { STORE_QUOTAS } from '../src/modules/seller/quotas.js';
import { createSellerRouter } from '../src/modules/seller/seller.routes.js';
import * as products from '../src/modules/seller/products.service.js';
import * as parts from '../src/modules/seller/catalog-parts.service.js';
import * as variants from '../src/modules/seller/variants.service.js';
import { updateStore } from '../src/modules/seller/seller.service.js';
import * as review from '../src/modules/admin/products.service.js';
import { findMembership } from '../src/modules/seller/store-context.js';
import type { PolicyConfig } from '../src/config/sellerPolicy.js';
import { makeCategory, makeRates } from './fixtures.js';
import { closeConnections, resetDatabase } from './helpers.js';
import {
  adminUser, api, applicant, auditRows, BOTH_REVIEW_PATHS, clearLimit, customer, IMG, member, OPEN_CONFIG, outboxRows, PATH, productIn, productRow, setStore,
  shop, snapshot, storeRow, variantRow,
} from './seller-helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

type H = Record<string, string>;
const V = '/api/v1/seller/variants';
const post = (h: H, path: string, body?: object) => api().post(`${PATH}${path}`).set(h).send(body);
const patch = (h: H, path: string, body: object) => api().patch(`${PATH}${path}`).set(h).send(body);
const del = (h: H, path: string) => api().delete(`${PATH}${path}`).set(h);
const patchVariant = (h: H, id: string, body: object) => api().patch(`${V}/${id}`).set(h).send(body);
const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const lastAudit = async (sellerId: string) => (await auditRows(sellerId)).at(-1)!;

async function refused(send: () => PromiseLike<{ status: number; body: { code?: string } }>, expected: [number, string]) {
  const before = await snapshot();
  const res = await send();
  expect(code(res), JSON.stringify(res.body).slice(0, 300)).toEqual(expected);
  expect(await snapshot()).toEqual(before);
  return res;
}

describe('create', () => {
  it('a draft needs only a category and a name (Q2); everything else gets an empty value', async () => {
    const s = await shop();
    const cat = await makeCategory();
    const res = await post(s.h, '', { categoryId: cat.id, name: '  Ankara Tote  ' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: 'Ankara Tote', slug: 'ankara-tote', status: 'DRAFT', subtitle: '', description: '', sku: null, materials: [],
      careInstructions: [], specifications: [], minPriceKobo: 0, notVisible: 'NO_ACTIVE_VARIANT', colors: [], sizes: [], images: [], variants: [], category: { id: cat.id } });
    expect((await productRow(res.body.data.id)).seller_id).toBe(s.sellerId);
    expect(await lastAudit(s.sellerId)).toMatchObject({ type: 'product_created', userId: s.user.id, meta: { productId: res.body.data.id, slug: 'ankara-tote' } });
  });

  it('refuses a missing category, a category that does not exist, a foreign SKU prefix, and text over each cap', async () => {
    const s = await shop();
    const cat = await makeCategory();
    const ok = { categoryId: cat.id, name: 'Tote' };
    for (const bad of [
      { name: 'Tote' }, { ...ok, categoryId: randomUUID() }, { ...ok, name: '' }, { ...ok, name: 'x'.repeat(121) }, { ...ok, subtitle: 'x'.repeat(161) },
      { ...ok, description: 'x'.repeat(5_001) }, { ...ok, sku: 'KV-1' }, { ...ok, sku: s.prefix }, { ...ok, sku: `${s.prefix}1-A` }, { ...ok, sku: `${s.prefix}-` },
      { ...ok, sku: `${s.prefix}-A B` }, { ...ok, name: 'Bag\nBcc: x' }, { ...ok, description: 'a\u0000b' }, { ...ok, specifications: [{ label: 'Size', value: 'L', x: 1 }] },
    ]) await refused(() => post(s.h, '', bad), [422, 'VALIDATION_FAILED']);
    const max = await post(s.h, '', { ...ok, name: 'n'.repeat(120), subtitle: 's'.repeat(160), description: 'd'.repeat(5_000), sku: `${s.prefix.toLowerCase()}-tote-1` });
    expect(max.status).toBe(201);
    expect(max.body.data.sku).toBe(`${s.prefix}-TOTE-1`);
  });

  it('long text: line breaks and tabs are kept; every other control character is refused, in products and in the store profile', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId, 'ACTIVE');
    const profile = (description: string) => api().patch('/api/v1/seller/store').set(s.h).send({ description });
    const good = 'Handwoven in \u1eb8\u0300k\u1ecd\u0301.\n\n\tCare:\r\nwipe with a dry cloth. \u20a65,000 off';
    expect((await patch(s.h, `/${f.id}`, { description: good })).body.data.description).toBe(good);
    expect((await profile(good)).body.data.description).toBe(good);
    // C0 (NUL, BEL, VT, ESC, US), DEL, and the C1 range at both ends and inside (NEL, CSI)
    for (const c of ['\u0000', '\u0007', '\u000b', '\u001b', '\u001f', '\u007f', '\u0080', '\u0085', '\u009b', '\u009f']) {
      const bad = `Handwoven in${c}Iseyin, Oyo State.`;
      await refused(() => post(s.h, '', { categoryId: f.categoryId, name: 'Tote', description: bad }), [422, 'VALIDATION_FAILED']);
      await refused(() => patch(s.h, `/${f.id}`, { description: bad }), [422, 'VALIDATION_FAILED']);
      await refused(() => patch(s.h, `/${f.id}`, { name: `Tote${c}Bag` }), [422, 'VALIDATION_FAILED']);
      await refused(() => profile(bad), [422, 'VALIDATION_FAILED']);
    }
  });

  it('refuses every field a seller may not set, at create and at edit (5.1 rule 6)', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    const now = new Date().toISOString();
    const forbidden = { badge: 'New', editorialNote: 'x', sellerId: s.sellerId, status: 'ACTIVE', reviewNote: 'x', submittedAt: now, reviewedAt: now, reviewedBy: s.user.id,
      isFeatured: true, isTrending: true, isBestSeller: true, ratingAvg: 5, reviewCount: 9, salesCount: 9, minPriceKobo: 1, stock: 5, slug: 'mine', createdAt: now, updatedAt: now, id: randomUUID() };
    for (const [k, v] of Object.entries(forbidden)) {
      await refused(() => post(s.h, '', { categoryId: f.categoryId, name: 'Tote', [k]: v }), [422, 'VALIDATION_FAILED']);
      await refused(() => patch(s.h, `/${f.id}`, { name: 'Changed', [k]: v }), [422, 'VALIDATION_FAILED']);
      await clearLimit('*');
    }
    for (const extra of [{ stock: 5 }, { productId: f.id }, { colorId: null }]) await refused(() => patchVariant(s.h, f.variantId, { priceKobo: 100, ...extra }), [422, 'VALIDATION_FAILED']);
    await refused(() => post(s.h, `/${f.id}/variants`, { sku: `${s.prefix}-Q`, priceKobo: 100, stock: 5 }), [422, 'VALIDATION_FAILED']);
    for (const extra of [{ storeName: 'X' }, { slug: 'x' }, { skuPrefix: 'ZZ' }, { status: 'APPROVED' }, { commissionBps: 0 }]) {
      await refused(() => api().patch('/api/v1/seller/store').set(s.h).send({ contactPhone: '+234 803 111 1111', ...extra }), [422, 'VALIDATION_FAILED']);
    }
  });
});

describe('slugs (7.4)', () => {
  it('pure rules', () => {
    expect(productSlugBase('Bólá & Co. Bag')).toBe('bo-la-co-bag');
    expect(productSlugBase('★★★')).toBe('product');
    expect(productSlugBase('x'.repeat(120))).toHaveLength(60);
    expect(numberedSlug('x'.repeat(60), 12)).toBe(`${'x'.repeat(57)}-12`);
    expect(numberedSlug(`${'x'.repeat(57)}-yy`, 2)).toBe(`${'x'.repeat(57)}-2`); // no double hyphen
    expect(productSlugCandidates('bag', 1, 3)).toEqual(['bag', 'bag-2', 'bag-3']);
    expect(productSlugCandidates('filters', 1, 3)).toEqual(['filters-2', 'filters-3']);
  });
  it('the lowest free number, across stores, filling gaps, within 60 characters, past the first 50; the slug never changes on rename', async () => {
    const a = await shop();
    const b = await shop();
    const cat = await makeCategory();
    const make = async (h: H, name: string) => (await post(h, '', { categoryId: cat.id, name })).body.data as { id: string; slug: string };
    const first = await make(a.h, 'Tote');
    expect(first.slug).toBe('tote');
    const second = await make(b.h, 'TOTE!');
    expect([second.slug, (await make(a.h, 'Tote')).slug]).toEqual(['tote-2', 'tote-3']);
    await pool.query(`UPDATE products SET slug = 'moved' WHERE id = $1`, [second.id]);
    expect((await make(a.h, 'Tote')).slug).toBe('tote-2');
    expect([(await make(a.h, 'y'.repeat(120))).slug, (await make(a.h, 'y'.repeat(120))).slug]).toEqual(['y'.repeat(60), `${'y'.repeat(58)}-2`]);
    expect([(await make(a.h, 'Filters')).slug, (await make(a.h, '!!!')).slug]).toEqual(['filters-2', 'product']);
    await pool.query(`INSERT INTO products (seller_id, category_id, slug, name, subtitle, description)
      SELECT $1, $2, CASE WHEN n = 1 THEN 'hat' ELSE 'hat-' || n END, 'Hat', '', '' FROM generate_series(1, 73) n`, [a.sellerId, cat.id]);
    expect((await make(a.h, 'Hat')).slug).toBe('hat-74');
    expect((await patch(a.h, `/${first.id}`, { name: 'Renamed' })).body.data).toMatchObject({ name: 'Renamed', slug: 'tote' });
  });
});

describe('product status, by operation (store APPROVED, caller OWNER)', () => {
  const STATUSES = ['DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'ARCHIVED'];
  type F = Awaited<ReturnType<typeof productIn>>;
  /** Hand-typed from 6.3 of the plan, with M1-B and M2-A. A status that is missing must answer 409. */
  const OPS: { name: string; allowed: Record<string, string>; send: (h: H, f: F) => PromiseLike<{ status: number; body: { code?: string; data?: { status: string } } }> }[] = (() => {
    const same = (...s: string[]) => Object.fromEntries(s.map((x) => [x, x]));
    const editable = same('DRAFT', 'ACTIVE', 'REJECTED');
    return [
      { name: 'edit content', allowed: editable, send: (h, f) => patch(h, `/${f.id}`, { subtitle: 'Another' }) },
      { name: 'edit the model SKU', allowed: same('DRAFT', 'REJECTED'), send: (h, f) => patch(h, `/${f.id}`, { sku: `${f.prefix}-NEW` }) },
      { name: 'edit a variant SKU', allowed: same('DRAFT', 'REJECTED'), send: (h, f) => patchVariant(h, f.variantId, { sku: `${f.prefix}-NEW` }) },
      { name: 'add an image', allowed: editable, send: (h, f) => post(h, `/${f.id}/images`, { url: `${IMG}/n.png`, alt: 'n' }) },
      { name: 'edit an image', allowed: editable, send: (h, f) => patch(h, `/${f.id}/images/${f.imageId}`, { alt: 'n' }) },
      { name: 'delete an image', allowed: editable, send: (h, f) => del(h, `/${f.id}/images/${f.imageId}`) },
      { name: 'add a colour', allowed: editable, send: (h, f) => post(h, `/${f.id}/colors`, { code: 'n', name: 'N', hex: '#000000' }) },
      { name: 'edit a colour', allowed: editable, send: (h, f) => patch(h, `/${f.id}/colors/${f.colorId}`, { name: 'N' }) },
      { name: 'delete a colour', allowed: editable, send: (h, f) => del(h, `/${f.id}/colors/${f.spareColorId}`) },
      { name: 'add a size', allowed: editable, send: (h, f) => post(h, `/${f.id}/sizes`, { code: 'n', label: 'N' }) },
      { name: 'edit a size', allowed: editable, send: (h, f) => patch(h, `/${f.id}/sizes/${f.sizeId}`, { label: 'N' }) },
      { name: 'delete a size', allowed: editable, send: (h, f) => del(h, `/${f.id}/sizes/${f.spareSizeId}`) },
      { name: 'create a variant', allowed: editable, send: (h, f) => post(h, `/${f.id}/variants`, { sku: `${f.prefix}-NV`, priceKobo: 100 }) },
      { name: 'change a price', allowed: editable, send: (h, f) => patchVariant(h, f.variantId, { priceKobo: 3_100_000 }) },
      { name: 'switch a variant off', allowed: editable, send: (h, f) => patchVariant(h, f.variantId, { isActive: false }) },
      { name: 'submit', allowed: { DRAFT: 'PENDING_REVIEW', REJECTED: 'PENDING_REVIEW' }, send: (h, f) => post(h, `/${f.id}/submit`) },
      { name: 'withdraw', allowed: { PENDING_REVIEW: 'DRAFT' }, send: (h, f) => post(h, `/${f.id}/withdraw`) },
      { name: 'archive', allowed: { DRAFT: 'ARCHIVED', REJECTED: 'ARCHIVED', ACTIVE: 'ARCHIVED' }, send: (h, f) => post(h, `/${f.id}/archive`) },
      { name: 'restore', allowed: { ARCHIVED: 'PENDING_REVIEW' }, send: (h, f) => post(h, `/${f.id}/restore`) },
    ];
  })();
  it.each(OPS)('$name', async (op) => {
    const s = await shop();
    for (const status of STATUSES) {
      const f = await productIn(s.sellerId, status);
      if (op.allowed[status]) {
        const res = await op.send(s.h, f);
        expect([Math.floor(res.status / 100), res.body.data?.status], `${op.name} on ${status}: ${JSON.stringify(res.body).slice(0, 200)}`).toEqual([2, op.allowed[status]]);
        await pool.query('UPDATE products SET sku = NULL WHERE id = $1', [f.id]); // free the SKUs for the next round
        await pool.query(`UPDATE product_variants SET sku = 'X-' || id WHERE product_id = $1`, [f.id]);
      } else await refused(() => op.send(s.h, f), [409, 'PRODUCT_STATUS_NOT_ALLOWED']);
      expect((await api().get(`${PATH}/${f.id}`).set(s.h)).status).toBe(200); // reading works in every status
    }
  });
});

describe('submit, review and restore', () => {
  it('each missing part alone stops submit, and is named', async () => {
    const s = await shop();
    const breaks: [string, string][] = [
      ['SUBTITLE', `UPDATE products SET subtitle = ' ' WHERE id = $1`], ['DESCRIPTION', `UPDATE products SET description = '' WHERE id = $1`],
      ['NAME', `UPDATE products SET name = '' WHERE id = $1`],
      ['IMAGE', `DELETE FROM product_images WHERE product_id = $1`], ['ACTIVE_VARIANT', `UPDATE product_variants SET is_active = false WHERE product_id = $1`],
    ];
    for (const [check, breakIt] of breaks) {
      const f = await productIn(s.sellerId);
      await pool.query(breakIt, [f.id]);
      const res = await refused(() => post(s.h, `/${f.id}/submit`), [422, 'SUBMIT_CHECKS_FAILED']);
      expect(res.body).toMatchObject({ failedChecks: [check] });
    }
  });

  it('Q15: every variant off, archive, restore, approve refused, withdraw, fix, submit, approve', async () => {
    const s = await shop();
    const admin = await adminUser();
    const decide = (id: string, action: string, body?: object) => api().post(`/api/v1/admin/products/${id}/${action}`).set(admin.h).send(body);
    const f = await productIn(s.sellerId, 'ACTIVE');
    for (const v of [f.variantId, f.variant2]) expect((await patchVariant(s.h, v, { isActive: false })).status).toBe(200);
    expect((await productRow(f.id)).status).toBe('ACTIVE'); // 7.2: allowed, only hidden
    expect((await post(s.h, `/${f.id}/archive`)).body.data.status).toBe('ARCHIVED');
    expect((await post(s.h, `/${f.id}/restore`)).body.data).toMatchObject({ status: 'PENDING_REVIEW', failedChecks: ['ACTIVE_VARIANT'] });
    const no = await refused(() => decide(f.id, 'approve'), [422, 'SUBMIT_CHECKS_FAILED']);
    expect(no.body).toMatchObject({ failedChecks: ['ACTIVE_VARIANT'] });
    expect((await post(s.h, `/${f.id}/withdraw`)).body.data).toMatchObject({ status: 'DRAFT', submittedAt: null });
    expect((await patchVariant(s.h, f.variantId, { isActive: true })).status).toBe(200);
    expect((await post(s.h, `/${f.id}/submit`)).status).toBe(200);
    expect((await decide(f.id, 'approve')).body.data).toMatchObject({ status: 'ACTIVE', minPriceKobo: 3_000_000 });
    expect((await auditRows(s.sellerId)).map((r) => r.type).filter((t) => t.startsWith('product_') || t.startsWith('variant_'))).toEqual([
      'variant_toggled', 'variant_toggled', 'product_archived', 'product_restored', 'product_withdrawn', 'variant_toggled', 'product_submitted', 'product_approved']);
  });

  it('the reject reason is shown to the seller and cleared by the next submit; the queue is oldest first', async () => {
    const s = await shop();
    const admin = await adminUser();
    const f1 = await productIn(s.sellerId);
    const f2 = await productIn(s.sellerId);
    await post(s.h, `/${f2.id}/submit`);
    await post(s.h, `/${f1.id}/submit`);
    const queue = await api().get('/api/v1/admin/products').set(admin.h);
    expect(queue.body.data.items.map((i: { id: string }) => i.id)).toEqual([f2.id, f1.id]);
    expect(queue.body.data.items[0].store).toMatchObject({ sellerId: s.sellerId, status: 'APPROVED' });
    const res = await api().post(`/api/v1/admin/products/${f1.id}/reject`).set(admin.h).send({ reason: 'Blurry photos' });
    expect(res.body.data.status).toBe('REJECTED');
    expect((await api().get(`${PATH}/${f1.id}`).set(s.h)).body.data).toMatchObject({ status: 'REJECTED', reviewNote: 'Blurry photos' });
    expect(await lastAudit(s.sellerId)).toMatchObject({ type: 'product_rejected', userId: admin.user.id, meta: { productId: f1.id, reason: 'Blurry photos' } });
    expect((await productRow(f1.id)).reviewed_by).toBe(admin.user.id);
    expect((await post(s.h, `/${f1.id}/submit`)).body.data).toMatchObject({ status: 'PENDING_REVIEW', reviewNote: null });
  });
});

describe('editing a live product (D4 Option A, Q17)', () => {
  const live = async () => { const s = await shop(); return { s, f: await productIn(s.sellerId, 'ACTIVE') }; };

  it('each field alone applies at once, with old and new values in one row', async () => {
    const { s, f } = await live();
    const cat = await makeCategory();
    const before = await productRow(f.id);
    for (const [field, old, next] of [['name', before.name, 'New name'], ['description', before.description, 'New text.'], ['categoryId', f.categoryId, cat.id]]) {
      expect((await patch(s.h, `/${f.id}`, { [field]: next })).status).toBe(200);
      expect(await lastAudit(s.sellerId)).toMatchObject({ type: 'product_updated', meta: { productId: f.id, fields: [field], values: { [field]: { old, new: next } } } });
    }
    const urls = [`/img/${f.slug}-black.jpg`, `/img/${f.slug}.jpg`];
    expect((await post(s.h, `/${f.id}/images`, { url: `${IMG}/3.png`, alt: 'Side' })).status).toBe(201);
    expect((await lastAudit(s.sellerId)).meta).toEqual({ productId: f.id, fields: ['images'], values: { images: { old: urls, new: [...urls, `${IMG}/3.png`] } } });
  });

  it('name, description, category and images together make exactly one row with all four', async () => {
    const { s, f } = await live();
    const cat = await makeCategory();
    const old = await productRow(f.id);
    const res = await patch(s.h, `/${f.id}`, { name: 'N2', description: 'D2', categoryId: cat.id, images: [{ url: `${IMG}/b.png`, alt: 'B' }, { url: `${IMG}/a.png`, alt: 'A', colorId: f.colorId }] });
    expect(res.body.data).toMatchObject({ name: 'N2', description: 'D2', category: { id: cat.id }, status: 'ACTIVE', images: [{ url: `${IMG}/b.png`, colorId: null }, { url: `${IMG}/a.png`, colorId: f.colorId }] });
    const rows = await auditRows(s.sellerId, 'product_updated');
    expect(rows.map((r) => r.meta)).toEqual([{ productId: f.id, fields: ['categoryId', 'name', 'description', 'images'], values: {
      name: { old: old.name, new: 'N2' }, description: { old: old.description, new: 'D2' }, categoryId: { old: f.categoryId, new: cat.id },
      images: { old: [`/img/${f.slug}-black.jpg`, `/img/${f.slug}.jpg`], new: [`${IMG}/b.png`, `${IMG}/a.png`] } } }]);
  });

  it('other fields, and drafts, are recorded by field name only; an edit that changes nothing writes nothing', async () => {
    const { s, f } = await live();
    const body = { subtitle: 'Secret subtitle', materials: ['Leather'], careInstructions: ['Wipe'], specifications: [{ label: 'Width', value: '30 cm' }] };
    await patch(s.h, `/${f.id}`, body);
    expect((await lastAudit(s.sellerId)).meta).toEqual({ productId: f.id, fields: ['subtitle', 'materials', 'careInstructions', 'specifications'] });
    const before = await snapshot();
    const row = await productRow(f.id);
    expect((await patch(s.h, `/${f.id}`, { ...body, name: row.name, categoryId: f.categoryId })).status).toBe(200);
    expect((await patchVariant(s.h, f.variantId, { priceKobo: 3_000_000, isActive: true })).status).toBe(200);
    expect((await patch(s.h, `/${f.id}/images/${f.imageId}`, { alt: 'black' })).status).toBe(200);
    expect(await snapshot()).toEqual(before);
    const draft = await productIn(s.sellerId);
    await patch(s.h, `/${draft.id}`, { name: 'Draft name', description: 'Private draft text', images: [{ url: `${IMG}/a.png`, alt: 'A' }] });
    expect((await lastAudit(s.sellerId)).meta).toEqual({ productId: draft.id, fields: ['name', 'description', 'images'] });
    expect(JSON.stringify(await auditRows(s.sellerId))).not.toMatch(/Secret subtitle|Private draft text/);
  });

  it('caps, a missing category, a bad image URL and a ninth image are refused and write nothing', async () => {
    const { s, f } = await live();
    const image = (n: number) => ({ url: `${IMG}/${n}.png`, alt: 'x' });
    for (const bad of [{ name: 'x'.repeat(121) }, { description: 'x'.repeat(5_001) }, { categoryId: randomUUID() }, { images: Array.from({ length: 9 }, (_, i) => image(i)) },
      { images: [{ ...image(1), colorId: randomUUID() }] }, {}]) {
      await refused(() => patch(s.h, `/${f.id}`, bad), [422, 'VALIDATION_FAILED']);
    }
    await refused(() => patch(s.h, `/${f.id}`, { name: 'Fine', images: [image(1), { url: 'http://x.test/a.png', alt: 'x' }] }), [422, 'IMAGE_URL_NOT_ALLOWED']);
    expect((await patch(s.h, `/${f.id}`, { images: Array.from({ length: 8 }, (_, i) => image(i)) })).body.data.images).toHaveLength(8);
    await refused(() => post(s.h, `/${f.id}/images`, image(9)), [409, 'QUOTA_REACHED']);
  });

  it('a live product keeps a subtitle, a description and its last image; a draft may lose them', async () => {
    const { s, f } = await live();
    for (const bad of [{ subtitle: '' }, { description: '  ' }, { images: [] }]) await refused(() => patch(s.h, `/${f.id}`, bad), [422, 'ACTIVE_PRODUCT_INCOMPLETE']);
    expect((await del(s.h, `/${f.id}/images/${f.imageIds[0]}`)).status).toBe(200);
    await refused(() => del(s.h, `/${f.id}/images/${f.imageIds[1]}`), [422, 'ACTIVE_PRODUCT_INCOMPLETE']);
    const d = await productIn(s.sellerId);
    expect((await patch(s.h, `/${d.id}`, { subtitle: '', description: '', images: [] })).body.data).toMatchObject({ subtitle: '', description: '', images: [] });
  });
});

describe('colours, sizes and images', () => {
  it('a colour or size in use cannot be deleted; codes are unique per product; photos of a deleted colour stay', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    await refused(() => del(s.h, `/${f.id}/colors/${f.colorId}`), [409, 'COLOR_IN_USE']);
    await refused(() => del(s.h, `/${f.id}/sizes/${f.sizeId}`), [409, 'SIZE_IN_USE']);
    await refused(() => post(s.h, `/${f.id}/colors`, { code: 'BLACK', name: 'Black', hex: '#000000' }), [409, 'COLOR_CODE_TAKEN']);
    await refused(() => patch(s.h, `/${f.id}/sizes/${f.spareSizeId}`, { code: 'm' }), [409, 'SIZE_CODE_TAKEN']);
    await refused(() => post(s.h, `/${f.id}/colors`, { code: 'x', name: 'X', hex: 'red' }), [422, 'VALIDATION_FAILED']);
    const img = await post(s.h, `/${f.id}/images`, { url: `${IMG}/s.png`, alt: 'Spare', colorId: f.spareColorId });
    expect(img.body.data.images.at(-1)).toMatchObject({ colorId: f.spareColorId });
    const after = await del(s.h, `/${f.id}/colors/${f.spareColorId}`);
    expect(after.body.data.images.at(-1)).toMatchObject({ url: `${IMG}/s.png`, colorId: null });
    expect((await lastAudit(s.sellerId)).meta).toEqual({ productId: f.id, fields: ['colors'] });
  });

  it('per-product limits: 20 colours, 30 sizes, 8 images, 100 variants', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    expect([STORE_QUOTAS.coloursPerProduct, STORE_QUOTAS.sizesPerProduct, STORE_QUOTAS.imagesPerProduct, STORE_QUOTAS.variantsPerProduct, STORE_QUOTAS.products]).toEqual([20, 30, 8, 100, 1_000]);
    await pool.query(`INSERT INTO product_colors (product_id, code, name, hex) SELECT $1, 'g' || n, 'G', '#000000' FROM generate_series(1, 18) n`, [f.id]);
    await pool.query(`INSERT INTO product_sizes (product_id, code, label) SELECT $1, 'g' || n, 'G' FROM generate_series(1, 28) n`, [f.id]);
    await pool.query(`INSERT INTO product_images (product_id, url, alt) SELECT $1, '/g' || n, 'G' FROM generate_series(1, 6) n`, [f.id]);
    await pool.query(`INSERT INTO product_variants (product_id, sku, price_kobo, color_id, size_id)
      SELECT $1, 'G-' || c.code || z.code, 100, c.id, z.id FROM product_colors c, product_sizes z WHERE c.product_id = $1 AND z.product_id = $1 AND c.code LIKE 'g%' AND z.code LIKE 'g%' LIMIT 98`, [f.id]);
    await refused(() => post(s.h, `/${f.id}/colors`, { code: 'n', name: 'N', hex: '#000000' }), [409, 'QUOTA_REACHED']);
    await refused(() => post(s.h, `/${f.id}/sizes`, { code: 'n', label: 'N' }), [409, 'QUOTA_REACHED']);
    await refused(() => post(s.h, `/${f.id}/images`, { url: `${IMG}/n.png`, alt: 'N' }), [409, 'QUOTA_REACHED']);
    await refused(() => post(s.h, `/${f.id}/variants`, { sku: `${s.prefix}-N`, priceKobo: 100, colorId: f.spareColorId }), [409, 'QUOTA_REACHED']);
  });

  it('with no image host set, every write that sends an image URL answers 503; removing the logo still works', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    const a = express().use(express.json()).use('/api/v1', createSellerRouter(OPEN_CONFIG as PolicyConfig, BOTH_REVIEW_PATHS, [])).use(errorHandler);
    const image = { url: `${IMG}/n.png`, alt: 'N' };
    const none: [number, string] = [503, 'IMAGE_HOSTING_NOT_CONFIGURED'];
    await refused(() => request(a).post(`${PATH}/${f.id}/images`).set(s.h).send(image), none);
    await refused(() => request(a).patch(`${PATH}/${f.id}/images/${f.imageId}`).set(s.h).send(image), none);
    await refused(() => request(a).patch(`${PATH}/${f.id}`).set(s.h).send({ images: [image] }), none);
    await refused(() => request(a).patch('/api/v1/seller/store').set(s.h).send({ logoUrl: image.url }), none);
    expect((await request(a).patch('/api/v1/seller/store').set(s.h).send({ logoUrl: null })).status).toBe(200);
  });
});

describe('variants and SKUs', () => {
  it('opening stock is an OPENING movement, and the ledger sum equals stock after every create', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    for (const [i, initialStock] of [0, 1, 100_000].entries()) {
      const res = await post(s.h, `/${f.id}/variants`, { sku: `${s.prefix}-S${i}`, priceKobo: 100, initialStock, sizeId: i ? f.spareSizeId : null, colorId: i === 2 ? f.spareColorId : null });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    const { rows } = await pool.query(`SELECT v.sku, v.stock, COALESCE(sum(m.delta), 0)::int AS ledger, count(m.id)::int AS moves, min(m.reason::text) AS reason, bool_and(m.actor_user_id = $2 AND m.seller_id = $3) AS mine
      FROM product_variants v LEFT JOIN inventory_movements m ON m.variant_id = v.id WHERE v.sku LIKE $1 GROUP BY v.id ORDER BY v.sku`, [`${s.prefix}-S_`, s.user.id, s.sellerId]);
    expect(rows.map((r) => [r.stock, r.ledger, r.moves, r.reason, r.mine])).toEqual([[0, 0, 0, null, null], [1, 1, 1, 'OPENING', true], [100_000, 100_000, 1, 'OPENING', true]]);
    for (const initialStock of [-1, 1.5, 100_001]) await refused(() => post(s.h, `/${f.id}/variants`, { sku: `${s.prefix}-Z`, priceKobo: 100, initialStock }), [422, 'VALIDATION_FAILED']);
  });

  it('a colour or size of another product, a duplicate pair, and a SKU outside the prefix are refused', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    const other = await productIn(s.sellerId);
    const sku = `${s.prefix}-Z`;
    for (const bad of [{ colorId: other.colorId }, { sizeId: other.sizeId }, { colorId: randomUUID() }]) await refused(() => post(s.h, `/${f.id}/variants`, { sku, priceKobo: 100, ...bad }), [422, 'VALIDATION_FAILED']);
    await refused(() => post(s.h, `/${f.id}/images`, { url: `${IMG}/n.png`, alt: 'N', colorId: other.colorId }), [422, 'VALIDATION_FAILED']);
    await refused(() => post(s.h, `/${f.id}/variants`, { sku, priceKobo: 100, colorId: f.colorId, sizeId: f.sizeId }), [409, 'VARIANT_EXISTS']);
    await refused(() => post(s.h, `/${f.id}/variants`, { sku: 'KV-CR-01', priceKobo: 100 }), [422, 'VALIDATION_FAILED']);
    await refused(() => patchVariant(s.h, f.variantId, { sku: 'KV-CR-01' }), [422, 'VALIDATION_FAILED']);
  });

  it('model SKUs and variant SKUs are two separate rules (5.4)', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    const model = (await productRow(f.id)).sku as string;
    expect((await patchVariant(s.h, f.variantId, { sku: model })).status).toBe(200); // equal to its own model SKU: fine
    await refused(() => patchVariant(s.h, f.variant2, { sku: model.toLowerCase() }), [409, 'SKU_TAKEN']);
    await refused(() => post(s.h, `/${f.id}/variants`, { sku: model, priceKobo: 100, initialStock: 5 }), [409, 'SKU_TAKEN']);
    await refused(() => post(s.h, '', { categoryId: f.categoryId, name: 'Copy', sku: model }), [409, 'SKU_TAKEN']);
    const g = await productIn(s.sellerId);
    await refused(() => patch(s.h, `/${g.id}`, { sku: model, name: 'Both or neither' }), [409, 'SKU_TAKEN']);
  });

  it('SKU changes keep old and new in the audit row, under their own event names', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId, 'REJECTED');
    const old = (await variantRow(f.variantId)).sku;
    await patchVariant(s.h, f.variantId, { sku: `${s.prefix}-FIXED` });
    expect(await lastAudit(s.sellerId)).toMatchObject({ type: 'variant_sku_changed', meta: { productId: f.id, variantId: f.variantId, old, new: `${s.prefix}-FIXED` } });
    const oldModel = (await productRow(f.id)).sku;
    await patch(s.h, `/${f.id}`, { sku: null });
    expect((await lastAudit(s.sellerId)).meta).toEqual({ productId: f.id, fields: ['sku'], values: { sku: { old: oldModel, new: null } } });
  });

  it('one PATCH that changes price and on/off writes two rows, and minimum price follows', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId, 'ACTIVE');
    const res = await patchVariant(s.h, f.variantId, { priceKobo: 2_000_000, compareAtKobo: 2_500_000, isActive: false });
    expect(res.body.data).toMatchObject({ minPriceKobo: 4_000_000, notVisible: null });
    // Both rows have the same time (one transaction), so the database returns them in either order: compare sorted
    expect((await auditRows(s.sellerId)).slice(-2).map((r) => [r.type, r.meta]).sort()).toEqual([
      ['variant_price_changed', { productId: f.id, variantId: f.variantId, old: { priceKobo: 3_000_000, compareAtKobo: null }, new: { priceKobo: 2_000_000, compareAtKobo: 2_500_000 } }],
      ['variant_toggled', { productId: f.id, variantId: f.variantId, isActive: false }]]);
    expect((await patchVariant(s.h, f.variant2, { isActive: false })).body.data).toMatchObject({ minPriceKobo: 0, notVisible: 'NO_ACTIVE_VARIANT' });
    expect((await patchVariant(s.h, f.variantId, { isActive: true })).body.data).toMatchObject({ minPriceKobo: 2_000_000, notVisible: null });
  });

  it('M1-B: a new variant of a live product starts switched off, changes nothing buyers see, and only PATCH turns it on', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId, 'ACTIVE');
    await refused(() => post(s.h, `/${f.id}/variants`, { sku: `${s.prefix}-N`, priceKobo: 100, isActive: true }), [422, 'VARIANT_STARTS_INACTIVE']);
    const publicView = async () => (await api().get(`/api/v1/products/${f.slug}`)).body.data;
    const before = await publicView();
    const res = await post(s.h, `/${f.id}/variants`, { sku: `${s.prefix}-N`, priceKobo: 1_000_000, colorId: f.spareColorId, initialStock: 5 });
    expect(res.status).toBe(201);
    const v = res.body.data.variants.find((x: { sku: string }) => x.sku === `${s.prefix}-N`);
    expect([v.isActive, res.body.data.minPriceKobo]).toEqual([false, 3_000_000]);
    expect(await publicView()).toEqual(before);
    const buyer = await customer();
    expect((await api().post('/api/v1/bag/items').set(buyer.h).send({ variantId: v.id, quantity: 1 })).status).toBeGreaterThanOrEqual(400);
    const staff = await member(s.sellerId, 'STAFF');
    const other = await shop();
    expect(code(await patchVariant(staff.h, v.id, { isActive: true }))).toEqual([403, 'STORE_PERMISSION_DENIED']);
    expect(code(await patchVariant(other.h, v.id, { isActive: true }))).toEqual([404, 'NOT_FOUND']);
    await setStore(s.sellerId, { status: 'SUSPENDED' });
    expect(code(await patchVariant(s.h, v.id, { isActive: true }))).toEqual([409, 'STORE_STATUS_NOT_ALLOWED']);
    await setStore(s.sellerId, { status: 'APPROVED' });
    expect((await patchVariant(s.h, v.id, { isActive: true })).body.data.minPriceKobo).toBe(1_000_000);
    expect(await lastAudit(s.sellerId)).toMatchObject({ type: 'variant_toggled', meta: { variantId: v.id, isActive: true } });
    expect((await api().post('/api/v1/bag/items').set(buyer.h).send({ variantId: v.id, quantity: 1 })).status).toBe(201);
  });

  it('switching a variant on checks its stored price and prefix again', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId, 'ACTIVE');
    await pool.query(`UPDATE product_variants SET is_active = false, compare_at_kobo = 100 WHERE id = $1`, [f.variantId]);
    await refused(() => patchVariant(s.h, f.variantId, { isActive: true }), [422, 'VALIDATION_FAILED']);
    await pool.query(`UPDATE product_variants SET compare_at_kobo = NULL, sku = 'OLD-1' WHERE id = $1`, [f.variantId]);
    await refused(() => patchVariant(s.h, f.variantId, { isActive: true }), [422, 'VALIDATION_FAILED']);
  });
});

describe('price boundaries (7.2)', () => {
  const N = 100; // kobo in a naira
  it('at create and at edit: range, whole kobo, compare-at', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    let i = 0;
    const cases: [unknown, unknown, boolean][] = [
      [0, undefined, false], [-1, undefined, false], [100.5, undefined, false], ['100', undefined, false], [2 ** 53, undefined, false], [null, undefined, false],
      [50_000_000 * N, undefined, true], [50_000_000 * N + 1, undefined, false], [1_000, 1_000, false], [1_000, 1_001, true], [1_000, 10_000, true], [1_000, 10_001, false],
      [10_000_000 * N, 50_000_000 * N, true], [10_000_000 * N, 50_000_000 * N + 1, false], [1_000, 0, false], [1_000, 1_000.5, false],
    ];
    for (const [priceKobo, compareAtKobo, good] of cases) {
      const body = { priceKobo, compareAtKobo };
      const label = JSON.stringify(body);
      const sku = `${s.prefix}-P${++i}`;
      const create = () => post(s.h, `/${f.id}/variants`, { ...body, sku, colorId: f.spareColorId });
      if (good) {
        expect((await create()).status, label).toBe(201);
        await pool.query('DELETE FROM product_variants WHERE sku = $1', [sku]);
        await pool.query('UPDATE product_variants SET price_kobo = 3000000, compare_at_kobo = NULL WHERE id = $1', [f.variantId]);
        expect((await patchVariant(s.h, f.variantId, body)).status, label).toBe(200);
        expect(await variantRow(f.variantId)).toMatchObject({ price_kobo: priceKobo, compare_at_kobo: compareAtKobo ?? null });
      } else {
        await refused(create, [422, 'VALIDATION_FAILED']);
        await refused(() => patchVariant(s.h, f.variantId, body), [422, 'VALIDATION_FAILED']);
      }
    }
  });

  it('a large change on a live product needs confirmation, on or off (Q16); a draft does not', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId, 'ACTIVE');
    const set = (price: number, active = true) => pool.query('UPDATE product_variants SET price_kobo = $2, is_active = $3 WHERE id = $1', [f.variantId, price, active]);
    for (const active of [true, false]) {
      for (const [from, to, needsConfirm] of [[30_000 * N, 90_000 * N, false], [30_000 * N, 90_000 * N + 1, true], [30_000 * N, 10_000 * N, false], [30_000 * N, 10_000 * N - 1, true], [100 * N, 33 * N + 33, true]] as const) {
        await set(from, active);
        if (!needsConfirm) expect((await patchVariant(s.h, f.variantId, { priceKobo: to })).status).toBe(200);
        else {
          const res = await refused(() => patchVariant(s.h, f.variantId, { priceKobo: to }), [422, 'LARGE_PRICE_CHANGE']);
          expect(res.body).toMatchObject({ oldPriceKobo: from, newPriceKobo: to });
          await refused(() => patchVariant(s.h, f.variantId, { priceKobo: to, confirmLargeChange: false }), [422, 'LARGE_PRICE_CHANGE']);
          expect((await patchVariant(s.h, f.variantId, { priceKobo: to, confirmLargeChange: true })).status).toBe(200);
        }
      }
    }
    const d = await productIn(s.sellerId);
    expect((await patchVariant(s.h, d.variantId, { priceKobo: 100 })).status).toBe(200);
  });

  it('rules look at the result: raising the price to the stored compare-at is refused unless it is changed or cleared', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId, 'ACTIVE');
    await patchVariant(s.h, f.variantId, { compareAtKobo: 3_500_000 });
    await refused(() => patchVariant(s.h, f.variantId, { priceKobo: 3_500_000 }), [422, 'VALIDATION_FAILED']);
    expect((await patchVariant(s.h, f.variantId, { priceKobo: 3_500_000, compareAtKobo: null })).status).toBe(200);
  });
});

describe('store isolation (S1)', () => {
  it('every product route: another store\'s id, an unknown id, a malformed id and a wrong parent give one identical 404, valid body or not', async () => {
    const a = await shop();
    const b = await shop();
    const mine = await productIn(a.sellerId);
    const mine2 = await productIn(a.sellerId);
    const theirs = await productIn(b.sellerId);
    const before = await snapshot();
    const child = { colors: ['colorId', 'Colour'], sizes: ['sizeId', 'Size'], images: ['imageId', 'Image'] } as const;
    const ask = async (method: 'get' | 'post' | 'patch' | 'delete', url: string, body?: object) => {
      const r = await api()[method](url).set(a.h).send(body);
      return { status: r.status, code: r.body.code, message: r.body.message, keys: Object.keys(r.body).sort() };
    };
    const expected = (what: string) => ({ status: 404, code: 'NOT_FOUND', message: `${what} not found.`, keys: ['code', 'message', 'status'] });
    for (const id of [theirs.id, randomUUID(), 'not-an-id', "'; DROP TABLE products; --"]) {
      const at = `${PATH}/${encodeURIComponent(id)}`;
      await clearLimit('*');
      expect(await ask('get', at)).toEqual(expected('Product'));
      for (const body of [{ name: 'Mine now' }, { nonsense: 1 }]) expect(await ask('patch', at, body)).toEqual(expected('Product'));
      for (const action of ['submit', 'withdraw', 'archive', 'restore', 'colors', 'sizes', 'images', 'variants']) expect(await ask('post', `${at}/${action}`, { bad: true }), action).toEqual(expected('Product'));
      for (const [part, [key]] of Object.entries(child)) {
        for (const method of ['patch', 'delete'] as const) expect(await ask(method, `${at}/${part}/${theirs[key]}`, { bad: true })).toEqual(expected('Product'));
      }
    }
    for (const [part, [key, what]] of Object.entries(child)) {
      await clearLimit('*');
      for (const id of [theirs[key], mine2[key], randomUUID(), 'not-an-id']) {
        for (const method of ['patch', 'delete'] as const) expect(await ask(method, `${PATH}/${mine.id}/${part}/${id}`, { bad: true }), `${method} ${part}`).toEqual(expected(what));
      }
    }
    for (const id of [theirs.variantId, randomUUID(), 'not-an-id']) for (const body of [{ priceKobo: 100 }, { bad: true }]) {
      expect(await ask('patch', `${V}/${id}`, body)).toEqual(expected('Variant'));
    }
    expect(await snapshot()).toEqual(before);
  });

  it('lists, counts, search and details contain only the caller\'s rows', async () => {
    const a = await shop();
    const b = await shop();
    const mine = [await productIn(a.sellerId), await productIn(a.sellerId, 'ACTIVE'), await productIn(a.sellerId, 'ARCHIVED')];
    const theirs = await productIn(b.sellerId, 'ACTIVE');
    const list = async (q = '') => (await api().get(`${PATH}${q}`).set(a.h)).body.data;
    const all = await list();
    expect([all.total, all.items.map((i: { id: string }) => i.id).sort()]).toEqual([3, mine.map((m) => m.id).sort()]);
    expect((await list('?status=ACTIVE')).items.map((i: { id: string }) => i.id)).toEqual([mine[1].id]);
    expect(await list(`?search=${b.prefix}-`)).toMatchObject({ total: 0, items: [] });
    expect((await list(`?search=${a.prefix}-M`)).total).toBe(3);
    expect((await list('?search=%25')).total).toBe(0); // % is searched for as text
    expect(await list('?page=2&pageSize=2')).toMatchObject({ total: 3, totalPages: 2, page: 2 });
    expect((await list('?page=2&pageSize=2')).items).toHaveLength(1);
    expect((await api().get(`${PATH}?pageSize=51`).set(a.h)).status).toBe(422);
    expect((await api().get(`${PATH}?search=%00`).set(a.h)).status).toBe(422);
    const detail = JSON.stringify((await api().get(`${PATH}/${mine[1].id}`).set(a.h)).body.data);
    expect(detail).not.toContain(theirs.id);
    expect(JSON.stringify(all)).not.toContain(b.sellerId);
  });

  it('the variant view shows stock, held and available', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId, 'ACTIVE');
    await makeRates();
    await pool.query('UPDATE product_variants SET stock = 10 WHERE id = $1', [f.variantId]);
    const { makeOrder } = await import('./fixtures.js');
    const buyer = await customer();
    const { order } = await makeOrder(buyer.user.id, [{ sellerId: s.sellerId, items: [{ unitPriceKobo: 3_000_000, quantity: 3, variantId: f.variantId }] }]);
    const { rows: [item] } = await pool.query('SELECT id FROM order_items WHERE order_id = $1', [order.id]);
    const { rows: cols } = await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'stock_reservations'`);
    const extra = cols.some((c) => c.column_name === 'order_item_id') ? [', order_item_id', `, '${item.id}'`] : ['', ''];
    await pool.query(`INSERT INTO stock_reservations (order_id, variant_id, quantity, expires_at${extra[0]}) VALUES ($1, $2, 3, now() + interval '20 minutes'${extra[1]})`, [order.id, f.variantId]);
    const v = (await api().get(`${PATH}/${f.id}`).set(s.h)).body.data.variants.find((x: { id: string }) => x.id === f.variantId);
    expect(v).toMatchObject({ stock: 10, held: 3, available: 7 });
  });
});

describe('store profile (PATCH /seller/store)', () => {
  const save = (h: H, body: object) => api().patch('/api/v1/seller/store').set(h).send(body);
  it('saves the four fields, records names only, and uses the image rules for the logo', async () => {
    const s = await shop();
    const res = await save(s.h, { description: 'We make strong leather bags in Lagos.', logoUrl: `${IMG}/logo.png`, contactEmail: 'New@Shop.test', contactPhone: '+234 803 222 2222' });
    expect(res.body.data).toMatchObject({ description: 'We make strong leather bags in Lagos.', logoUrl: `${IMG}/logo.png`, contactEmail: 'new@shop.test', contactPhone: '+234 803 222 2222' });
    expect(await lastAudit(s.sellerId)).toMatchObject({ type: 'seller_profile_updated', meta: { fields: ['description', 'logoUrl', 'contactEmail', 'contactPhone'] } });
    expect(JSON.stringify((await lastAudit(s.sellerId)).meta)).not.toContain('shop.test');
    await refused(() => save(s.h, { logoUrl: 'https://evil.test/logo.png' }), [422, 'IMAGE_URL_NOT_ALLOWED']);
    await refused(() => save(s.h, {}), [422, 'VALIDATION_FAILED']);
    const before = await snapshot();
    expect((await save(s.h, { contactEmail: 'new@shop.test' })).status).toBe(200);
    expect(await snapshot()).toEqual(before);
    expect((await save(s.h, { logoUrl: null })).body.data.logoUrl).toBeNull();
  });
});

describe('what buyers see', () => {
  type Listed = { items: { slug: string }[]; total: number };
  async function visible(slug: string, id: string) {
    const list = (await api().get('/api/v1/products?pageSize=48')).body.data as Listed;
    const detail = (await api().get(`/api/v1/products/${slug}`)).status;
    expect(list.items.some((i) => i.slug === slug), `${id} list and detail agree`).toBe(detail === 200);
    return detail === 200;
  }
  it('approve, take down, archive, suspend and reinstate; the bag and checkout follow', async () => {
    const s = await shop();
    const admin = await adminUser();
    const decide = (path: string, body: object = {}) => api().post(`/api/v1/admin${path}`).set(admin.h).send(body);
    const f = await productIn(s.sellerId, 'PENDING_REVIEW');
    await pool.query('UPDATE product_variants SET stock = 5 WHERE product_id = $1', [f.id]);
    expect(await visible(f.slug, f.id)).toBe(false);
    await decide(`/products/${f.id}/approve`);
    expect(await visible(f.slug, f.id)).toBe(true);
    const buyer = await customer();
    const add = () => api().post('/api/v1/bag/items').set(buyer.h).send({ variantId: f.variantId, quantity: 1 });
    expect((await add()).status).toBe(201);
    const line = async () => JSON.stringify((await api().get('/api/v1/bag').set(buyer.h)).body.data);
    const good = await line();
    await decide(`/sellers/${s.sellerId}/suspend`, { reason: 'Test reason' });
    expect(await visible(f.slug, f.id)).toBe(false);
    expect(await line()).not.toEqual(good);
    expect((await add()).status).toBeGreaterThanOrEqual(400);
    await decide(`/sellers/${s.sellerId}/reinstate`);
    expect(await visible(f.slug, f.id)).toBe(true);
    await decide(`/products/${f.id}/take-down`, { reason: 'Test reason' });
    expect(await visible(f.slug, f.id)).toBe(false);
    expect((await add()).status).toBeGreaterThanOrEqual(400);
    await post(s.h, `/${f.id}/submit`);
    await decide(`/products/${f.id}/approve`);
    await post(s.h, `/${f.id}/archive`);
    expect(await visible(f.slug, f.id)).toBe(false);
  });

  it('a live product with every variant off never appears on any public endpoint and never changes the price range (7.2)', async () => {
    const s = await shop();
    const shown = await productIn(s.sellerId, 'ACTIVE');
    const hidden = await productIn(s.sellerId, 'ACTIVE');
    await pool.query('UPDATE products SET category_id = $1, is_featured = true, is_trending = true, is_best_seller = true', [shown.categoryId]);
    const range = (await api().get('/api/v1/products/filters')).body.data;
    for (const v of [hidden.variantId, hidden.variant2]) await patchVariant(s.h, v, { isActive: false });
    expect((await productRow(hidden.id)).min_price_kobo).toBe(0);
    for (const url of ['/products', '/products?sort=price-asc', '/products?sort=price-desc', '/products?sort=newest', '/products?minPrice=0', '/products?maxPrice=1000000', '/products/filters',
      '/home', '/categories', `/products/${shown.slug}`, `/products/${shown.slug}/related`]) {
      const res = await api().get(`/api/v1${url}`);
      expect(JSON.stringify(res.body), url).not.toContain(hidden.slug);
    }
    expect((await api().get(`/api/v1/products/${hidden.slug}`)).status).toBe(404);
    const after = (await api().get('/api/v1/products/filters')).body.data;
    expect(JSON.stringify(after.priceRange ?? after.price)).toEqual(JSON.stringify(range.priceRange ?? range.price));
    await patchVariant(s.h, hidden.variant2, { isActive: true });
    expect((await api().get(`/api/v1/products/${hidden.slug}`)).status).toBe(200);
    expect((await productRow(hidden.id)).min_price_kobo).toBe(4_000_000);
  });

  it('the whole path: apply, approve the store, create, fill in, submit, approve, and a buyer finds it', async () => {
    const a = await applicant();
    const admin = await adminUser();
    const prefix = a.application.skuPrefix;
    const cat = await makeCategory();
    const id = (await post(a.h, '', { categoryId: cat.id, name: 'Aso Oke Clutch' })).body.data.id as string; // drafts work before approval
    await post(a.h, `/${id}/colors`, { code: 'gold', name: 'Gold', hex: '#D4AF37' });
    const withImage = await post(a.h, `/${id}/images`, { url: `${IMG}/clutch.png`, alt: 'Front' });
    await post(a.h, `/${id}/variants`, { sku: `${prefix}-CL-1`, priceKobo: 4_500_000, colorId: withImage.body.data.colors[0].id, initialStock: 3 });
    expect(code(await post(a.h, `/${id}/submit`))).toEqual([409, 'STORE_STATUS_NOT_ALLOWED']);
    await api().post(`/api/v1/admin/sellers/${a.sellerId}/approve`).set(admin.h).send({ checklist: [1, 2, 3, 4, 5, 6] });
    expect((await post(a.h, `/${id}/submit`)).body.failedChecks).toEqual(['SUBTITLE', 'DESCRIPTION']);
    await patch(a.h, `/${id}`, { subtitle: 'Handwoven', description: 'Handwoven in Iseyin.' });
    expect((await post(a.h, `/${id}/submit`)).status).toBe(200);
    expect((await api().post(`/api/v1/admin/products/${id}/approve`).set(admin.h)).status).toBe(200);
    expect((await api().get('/api/v1/products/aso-oke-clutch')).body.data).toMatchObject({ name: 'Aso Oke Clutch' });
    expect(await outboxRows(id)).toEqual([{ type: 'product.approved', payload: { productId: id, sellerId: a.sellerId } }]);
    expect((await storeRow(a.sellerId)).status).toBe('APPROVED');
  });
});

describe('a failure before commit leaves neither the change nor its record, for every kind of write', () => {
  it('seller and admin writes', async () => {
    const s = await shop();
    const ctx = (await findMembership(s.user.id))!;
    const actor = { userId: s.user.id };
    const [d, live, pending, archived] = [await productIn(s.sellerId), await productIn(s.sellerId, 'ACTIVE'), await productIn(s.sellerId, 'PENDING_REVIEW'), await productIn(s.sellerId, 'ARCHIVED')];
    const boom = { beforeCommit: async () => { throw new Error('boom'); } };
    const o = ['https://img.kova.test'];
    const image = { url: `${IMG}/z.png`, alt: 'Z' };
    const writes: Record<string, () => Promise<unknown>> = {
      create: () => products.createProduct(ctx, actor, { categoryId: d.categoryId, name: 'Z', subtitle: '', description: '', materials: [], careInstructions: [], specifications: [] }, boom),
      'edit live': () => products.updateProduct(ctx, live.id, actor, { name: 'Z', images: [image] }, o, boom),
      submit: () => products.submitProduct(ctx, d.id, actor, boom), withdraw: () => products.withdrawProduct(ctx, pending.id, actor, boom),
      archive: () => products.archiveProduct(ctx, live.id, actor, boom), restore: () => products.restoreProduct(ctx, archived.id, actor, boom),
      'create colour': () => parts.createColor(ctx, d.id, actor, { code: 'z', name: 'Z', hex: '#000000' }, boom), 'edit colour': () => parts.updateColor(ctx, d.id, d.colorId, actor, { name: 'Z' }, boom),
      'delete colour': () => parts.deleteColor(ctx, d.id, d.spareColorId, actor, boom), 'create size': () => parts.createSize(ctx, d.id, actor, { code: 'z', label: 'Z' }, boom),
      'edit size': () => parts.updateSize(ctx, d.id, d.sizeId, actor, { label: 'Z' }, boom), 'delete size': () => parts.deleteSize(ctx, d.id, d.spareSizeId, actor, boom),
      'create image': () => parts.createImage(ctx, live.id, actor, image, o, boom), 'edit image': () => parts.updateImage(ctx, live.id, live.imageId, actor, { alt: 'Z' }, o, boom),
      'delete image': () => parts.deleteImage(ctx, live.id, live.imageId, actor, boom),
      'create variant': () => variants.createVariant(ctx, d.id, actor, { sku: `${s.prefix}-Z`, priceKobo: 100, initialStock: 5, colorId: d.spareColorId }, boom),
      'edit variant': () => variants.updateVariant(ctx, d.id, d.variantId, actor, { priceKobo: 5, isActive: false, sku: `${s.prefix}-ZZ` }, boom),
      profile: () => updateStore(ctx, actor, { contactPhone: '+234 803 999 9999' }, o, boom),
      approve: () => review.approveProduct(pending.id, actor, boom), reject: () => review.rejectProduct(pending.id, actor, { reason: 'Z' }, boom),
      'take down': () => review.takeDownProduct(live.id, actor, { reason: 'Z' }, boom),
    };
    const before = await snapshot();
    for (const [name, write] of Object.entries(writes)) {
      await expect(write(), name).rejects.toThrow('boom');
      expect(await snapshot(), name).toEqual(before);
    }
  });
});
