/**
 * Seller store guard (seller portal 5.1 to 5.4): route table (S1), roles x routes and status x write routes compared
 * with the permission table (S2), D8 at the guard, the store comes from the session, 404 for another store's rows,
 * and the re-check under lock when a suspension or member change lands between the guard and the write.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import express, { type Express } from 'express';
import { db, pool } from '../src/db/client.js';
import { app, closeConnections, resetDatabase } from './helpers.js';
import { makeCategory, makeProduct } from './fixtures.js';
import { PERMISSIONS, roleAllows, type Permission, type StoreRole, type StoreStatus } from '../src/modules/seller/permissions.js';
import { UNGUARDED_SELLER_ROUTES, createSellerRouter } from '../src/modules/seller/seller.routes.js';
import { findMembership, findStoreProduct, lockStoreForWrite } from '../src/modules/seller/store-context.js';
import * as seller from '../src/modules/seller/seller.service.js';
import * as review from '../src/modules/admin/sellers.service.js';
import { requireAuth } from '../src/middleware/auth.js';
import {
  adminApp, adminUser, adminWithMembership, api, applicant, applicationBody, auditRows, BOTH_REVIEW_PATHS, clearLimit, customer,
  member, OPEN_CONFIG, openApp, setStore, storeRow, waitUntilBlocked,
} from './seller-helpers.js';
import type { PolicyConfig } from '../src/config/sellerPolicy.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

type Handle = ((...a: unknown[]) => unknown) & { permission?: Permission | Permission[]; statuses?: StoreStatus[] | null; role?: string; limitName?: string };
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: Handle }[] }; handle: Handle & { stack?: Layer[] } };
type RouteInfo = { key: string; handlers: Handle[]; names: string[] };

/** Every route of an Express app, walking nested routers (seller and admin routes use full paths on their routers) */
function routesOf(a: Express): RouteInfo[] {
  const out: RouteInfo[] = [];
  const walk = (stack: Layer[]) => {
    for (const l of stack) {
      if (l.route) {
        const handlers = l.route.stack.map((s) => s.handle);
        for (const m of Object.keys(l.route.methods)) {
          out.push({ key: `${m.toUpperCase()} ${l.route.path}`, handlers, names: handlers.map((h) => h.name) });
        }
      } else if (l.handle.stack) walk(l.handle.stack);
    }
  };
  walk((a as unknown as { router: { stack: Layer[] } }).router.stack);
  return out;
}

/** S1 route-table rule: what is wrong with the /seller routes of an app (empty when correct) */
function sellerRouteProblems(a: Express): string[] {
  const problems: string[] = [];
  for (const r of routesOf(a).filter((x) => x.key.split(' ')[1].startsWith('/seller'))) {
    const at = (n: string) => r.names.indexOf(n);
    if (at('requireAuth') !== 0) problems.push(`${r.key}: requireAuth is not first`);
    if ((UNGUARDED_SELLER_ROUTES as readonly string[]).includes(r.key)) continue;
    if (at('loadStoreContext') !== 1) problems.push(`${r.key}: loadStoreContext missing or not right after requireAuth`);
    if (at('requireStorePermission') !== 2) problems.push(`${r.key}: requireStorePermission missing or not right after loadStoreContext`);
  }
  return problems;
}

describe('route table (S1, S2)', () => {
  it('every /seller route except the named application route has requireAuth, loadStoreContext, requireStorePermission in that order', () => {
    const routes = routesOf(app).filter((r) => r.key.includes(' /seller'));
    expect(routes.length).toBe(28); // every one is listed with its permission below
    expect(sellerRouteProblems(app)).toEqual([]);
    const create = routes.find((r) => r.key === 'POST /seller/application')!;
    expect(create.names.slice(0, 2)).toEqual(['requireAuth', 'requireVerifiedEmail']);
    expect(create.handlers.find((h) => h.limitName)?.limitName).toBe('SELLER_APPLY');
  });

  it('the check fails for a seller route that lacks the guard', () => {
    const bad = express();
    const r = express.Router();
    r.get('/seller/secret', requireAuth, (_q, s) => { s.end(); });
    bad.use('/api/v1', createSellerRouter(OPEN_CONFIG as PolicyConfig, BOTH_REVIEW_PATHS), r);
    expect(sellerRouteProblems(bad)).toEqual([
      'GET /seller/secret: loadStoreContext missing or not right after requireAuth',
      'GET /seller/secret: requireStorePermission missing or not right after loadStoreContext',
    ]);
  });

  it('each route uses the permission, statuses and rate limit the design gives it', () => {
    const drafts = ['PENDING', 'REJECTED', 'APPROVED'];
    const row = (permission: string | string[], statuses: string[] | null, limit = 'SELLER_WRITE') => ({ permission, statuses, limit });
    const table = Object.fromEntries(routesOf(app).filter((r) => r.key.includes(' /seller')).map((r) => {
      const guard = r.handlers.find((h) => h.permission);
      return [r.key, { permission: guard?.permission ?? null, statuses: guard?.statuses ?? null, limit: r.handlers.find((h) => h.limitName)?.limitName }];
    }));
    expect(table).toEqual({
      'POST /seller/application': { permission: null, statuses: null, limit: 'SELLER_APPLY' },
      'GET /seller/application': { permission: 'store.read', statuses: null, limit: 'SELLER_READ' },
      'PATCH /seller/application': { permission: 'application.write', statuses: ['PENDING', 'REJECTED'], limit: 'SELLER_WRITE' },
      'POST /seller/application/resubmit': { permission: 'application.write', statuses: ['REJECTED'], limit: 'SELLER_APPLY' },
      'GET /seller/store': { permission: 'store.read', statuses: null, limit: 'SELLER_READ' },
      'PATCH /seller/store': row('store.profile.write', drafts),
      'GET /seller/products': row('store.read', null, 'SELLER_READ'),
      'GET /seller/products/:productId': row('store.read', null, 'SELLER_READ'),
      'POST /seller/products': row('products.write', drafts),
      'PATCH /seller/products/:productId': row('products.write', drafts),
      'POST /seller/products/:productId/submit': row('products.write', ['APPROVED']),
      'POST /seller/products/:productId/withdraw': row('products.write', ['APPROVED']),
      'POST /seller/products/:productId/restore': row('products.write', ['APPROVED']),
      'POST /seller/products/:productId/archive': row('products.write', drafts),
      'POST /seller/products/:productId/colors': row('products.write', drafts),
      'PATCH /seller/products/:productId/colors/:colorId': row('products.write', drafts),
      'DELETE /seller/products/:productId/colors/:colorId': row('products.write', drafts),
      'POST /seller/products/:productId/sizes': row('products.write', drafts),
      'PATCH /seller/products/:productId/sizes/:sizeId': row('products.write', drafts),
      'DELETE /seller/products/:productId/sizes/:sizeId': row('products.write', drafts),
      'POST /seller/products/:productId/images': row('products.write', drafts),
      'PATCH /seller/products/:productId/images/:imageId': row('products.write', drafts),
      'DELETE /seller/products/:productId/images/:imageId': row('products.write', drafts),
      'POST /seller/products/:productId/variants': row('products.write', drafts),
      'PATCH /seller/variants/:variantId': row(['products.write', 'prices.write'], drafts),
      'GET /seller/inventory': row('store.read', null, 'SELLER_READ'),
      'POST /seller/variants/:variantId/stock-adjustments': row('inventory.adjust', drafts, 'SELLER_STOCK'),
      'GET /seller/variants/:variantId/stock-movements': row('store.read', null, 'SELLER_READ'),
    });
  });

  it('admin routes: requireAuth, requireRole(ADMIN), requireAdminMfa first, in that order; writes then ADMIN_WRITE', () => {
    const routes = routesOf(adminApp).filter((r) => r.key.includes(' /admin'));
    expect(routes.length).toBe(13); // 8 for stores, 5 for products
    for (const r of routes) {
      expect(r.names.slice(0, 3), r.key).toEqual(['requireAuth', 'requireRole', 'requireAdminMfa']);
      expect(r.handlers[1].role, r.key).toBe('ADMIN');
      if (r.key.startsWith('POST')) expect(r.handlers[3].limitName, r.key).toBe('ADMIN_WRITE');
    }
  });

  it('the permission table is the one in 5.3', () => {
    expect(PERMISSIONS).toEqual({
      'store.read': ['OWNER', 'MANAGER', 'STAFF'], 'store.profile.write': ['OWNER', 'MANAGER'], 'members.manage': ['OWNER'],
      'products.write': ['OWNER', 'MANAGER'], 'prices.write': ['OWNER', 'MANAGER'], 'inventory.adjust': ['OWNER', 'MANAGER', 'STAFF'],
      'orders.fulfil': ['OWNER', 'MANAGER', 'STAFF'], 'activity.read': ['OWNER', 'MANAGER'], 'application.write': ['OWNER'],
      'store.close': ['OWNER'],
    });
  });
});

describe('every route x every caller (S2)', () => {
  type Caller = StoreRole | 'NON_MEMBER' | 'ADMIN';
  const routes: { key: string; permission: Permission | null; statusFor: StoreStatus; send: (h: Record<string, string>) => Promise<{ status: number; body: { code?: string } }> }[] = [
    { key: 'GET /seller/application', permission: 'store.read', statusFor: 'PENDING', send: (h) => api().get('/api/v1/seller/application').set(h) },
    { key: 'PATCH /seller/application', permission: 'application.write', statusFor: 'PENDING', send: (h) => api().patch('/api/v1/seller/application').set(h).send({ city: 'Yaba' }) },
    { key: 'POST /seller/application/resubmit', permission: 'application.write', statusFor: 'REJECTED', send: (h) => api().post('/api/v1/seller/application/resubmit').set(h) },
    { key: 'GET /seller/store', permission: 'store.read', statusFor: 'APPROVED', send: (h) => api().get('/api/v1/seller/store').set(h) },
    { key: 'POST /seller/application', permission: null, statusFor: 'PENDING', send: (h) => api().post('/api/v1/seller/application').set(h).send(applicationBody()) },
  ];

  it.each(routes)('$key', async (route) => {
    const owner = await applicant();
    await setStore(owner.sellerId, { status: route.statusFor });
    const callers: Record<Caller, { h: Record<string, string> }> = {
      OWNER: owner, MANAGER: await member(owner.sellerId, 'MANAGER'), STAFF: await member(owner.sellerId, 'STAFF'),
      NON_MEMBER: await customer(), ADMIN: await adminUser(),
    };
    for (const [who, c] of Object.entries(callers) as [Caller, { h: Record<string, string> }][]) {
      await clearLimit('SELLER_APPLY');
      const res = await route.send(c.h);
      let expected: [number, string | undefined];
      if (who === 'ADMIN') expected = [403, 'ADMIN_ACCOUNT_NOT_ALLOWED'];
      else if (route.permission === null) expected = who === 'NON_MEMBER' ? [201, undefined] : [409, 'ALREADY_IN_STORE'];
      else if (who === 'NON_MEMBER') expected = [404, 'NO_STORE'];
      else if (!roleAllows(who, route.permission)) expected = [403, 'STORE_PERMISSION_DENIED'];
      else expected = [200, undefined];
      expect([res.status, res.body.code], `${route.key} as ${who}`).toEqual(expected);
      if (who === 'OWNER' && route.key.includes('resubmit')) await setStore(owner.sellerId, { status: 'REJECTED' });
    }
  });
});

describe('every write route x every store status (S2, 3.2)', () => {
  const statuses: StoreStatus[] = ['PENDING', 'REJECTED', 'APPROVED', 'SUSPENDED', 'CLOSED'];
  const writes: { key: string; allowed: StoreStatus[]; send: (h: Record<string, string>) => Promise<{ status: number; body: { code?: string } }> }[] = [
    { key: 'PATCH /seller/application', allowed: ['PENDING', 'REJECTED'], send: (h) => api().patch('/api/v1/seller/application').set(h).send({ city: `C${Math.random()}`.slice(0, 10) }) },
    { key: 'POST /seller/application/resubmit', allowed: ['REJECTED'], send: (h) => api().post('/api/v1/seller/application/resubmit').set(h) },
  ];
  it.each(writes)('$key', async (w) => {
    const owner = await applicant();
    for (const st of statuses) {
      await setStore(owner.sellerId, { status: st, resubmissions: 0 });
      await clearLimit('SELLER_APPLY');
      const res = await w.send(owner.h);
      if (w.allowed.includes(st)) expect(res.status, `${w.key} in ${st}`).toBe(200);
      else expect([res.status, res.body.code], `${w.key} in ${st}`).toEqual([409, 'STORE_STATUS_NOT_ALLOWED']);
    }
  });

  it('reads work in every status', async () => {
    const owner = await applicant();
    for (const st of statuses) {
      await setStore(owner.sellerId, { status: st });
      expect((await api().get('/api/v1/seller/store').set(owner.h)).status, st).toBe(200);
      expect((await api().get('/api/v1/seller/application').set(owner.h)).status, st).toBe(200);
    }
  });
});

describe('D8 at the store guard (S1)', () => {
  it('an ADMIN account is refused even with a membership row inserted directly', async () => {
    const owner = await applicant();
    const admin = await adminWithMembership(owner.sellerId);
    const { rows } = await pool.query(`SELECT u.role, m.role AS member_role FROM users u JOIN seller_members m ON m.user_id = u.id WHERE u.id = $1`, [admin.user.id]);
    expect(rows).toEqual([{ role: 'ADMIN', member_role: 'STAFF' }]);
    for (const path of ['/api/v1/seller/application', '/api/v1/seller/store']) {
      const res = await api().get(path).set(admin.h);
      expect([res.status, res.body.code], path).toEqual([403, 'ADMIN_ACCOUNT_NOT_ALLOWED']);
    }
  });
});

describe('the store comes from the session; other stores answer 404 (S1, 5.1 rules 1 and 2)', () => {
  it('GET /seller/store shows only the caller\'s store, whatever the query says', async () => {
    const a = await applicant();
    const b = await applicant();
    const res = await api().get(`/api/v1/seller/store?sellerId=${b.sellerId}&storeId=${b.sellerId}`).set(a.h);
    expect(res.status).toBe(200);
    expect(res.body.data.sellerId).toBe(a.sellerId);
    expect(res.body.data).toMatchObject({ role: 'OWNER', quotas: { products: { used: 0, limit: 1000 }, membersAndInvitations: { used: 1, limit: 10 } } });
    expect(JSON.stringify(res.body.data)).not.toContain(b.sellerId);
  });

  it('a scoped lookup answers another store\'s row exactly like a missing row (404, never 403)', async () => {
    const a = await applicant();
    const b = await applicant();
    const cat = await makeCategory();
    const { product: pa } = await makeProduct(a.sellerId, cat.id, 'a-bag', [{ price: 1000 }]);
    const { product: pb } = await makeProduct(b.sellerId, cat.id, 'b-bag', [{ price: 1000 }]);
    expect(await findStoreProduct(db, a.sellerId, pa.id)).toMatchObject({ id: pa.id });
    const other = await findStoreProduct(db, a.sellerId, pb.id).catch((e) => e);
    const missing = await findStoreProduct(db, a.sellerId, randomUUID()).catch((e) => e);
    expect([other.status, other.code, other.message]).toEqual([404, 'NOT_FOUND', 'Product not found.']);
    expect([missing.status, missing.code, missing.message]).toEqual([other.status, other.code, other.message]);
    for (const lock of ['share', 'update'] as const) {
      await db.transaction(async (tx) => {
        expect((await findStoreProduct(tx, a.sellerId, pb.id, lock).catch((e) => e)).status).toBe(404);
      });
    }
  });
});

describe('writes check again under a lock (5.1 rule 4)', () => {
  const actor = { userId: null, ip: '127.0.0.1' };

  it('a suspension that commits after the guard ran stops the write (stale context)', async () => {
    const a = await applicant();
    const ctx = (await findMembership(a.user.id))!;
    expect(ctx.status).toBe('PENDING');
    await setStore(a.sellerId, { status: 'APPROVED' });
    await review.suspendSeller(a.sellerId, actor, { reason: 'Counterfeit reports' });
    const err = await seller.updateApplication(ctx, actor, { city: 'Yaba' }).catch((e) => e);
    expect([err.status, err.code]).toEqual([409, 'STORE_STATUS_NOT_ALLOWED']);
    expect((await storeRow(a.sellerId)).business_city).toBe('Ikeja');
  });

  it('a member removed or demoted after the guard ran cannot write', async () => {
    const a = await applicant();
    const m = await member(a.sellerId, 'MANAGER');
    const ctx = (await findMembership(m.user.id))!;
    await pool.query(`UPDATE seller_members SET role = 'STAFF' WHERE user_id = $1`, [m.user.id]);
    const demoted = await db.transaction((tx) => lockStoreForWrite(tx, ctx, 'store.profile.write')).catch((e) => e);
    expect([demoted.status, demoted.code]).toEqual([403, 'STORE_PERMISSION_DENIED']);
    await pool.query(`DELETE FROM seller_members WHERE user_id = $1`, [m.user.id]);
    const removed = await db.transaction((tx) => lockStoreForWrite(tx, ctx, 'store.read')).catch((e) => e);
    expect([removed.status, removed.code]).toEqual([404, 'NO_STORE']);
  });

  it('two edits of one application run one after the other: the second waits for the first, and both are saved', async () => {
    const a = await applicant();
    const ctx = (await findMembership(a.user.id))!;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const holding = new Promise<void>((r) => { locked = r; });
    let secondLocked = false;
    const first = seller.updateApplication(ctx, actor, { city: 'Yaba' }, { afterLock: async () => { locked(); await gate; } });
    await holding;
    const second = seller.updateApplication(ctx, actor, { state: 'Ogun' }, { afterLock: async () => { secondLocked = true; } });
    await waitUntilBlocked();
    const lockedTogether = secondLocked;
    release();
    const results = await Promise.allSettled([first, second]);
    // With a shared lock both edits hold the row, then each waits for the other to update it: a deadlock
    expect(lockedTogether).toBe(false);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await storeRow(a.sellerId)).toMatchObject({ business_city: 'Yaba', business_state: 'Ogun' });
    expect((await auditRows(a.sellerId, 'seller_application_updated')).map((r) => r.meta.fields)).toEqual([['city'], ['state']]);
  });

  it('two edits sent at the same moment through the API both succeed, every time (no deadlock, no 500)', async () => {
    const a = await applicant();
    for (let i = 0; i < 15; i++) {
      const [r1, r2] = await Promise.all([{ city: `Town ${i}` }, { state: `State ${i}` }].map((body) =>
        api().patch('/api/v1/seller/application').set(a.h).send(body)));
      expect([r1.status, r2.status], `round ${i}`).toEqual([200, 200]);
      expect(await storeRow(a.sellerId)).toMatchObject({ business_city: `Town ${i}`, business_state: `State ${i}` });
    }
    expect(await auditRows(a.sellerId, 'seller_application_updated')).toHaveLength(30);
  });

  it('write first: a suspension waits for the write transaction (FOR UPDATE against FOR SHARE), then applies', async () => {
    const a = await applicant();
    const ctx = (await findMembership(a.user.id))!;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const holding = new Promise<void>((r) => { locked = r; });
    const order: string[] = [];
    const edit = seller.updateApplication(ctx, actor, { city: 'Yaba' }, { afterLock: async () => { locked(); await gate; } })
      .then(() => order.push('edit committed'));
    await holding;
    const reject = review.rejectSeller(a.sellerId, actor, { reason: 'Incomplete details' }).then(() => order.push('reject committed'));
    await waitUntilBlocked();
    expect(order).toEqual([]); // the reject is waiting for the store row
    release();
    await Promise.all([edit, reject]);
    expect(order).toEqual(['edit committed', 'reject committed']);
    expect(await storeRow(a.sellerId)).toMatchObject({ status: 'REJECTED', business_city: 'Yaba' });
  });

  it('suspension first: the write waits for it, then sees SUSPENDED and refuses', async () => {
    const a = await applicant();
    await setStore(a.sellerId, { status: 'APPROVED' });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const holding = new Promise<void>((r) => { locked = r; });
    const suspend = review.suspendSeller(a.sellerId, actor, { reason: 'Reports' }, { afterLock: async () => { locked(); await gate; } });
    await holding;
    let settled = false;
    const write = db.transaction((tx) => lockStoreForWrite(tx, { sellerId: a.sellerId, userId: a.user.id }, 'store.read', { statuses: ['APPROVED'] }))
      .catch((e) => e).finally(() => { settled = true; });
    await waitUntilBlocked();
    expect(settled).toBe(false); // waiting for the suspension's FOR UPDATE
    release();
    await suspend;
    const err = await write;
    expect([err.status, err.code, err.extra?.storeStatus]).toEqual([409, 'STORE_STATUS_NOT_ALLOWED', 'SUSPENDED']);
  });
});

describe('openApp is only for tests', () => {
  it('server.ts builds the app without options', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8')).toMatch(/createApp\(\);/);
    expect(openApp).not.toBe(app);
  });
});
