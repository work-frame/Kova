/**
 * Who can do what, on every seller and admin write route. Both tables are typed by hand from the approved design (5.3,
 * 3.2, 3.4, 6.6). They never read PERMISSIONS, so changing the code alone, or the table alone, fails a test.
 * Every refused request is followed by a comparison of full rows: nothing may change.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { pool } from '../src/db/client.js';
import { app, closeConnections, resetDatabase } from './helpers.js';
import { createApp } from '../src/app.js';
import { createSellerRouter } from '../src/modules/seller/seller.routes.js';
import { createAdminRouter, routeKeys } from '../src/modules/admin/admin.routes.js';
import { PERMISSIONS } from '../src/modules/seller/permissions.js';
import type { PolicyConfig } from '../src/config/sellerPolicy.js';
import {
  adminUser, api, applicant, applicationBody, BOTH_REVIEW_PATHS, clearLimit, customer, IMG, member, OPEN_CONFIG, openApp, productIn, setStore, snapshot, type Fixture,
} from './seller-helpers.js';

afterAll(closeConnections);

type Role = 'OWNER' | 'MANAGER' | 'STAFF';
type Status = 'PENDING' | 'REJECTED' | 'APPROVED' | 'SUSPENDED' | 'CLOSED';
const ALL: Status[] = ['PENDING', 'REJECTED', 'APPROVED', 'SUSPENDED', 'CLOSED'];
const DRAFTS: Status[] = ['PENDING', 'REJECTED', 'APPROVED'];
const LIVE: Status[] = ['APPROVED'];
const EDITORS: Role[] = ['OWNER', 'MANAGER'];
const OWNER: Role[] = ['OWNER'];
const EVERYONE: Role[] = ['OWNER', 'MANAGER', 'STAFF'];

type Row = { route: string; roles: Role[]; stores: Status[]; product?: string; ok: number; body?: (f: Fixture) => object };
let seq = 0;
const P = '/seller/products/:productId';
/** The seller table. `product` is the status of the product the request acts on. */
const SELLER: Row[] = [
  { route: 'PATCH /seller/application', roles: OWNER, stores: ['PENDING', 'REJECTED'], ok: 200, body: () => ({ city: `Town ${++seq}` }) },
  { route: 'POST /seller/application/resubmit', roles: OWNER, stores: ['REJECTED'], ok: 200 },
  { route: 'PATCH /seller/store', roles: EDITORS, stores: DRAFTS, ok: 200, body: () => ({ contactPhone: `+234 803 000 ${1000 + (++seq % 9000)}` }) },
  { route: 'POST /seller/products', roles: EDITORS, stores: DRAFTS, ok: 201, body: (f) => ({ categoryId: f.categoryId, name: 'New bag' }) },
  { route: `PATCH ${P}`, roles: EDITORS, stores: DRAFTS, product: 'DRAFT', ok: 200, body: () => ({ name: `Bag ${++seq}` }) },
  { route: `PATCH ${P}`, roles: EDITORS, stores: LIVE, product: 'ACTIVE', ok: 200, body: () => ({ name: `Bag ${++seq}` }) },
  { route: `POST ${P}/submit`, roles: EDITORS, stores: LIVE, product: 'DRAFT', ok: 200 },
  { route: `POST ${P}/withdraw`, roles: EDITORS, stores: LIVE, product: 'PENDING_REVIEW', ok: 200 },
  { route: `POST ${P}/archive`, roles: EDITORS, stores: DRAFTS, product: 'DRAFT', ok: 200 },
  { route: `POST ${P}/archive`, roles: EDITORS, stores: LIVE, product: 'ACTIVE', ok: 200 },
  { route: `POST ${P}/restore`, roles: EDITORS, stores: LIVE, product: 'ARCHIVED', ok: 200 },
  ...(['DRAFT', 'ACTIVE'] as const).flatMap((product): Row[] => {
    const same = { roles: EDITORS, stores: product === 'DRAFT' ? DRAFTS : LIVE, product };
    return [
      { route: `POST ${P}/colors`, ...same, ok: 201, body: () => ({ code: `c${++seq}`, name: 'Red', hex: '#aa0000' }) },
      { route: `PATCH ${P}/colors/:colorId`, ...same, ok: 200, body: () => ({ name: `Red ${++seq}` }) },
      { route: `DELETE ${P}/colors/:colorId`, ...same, ok: 200 },
      { route: `POST ${P}/sizes`, ...same, ok: 201, body: () => ({ code: `s${++seq}`, label: 'S' }) },
      { route: `PATCH ${P}/sizes/:sizeId`, ...same, ok: 200, body: () => ({ label: `S ${++seq}` }) },
      { route: `DELETE ${P}/sizes/:sizeId`, ...same, ok: 200 },
      { route: `POST ${P}/images`, ...same, ok: 201, body: () => ({ url: `${IMG}/${++seq}.png`, alt: 'Front' }) },
      { route: `PATCH ${P}/images/:imageId`, ...same, ok: 200, body: () => ({ alt: `Front ${++seq}` }) },
      { route: `DELETE ${P}/images/:imageId`, ...same, ok: 200 },
      { route: `POST ${P}/variants`, ...same, ok: 201, body: (f) => ({ sku: `${f.prefix}-N${++seq}`, colorId: f.spareColorId, sizeId: f.spareSizeId, priceKobo: 100_000 }) },
      { route: 'PATCH /seller/variants/:variantId', ...same, ok: 200, body: () => ({ priceKobo: 3_000_000 + ++seq }) },
      { route: 'PATCH /seller/variants/:variantId', ...same, ok: 200, body: () => ({ isActive: false }) },
    ];
  }),
  // The only write STAFF can make so far
  ...([['DRAFT', DRAFTS], ['REJECTED', DRAFTS], ['PENDING_REVIEW', LIVE], ['ACTIVE', LIVE]] as const).map(([product, stores]): Row => (
    { route: 'POST /seller/variants/:variantId/stock-adjustments', roles: EVERYONE, stores, product, ok: 201, body: () => ({ delta: 1, reason: 'RESTOCK' }) })),
];

const fill = (route: string, f: Fixture) => route.split(' ')[1]
  .replace(':productId', f.id).replace(':colorId', f.spareColorId).replace(':sizeId', f.spareSizeId).replace(':imageId', f.imageId).replace(':variantId', f.variantId);
function send(route: string, f: Fixture, h: Record<string, string>, body?: object) {
  const method = route.split(' ')[0].toLowerCase() as 'post' | 'patch' | 'delete';
  const r = api()[method](`/api/v1${fill(route, f)}`).set(h).set('Idempotency-Key', randomUUID());
  return body ? r.send(body) : r;
}

describe('coverage', () => {
  const isWrite = (k: string) => !k.startsWith('GET ');
  it('the seller table names every seller write route, and only real ones', () => {
    const real = routeKeys(createSellerRouter(OPEN_CONFIG as PolicyConfig, BOTH_REVIEW_PATHS)).filter(isWrite);
    expect([...new Set([...SELLER.map((r) => r.route), 'POST /seller/application'])].sort()).toEqual([...new Set(real)].sort());
  });
  it('the admin tables name every admin route, and only real ones', () => {
    const real = routeKeys(createAdminRouter(OPEN_CONFIG as PolicyConfig, { regNumberRequired: false }));
    expect(ADMIN_ROUTES.map((r) => r.route).sort()).toEqual(real.sort());
  });
  it('the hand-typed roles agree with the permission table in the code', () => {
    expect(PERMISSIONS['products.write']).toEqual(EDITORS);
    expect(PERMISSIONS['prices.write']).toEqual(EDITORS);
    expect(PERMISSIONS['store.profile.write']).toEqual(EDITORS);
    expect(PERMISSIONS['application.write']).toEqual(OWNER);
    expect(PERMISSIONS['inventory.adjust']).toEqual(EVERYONE);
  });
});

describe('seller writes: route x caller x store status', () => {
  let owner: Awaited<ReturnType<typeof applicant>>;
  let callers: [Role | 'NON_MEMBER' | 'ADMIN', Record<string, string>][];
  beforeAll(async () => {
    await resetDatabase();
    owner = await applicant();
    callers = [['STAFF', (await member(owner.sellerId, 'STAFF')).h], ['NON_MEMBER', (await customer()).h], ['ADMIN', (await adminUser()).h],
      ['MANAGER', (await member(owner.sellerId, 'MANAGER')).h], ['OWNER', owner.h]];
  });

  it.each(SELLER.map((r, i) => ({ ...r, title: `${i + 1}. ${r.route}${r.product ? ` on a ${r.product} product` : ''}` })))('$title', async (row) => {
    for (const status of ALL) {
      let f = await productIn(owner.sellerId, row.product ?? 'DRAFT');
      await clearLimit('*');
      for (const [who, h] of callers) {
        await setStore(owner.sellerId, { status, resubmissions: 0 });
        let expected: [number, string | undefined];
        if (who === 'ADMIN') expected = [403, 'ADMIN_ACCOUNT_NOT_ALLOWED'];
        else if (who === 'NON_MEMBER') expected = [404, 'NO_STORE'];
        else if (!row.roles.includes(who)) expected = [403, 'STORE_PERMISSION_DENIED'];
        else if (!row.stores.includes(status)) expected = [409, 'STORE_STATUS_NOT_ALLOWED'];
        else expected = [row.ok, undefined];
        const refused = expected[1] !== undefined;
        const before = refused ? await snapshot() : null;
        const res = await send(row.route, f, h, row.body?.(f));
        expect([res.status, res.body.code], `${row.route} as ${who} in ${status}: ${JSON.stringify(res.body).slice(0, 300)}`).toEqual(expected);
        if (refused) expect(await snapshot(), `${who} in ${status} changed something`).toEqual(before);
        else f = await productIn(owner.sellerId, row.product ?? 'DRAFT'); // the next caller gets an untouched product
      }
    }
  });

  it('POST /seller/application runs before a store exists: members of any role and status, admins, and a new customer', async () => {
    for (const status of ALL) {
      await setStore(owner.sellerId, { status });
      for (const [who, h] of callers) {
        await clearLimit('*');
        if (who === 'NON_MEMBER') continue;
        const res = await api().post('/api/v1/seller/application').set(h).send(applicationBody());
        expect([res.status, res.body.code], `${who} ${status}`).toEqual(who === 'ADMIN' ? [403, 'ADMIN_ACCOUNT_NOT_ALLOWED'] : [409, 'ALREADY_IN_STORE']);
      }
    }
    expect((await api().post('/api/v1/seller/application').set((await customer()).h).send(applicationBody())).status).toBe(201);
  });
});

// ---- Admin: no store roles anywhere in these tables ----

type ProductStatus = 'DRAFT' | 'PENDING_REVIEW' | 'ACTIVE' | 'REJECTED' | 'ARCHIVED';
const PRODUCT_STATUSES: ProductStatus[] = ['DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'ARCHIVED'];
const ADMIN_ROUTES: { route: string; body?: object }[] = [
  { route: 'GET /admin/sellers' }, { route: 'GET /admin/sellers/:sellerId' },
  { route: 'POST /admin/sellers/:sellerId/approve', body: { checklist: [1, 2, 3, 4, 5, 6] } },
  ...['reject', 'suspend', 'reinstate', 'close', 'reopen'].map((a) => ({ route: `POST /admin/sellers/:sellerId/${a}`, body: { reason: 'Test reason' } })),
  { route: 'GET /admin/products' }, { route: 'GET /admin/products/:productId' },
  ...['approve', 'reject', 'take-down'].map((a) => ({ route: `POST /admin/products/:productId/${a}`, body: { reason: 'Test reason' } })),
];
const PRODUCT_DECISIONS: { action: string; from: ProductStatus; stores: Status[]; to: ProductStatus }[] = [
  { action: 'approve', from: 'PENDING_REVIEW', stores: ['APPROVED'], to: 'ACTIVE' },
  { action: 'reject', from: 'PENDING_REVIEW', stores: ALL, to: 'REJECTED' },
  { action: 'take-down', from: 'ACTIVE', stores: ALL, to: 'REJECTED' },
];
const STORE_DECISIONS: { action: string; from: Status[]; to: Status; refused: string; resubmissions?: number }[] = [
  { action: 'approve', from: ['PENDING'], to: 'APPROVED', refused: 'STORE_STATUS_NOT_ALLOWED' },
  { action: 'reject', from: ['PENDING'], to: 'REJECTED', refused: 'STORE_STATUS_NOT_ALLOWED' },
  { action: 'suspend', from: ['APPROVED'], to: 'SUSPENDED', refused: 'STORE_STATUS_NOT_ALLOWED' },
  { action: 'reinstate', from: ['SUSPENDED'], to: 'APPROVED', refused: 'STORE_STATUS_NOT_ALLOWED' },
  { action: 'close', from: ['PENDING', 'REJECTED', 'APPROVED', 'SUSPENDED'], to: 'CLOSED', refused: 'STORE_STATUS_NOT_ALLOWED' },
  { action: 'reopen', from: ['REJECTED'], to: 'REJECTED', refused: 'NOT_REOPENABLE', resubmissions: 3 },
];

describe('admin routes', () => {
  beforeEach(resetDatabase);
  const noBypass = createApp({ config: { ADMIN_API_ENABLED: 'true', ADMIN_MFA_DEV_BYPASS: 'false' } });

  it('access: signed out, customer, store owner, admin without MFA; and nothing exists while the API is off', async () => {
    const o = await applicant();
    const f = await productIn(o.sellerId, 'PENDING_REVIEW');
    const c = await customer();
    const admin = await adminUser();
    const call = (server: typeof app, r: { route: string; body?: object }, h: Record<string, string>) => {
      const [method, path] = r.route.split(' ');
      const req = request(server)[method.toLowerCase() as 'get' | 'post'](`/api/v1${path.replace(':sellerId', o.sellerId).replace(':productId', f.id)}`).set(h);
      return r.body ? req.send(r.body) : req;
    };
    const before = await snapshot();
    for (const r of ADMIN_ROUTES) {
      expect((await call(noBypass, r, {})).status, r.route).toBe(401);
      for (const h of [c.h, o.h]) expect((await call(noBypass, r, h)).status, r.route).toBe(403);
      const noMfa = await call(noBypass, r, admin.h);
      expect([noMfa.status, noMfa.body.code], r.route).toEqual([403, 'ADMIN_MFA_REQUIRED']);
      const off = await call(app, r, admin.h); // the default test app has ADMIN_API_ENABLED=false
      expect([off.status, off.body.code], r.route).toEqual([404, 'ROUTE_NOT_FOUND']);
      if (r.route.startsWith('GET')) expect((await call(openApp, r, admin.h)).status, r.route).toBe(200);
    }
    expect(await snapshot()).toEqual(before);
  });

  it.each(PRODUCT_DECISIONS)('product $action: every product status x every store status', async (d) => {
    const o = await applicant();
    const admin = await adminUser();
    for (const store of ALL) for (const status of PRODUCT_STATUSES) {
      const f = await productIn(o.sellerId, status);
      await setStore(o.sellerId, { status: store });
      await clearLimit('*');
      const allowed = status === d.from && d.stores.includes(store);
      const before = allowed ? null : await snapshot();
      const res = await api().post(`/api/v1/admin/products/${f.id}/${d.action}`).set(admin.h).send({ reason: 'Test reason' });
      const at = `${d.action} ${status} in ${store}`;
      if (allowed) expect([res.status, res.body.data?.status], at).toEqual([200, d.to]);
      else {
        expect([res.status, res.body.code], at).toEqual([409, status === d.from ? 'STORE_STATUS_NOT_ALLOWED' : 'PRODUCT_STATUS_NOT_ALLOWED']);
        expect(await snapshot(), at).toEqual(before);
      }
    }
  });

  it.each(STORE_DECISIONS)('store $action: every store status', async (d) => {
    const o = await applicant();
    const admin = await adminUser();
    const body = d.action === 'approve' ? { checklist: [1, 2, 3, 4, 5, 6] } : { reason: 'Test reason' };
    for (const status of ALL) {
      await setStore(o.sellerId, { status, resubmissions: d.resubmissions ?? 0 });
      const allowed = d.from.includes(status);
      const before = allowed ? null : await snapshot();
      const res = await api().post(`/api/v1/admin/sellers/${o.sellerId}/${d.action}`).set(admin.h).send(body);
      if (allowed) expect([res.status, res.body.data?.status], `${d.action} ${status}`).toEqual([200, d.to]);
      else {
        expect([res.status, res.body.code], `${d.action} ${status}`).toEqual([409, d.refused]);
        expect(await snapshot()).toEqual(before);
      }
    }
  });

  it('store decisions with their own conditions: missing checklist item, fewer than 3 resubmissions', async () => {
    const o = await applicant();
    const admin = await adminUser();
    const post = (action: string, body: object) => api().post(`/api/v1/admin/sellers/${o.sellerId}/${action}`).set(admin.h).send(body);
    expect((await post('approve', { checklist: [1, 2, 3, 4, 5] })).body.code).toBe('CHECKLIST_INCOMPLETE');
    await setStore(o.sellerId, { status: 'REJECTED', resubmissions: 2 });
    expect((await post('reopen', { reason: 'Test reason' })).body.code).toBe('NOT_REOPENABLE');
  });

  it('ids: 422 for a malformed id (step 2 behaviour), 404 for an unknown one; a reason is required', async () => {
    const o = await applicant();
    const admin = await adminUser();
    const f = await productIn(o.sellerId, 'PENDING_REVIEW');
    const post = (id: string, action: string, body?: object) => api().post(`/api/v1/admin/products/${id}/${action}`).set(admin.h).send(body);
    expect((await post('nope', 'approve')).status).toBe(422);
    expect((await post(randomUUID(), 'approve')).status).toBe(404);
    expect((await post(f.id, 'reject', {})).status).toBe(422);
    expect((await pool.query('SELECT status FROM products WHERE id = $1', [f.id])).rows[0].status).toBe('PENDING_REVIEW');
  });
});
