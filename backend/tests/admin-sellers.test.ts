/**
 * Admin seller review (seller portal 3.1, 3.3, 6.6, 6.6a, 9.1, 9.2): the production boundary (S2), the approval
 * checklist, reject, suspend, reinstate, close (D3), reopen, audit rows and emails in the same transaction (S6).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { pool } from '../src/db/client.js';
import { createApp } from '../src/app.js';
import { adminMfaPolicy, type PolicyConfig } from '../src/config/sellerPolicy.js';
import { logger } from '../src/shared/logger.js';
import * as review from '../src/modules/admin/sellers.service.js';
import { createOutboxWorker } from '../src/modules/outbox/worker.js';
import type { OutgoingMail } from '../src/modules/outbox/adapters.js';
import { app, closeConnections, makeUser, resetDatabase } from './helpers.js';
import { makeCategory, makeOrder, makeProduct } from './fixtures.js';
import { adminApp, adminUser, applicant, applicationBody, auditRows, clearLimit, customer, outboxRows, setStore, storeRow } from './seller-helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);
afterEach(() => { vi.restoreAllMocks(); });

const ALL = [1, 2, 3, 4, 5, 6];
const ADMIN_PATHS = (id: string): [string, string, object?][] => [
  ['get', '/api/v1/admin/sellers'],
  ['get', `/api/v1/admin/sellers/${id}`],
  ['post', `/api/v1/admin/sellers/${id}/approve`, { checklist: ALL }],
  ['post', `/api/v1/admin/sellers/${id}/reject`, { reason: 'Incomplete' }],
  ['post', `/api/v1/admin/sellers/${id}/suspend`, { reason: 'Reports' }],
  ['post', `/api/v1/admin/sellers/${id}/reinstate`],
  ['post', `/api/v1/admin/sellers/${id}/close`, { reason: 'Owner asked' }],
  ['post', `/api/v1/admin/sellers/${id}/reopen`, { reason: 'Second look' }],
];
const call = (a: Parameters<typeof request>[0], [m, path, body]: [string, string, object?], h: Record<string, string> = {}) => {
  const r = (request(a) as unknown as Record<string, (p: string) => request.Test>)[m](path).set(h);
  return body ? r.send(body) : r;
};
const admin = (h: Record<string, string>) => ({
  post: (path: string, body?: object) => request(adminApp).post(`/api/v1/admin/sellers${path}`).set(h).send(body ?? {}),
  get: (path: string) => request(adminApp).get(`/api/v1/admin/sellers${path}`).set(h),
});

describe('production boundary (6.6a)', () => {
  it('admin API disabled (the default): every admin path is the normal 404, for admins too', async () => {
    const a = await adminUser();
    const st = await applicant();
    for (const p of [...ADMIN_PATHS(st.sellerId), ['post', `/api/v1/admin/products/${randomUUID()}/approve`, {}] as [string, string, object]]) {
      const res = await call(app, p, a.h);
      const unknown = await call(app, [p[0], '/api/v1/no-such-path', p[2]], a.h);
      expect([res.status, res.body.code], p[1]).toEqual([404, unknown.body.code]);
      expect(unknown.body.code).toBe('ROUTE_NOT_FOUND');
    }
  });

  it('enabled without the bypass: every admin route answers 403 ADMIN_MFA_REQUIRED, even for an admin; nothing changes', async () => {
    const noBypass = createApp({ config: { ADMIN_API_ENABLED: 'true' } });
    const a = await adminUser();
    const c = await customer();
    const st = await applicant();
    for (const p of ADMIN_PATHS(st.sellerId)) {
      expect([(await call(noBypass, p, a.h)).status, (await call(noBypass, p, a.h)).body.code], p[1]).toEqual([403, 'ADMIN_MFA_REQUIRED']);
      expect((await call(noBypass, p, c.h)).body.code, p[1]).toBe('FORBIDDEN'); // role check comes before MFA
      expect((await call(noBypass, p)).status, p[1]).toBe(401);
    }
    expect((await storeRow(st.sellerId)).status).toBe('PENDING');
  });

  it('the middleware and startup give the same answer for every development and test combination', async () => {
    const a = await adminUser();
    for (const nodeEnv of ['development', 'test'] as const) for (const api of ['true', 'false'] as const) for (const bypass of ['true', 'false'] as const) {
      const c: Partial<PolicyConfig> = { NODE_ENV: nodeEnv, DEPLOY_ENV: nodeEnv, ADMIN_API_ENABLED: api, ADMIN_MFA_DEV_BYPASS: bypass };
      const policy = adminMfaPolicy({ ...(c as PolicyConfig), SELLER_APPLICATIONS_ENABLED: 'false', SELLER_REG_NUMBER_REQUIRED: 'false' });
      expect(policy.startupError).toBeNull();
      const res = await request(createApp({ config: c })).get('/api/v1/admin/sellers').set(a.h);
      const expected = api === 'false' ? 404 : policy.adminCanPass ? 200 : 403;
      expect(res.status, JSON.stringify(c)).toBe(expected);
    }
  });

  it('the bypass logs a warning on every admin request', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const a = await adminUser();
    await request(adminApp).get('/api/v1/admin/sellers').set(a.h);
    await request(adminApp).get('/api/v1/admin/sellers').set(a.h);
    expect(warn.mock.calls.filter((c) => String(c[1]).includes('ADMIN MFA BYPASS ACTIVE'))).toHaveLength(2);
  });
});

describe('list and detail', () => {
  it('lists by status with paging; detail shows the owner account; unknown id 404, bad id 422', async () => {
    const a = await adminUser();
    const s1 = await applicant();
    const s2 = await applicant();
    await setStore(s2.sellerId, { status: 'REJECTED' });
    const pending = await admin(a.h).get('?status=PENDING');
    expect(pending.status).toBe(200);
    expect(pending.body.data.items.map((r: { sellerId: string }) => r.sellerId)).toEqual([s1.sellerId]);
    expect(pending.body.data).toMatchObject({ total: 1, page: 1, totalPages: 1 });
    const all = await admin(a.h).get('?pageSize=1&page=2');
    expect(all.body.data).toMatchObject({ total: 2, totalPages: 2 });
    expect(all.body.data.items).toHaveLength(1);
    const d = await admin(a.h).get(`/${s1.sellerId}`);
    expect(d.body.data).toMatchObject({ sellerId: s1.sellerId, ownerUserId: s1.user.id, ownerEmail: s1.user.email, ownerEmailVerified: true, ownerAccountStatus: 'ACTIVE', memberCount: 1 });
    expect((await admin(a.h).get(`/${randomUUID()}`)).status).toBe(404);
    expect((await admin(a.h).get('/not-a-uuid')).status).toBe(422);
    expect((await admin(a.h).get('?status=OPEN')).status).toBe(422);
  });
});

describe('approve (3.3 checklist)', () => {
  it('needs all six items checked; 422 names the missing ones; nothing changes', async () => {
    const a = await adminUser();
    const st = await applicant();
    const res = await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: [1, 3, 4, 6] });
    expect([res.status, res.body.code, res.body.missing]).toEqual([422, 'CHECKLIST_INCOMPLETE', [2, 5]]);
    expect((await admin(a.h).post(`/${st.sellerId}/approve`, {})).status).toBe(422);
    expect((await storeRow(st.sellerId)).status).toBe('PENDING');
    expect(await auditRows(st.sellerId, 'seller_approved')).toHaveLength(0);
  });

  it('approves with the default 10% rate, records reviewer, checklist and audit row, queues the email', async () => {
    const a = await adminUser();
    const st = await applicant();
    const res = await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: [6, 5, 4, 3, 2, 1] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'APPROVED', commissionBps: 1000, reviewedBy: a.user.id, statusReason: null });
    expect(res.body.data.approvedAt).toBeTruthy();
    const [row] = await auditRows(st.sellerId, 'seller_approved');
    expect(row).toMatchObject({ userId: a.user.id, meta: { from: 'PENDING', checklist: ALL, commissionBps: 1000, registrationNumber: 'provided', regNumberRequired: false } });
    expect((await outboxRows(st.sellerId)).map((r) => r.type)).toEqual(['seller.application_received', 'seller.approved']);
  });

  it('commission rate 0 to 10000 (6.6b)', async () => {
    const a = await adminUser();
    const st = await applicant();
    for (const bad of [-1, 10_001, 12.5]) expect((await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL, commissionBps: bad })).status).toBe(422);
    expect((await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL, commissionBps: 1500 })).body.data.commissionBps).toBe(1500);
  });

  it('only from PENDING (409)', async () => {
    const a = await adminUser();
    const st = await applicant();
    for (const status of ['APPROVED', 'REJECTED', 'SUSPENDED', 'CLOSED']) {
      await setStore(st.sellerId, { status });
      const res = await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL });
      expect([res.status, res.body.code], status).toEqual([409, 'STORE_STATUS_NOT_ALLOWED']);
    }
    expect((await admin(a.h).post(`/${randomUUID()}/approve`, { checklist: ALL })).status).toBe(404);
  });

  it('item 2, SELLER_REG_NUMBER_REQUIRED=false: a registered business with no number passes; the audit row says so', async () => {
    const a = await adminUser();
    const st = await applicant(applicationBody({ registrationNumber: undefined }));
    expect((await storeRow(st.sellerId)).business_reg_number).toBeNull();
    const res = await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL });
    expect(res.status).toBe(200);
    expect((await auditRows(st.sellerId, 'seller_approved'))[0].meta).toMatchObject({ registrationNumber: 'registration number not provided', regNumberRequired: false });
  });

  it('item 2, SELLER_REG_NUMBER_REQUIRED=true: the same application fails item 2; an individual or a given number passes', async () => {
    const strict = createApp({ config: { ADMIN_API_ENABLED: 'true', ADMIN_MFA_DEV_BYPASS: 'true', SELLER_REG_NUMBER_REQUIRED: 'true' } });
    const a = await adminUser();
    const noNumber = await applicant(applicationBody({ registrationNumber: undefined }));
    const res = await request(strict).post(`/api/v1/admin/sellers/${noNumber.sellerId}/approve`).set(a.h).send({ checklist: ALL });
    expect([res.status, res.body.code, res.body.failedItems]).toEqual([422, 'CHECKLIST_FAILED', [2]]);
    expect((await storeRow(noNumber.sellerId)).status).toBe('PENDING');
    const individual = await applicant(applicationBody({ registrationNumber: undefined, businessType: 'INDIVIDUAL' }));
    expect((await request(strict).post(`/api/v1/admin/sellers/${individual.sellerId}/approve`).set(a.h).send({ checklist: ALL })).status).toBe(200);
    const numbered = await applicant();
    expect((await request(strict).post(`/api/v1/admin/sellers/${numbered.sellerId}/approve`).set(a.h).send({ checklist: ALL })).status).toBe(200);
  });

  it('item 2: a stored number not in the CAC form fails', async () => {
    const a = await adminUser();
    const st = await applicant();
    await pool.query(`UPDATE sellers SET business_reg_number = 'rc 12' WHERE id = $1`, [st.sellerId]);
    expect((await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL })).body.failedItems).toEqual([2]);
  });

  it('items 3 and 6: the owner account must be ACTIVE with a verified email', async () => {
    const a = await adminUser();
    const st = await applicant();
    await pool.query(`UPDATE users SET status = 'SUSPENDED' WHERE id = $1`, [st.user.id]);
    expect((await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL })).body.failedItems).toEqual([6]);
    await pool.query(`UPDATE users SET status = 'ACTIVE', email_verified_at = NULL WHERE id = $1`, [st.user.id]);
    expect((await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL })).body.failedItems).toEqual([3, 6]);
    await pool.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [st.user.id]);
    expect((await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL })).status).toBe(200);
  });
});

describe('reject, suspend, reinstate', () => {
  it('reject: reason required, shown to the owner, failed items recorded, email says how many resubmissions are left', async () => {
    const a = await adminUser();
    const st = await applicant();
    expect((await admin(a.h).post(`/${st.sellerId}/reject`, {})).status).toBe(422);
    const res = await admin(a.h).post(`/${st.sellerId}/reject`, { reason: 'The description does not say what you sell.', failedItems: [5, 1, 5] });
    expect(res.body.data).toMatchObject({ status: 'REJECTED', statusReason: 'The description does not say what you sell.' });
    expect((await auditRows(st.sellerId, 'seller_rejected'))[0].meta).toMatchObject({ failedItems: [1, 5], resubmissions: 0 });
    expect((await outboxRows(st.sellerId)).at(-1)).toMatchObject({ type: 'seller.rejected', payload: { resubmissionsLeft: 3 } });
    const own = await request(app).get('/api/v1/seller/application').set(st.h);
    expect(own.body.data).toMatchObject({ status: 'REJECTED', statusReason: 'The description does not say what you sell.', resubmissionsLeft: 3 });
    expect((await admin(a.h).post(`/${st.sellerId}/reject`, { reason: 'again' })).status).toBe(409);
  });

  it('suspend hides products from the catalogue at once; reinstate shows them again (existing rules)', async () => {
    const a = await adminUser();
    const st = await applicant();
    await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL });
    const cat = await makeCategory();
    await makeProduct(st.sellerId, cat.id, 'ankara-tote', [{ price: 15000 }]);
    const listed = async () => (await request(app).get('/api/v1/products')).body.data.items?.some((p: { slug: string }) => p.slug === 'ankara-tote')
      ?? JSON.stringify((await request(app).get('/api/v1/products')).body).includes('ankara-tote');
    expect(await listed()).toBe(true);
    expect((await admin(a.h).post(`/${st.sellerId}/suspend`, {})).status).toBe(422);
    const s1 = await admin(a.h).post(`/${st.sellerId}/suspend`, { reason: 'Counterfeit reports' });
    expect(s1.body.data).toMatchObject({ status: 'SUSPENDED', statusReason: 'Counterfeit reports' });
    expect(await listed()).toBe(false);
    expect((await admin(a.h).post(`/${st.sellerId}/suspend`, { reason: 'again' })).status).toBe(409);
    const r = await admin(a.h).post(`/${st.sellerId}/reinstate`);
    expect(r.body.data).toMatchObject({ status: 'APPROVED', statusReason: null });
    expect(await listed()).toBe(true);
    expect((await admin(a.h).post(`/${st.sellerId}/reinstate`)).status).toBe(409);
    expect((await auditRows(st.sellerId)).map((x) => x.type)).toEqual(['seller_applied', 'seller_approved', 'seller_suspended', 'seller_reinstated']);
    expect((await outboxRows(st.sellerId)).map((x) => x.type)).toEqual(['seller.application_received', 'seller.approved', 'seller.suspended', 'seller.reinstated']);
  });
});

describe('close (D3)', () => {
  async function approvedStore() {
    const a = await adminUser();
    const st = await applicant();
    await setStore(st.sellerId, { status: 'APPROVED' });
    return { a, st };
  }
  const orderFor = (sellerId: string) => makeUser().then((u) => makeOrder(u.id, [{ sellerId, items: [{ unitPriceKobo: 500_000 }] }]));

  it('refused while a store order is TO_FULFIL or SHIPPED, or AWAITING_PAYMENT with an unexpired hold', async () => {
    const { a, st } = await approvedStore();
    const { order, sellerOrders: [so] } = await orderFor(st.sellerId);
    for (const status of ['AWAITING_PAYMENT', 'TO_FULFIL', 'SHIPPED']) {
      await pool.query(`UPDATE seller_orders SET status = $2 WHERE id = $1`, [so.id, status]);
      const res = await admin(a.h).post(`/${st.sellerId}/close`, { reason: 'Owner asked' });
      expect([res.status, res.body.code], status).toEqual([409, 'STORE_HAS_OPEN_ORDERS']);
    }
    // hold expired: the order can no longer be paid, so it does not block
    await pool.query(`UPDATE seller_orders SET status = 'AWAITING_PAYMENT' WHERE id = $1`, [so.id]);
    await pool.query(`UPDATE orders SET reserved_until = now() - interval '1 minute' WHERE id = $1`, [order.id]);
    const res = await admin(a.h).post(`/${st.sellerId}/close`, { reason: 'Owner asked' });
    expect(res.body.data).toMatchObject({ status: 'CLOSED', statusReason: 'Owner asked' });
    expect((await auditRows(st.sellerId, 'seller_closed'))[0].meta).toMatchObject({ from: 'APPROVED', reason: 'Owner asked', by: 'admin' });
    expect((await admin(a.h).post(`/${st.sellerId}/close`, { reason: 'again' })).status).toBe(409);
  });

  it('DELIVERED and CANCELLED store orders do not block; reason required; no email (9.2 lists none)', async () => {
    const { a, st } = await approvedStore();
    const { sellerOrders: [so1] } = await orderFor(st.sellerId);
    const { sellerOrders: [so2] } = await orderFor(st.sellerId);
    await pool.query(`UPDATE seller_orders SET status = 'DELIVERED', delivered_at = now() WHERE id = $1`, [so1.id]);
    await pool.query(`UPDATE seller_orders SET status = 'CANCELLED' WHERE id = $1`, [so2.id]);
    expect((await admin(a.h).post(`/${st.sellerId}/close`, {})).status).toBe(422);
    expect((await admin(a.h).post(`/${st.sellerId}/close`, { reason: 'Owner asked' })).status).toBe(200);
    expect((await outboxRows(st.sellerId)).map((x) => x.type)).toEqual(['seller.application_received']);
  });

  it('a checkout holding the store FOR SHARE makes close wait; the order it made then blocks the close', async () => {
    const { a, st } = await approvedStore();
    const checkout = await pool.connect();
    try {
      await checkout.query('BEGIN');
      await checkout.query('SELECT id FROM sellers WHERE id = $1 FOR SHARE', [st.sellerId]); // as checkout.service does
      let settled = false;
      const closing = review.closeSeller(st.sellerId, { userId: a.user.id }, { reason: 'Owner asked' })
        .then(() => 'closed', (e) => e.code).finally(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 300));
      expect(settled).toBe(false); // close waits for the store row
      await orderFor(st.sellerId); // the new store order (AWAITING_PAYMENT, 30-minute hold) commits first
      await checkout.query('COMMIT');
      expect(await closing).toBe('STORE_HAS_OPEN_ORDERS');
      expect((await storeRow(st.sellerId)).status).toBe('APPROVED');
    } finally {
      await checkout.query('ROLLBACK').catch(() => {});
      checkout.release();
    }
  });
});

describe('reopen (3.1)', () => {
  it('only REJECTED with resubmissions = 3 (409 NOT_REOPENABLE otherwise)', async () => {
    const a = await adminUser();
    const st = await applicant();
    for (const [status, n] of [['REJECTED', 2], ['PENDING', 3], ['APPROVED', 0], ['SUSPENDED', 3]] as const) {
      await setStore(st.sellerId, { status, resubmissions: n });
      const res = await admin(a.h).post(`/${st.sellerId}/reopen`, { reason: 'Second look' });
      expect([res.status, res.body.code], `${status} ${n}`).toEqual([409, 'NOT_REOPENABLE']);
    }
    expect(await auditRows(st.sellerId, 'seller_reopened')).toHaveLength(0);
  });

  it('resets the count, stays REJECTED, shows the reason, audited and emailed; the owner can then resubmit', async () => {
    const a = await adminUser();
    const st = await applicant();
    await setStore(st.sellerId, { status: 'REJECTED', resubmissions: 3 });
    expect((await admin(a.h).post(`/${st.sellerId}/reopen`, {})).status).toBe(422);
    const res = await admin(a.h).post(`/${st.sellerId}/reopen`, { reason: 'Your CAC documents check out now.' });
    expect(res.body.data).toMatchObject({ status: 'REJECTED', resubmissions: 0, statusReason: 'Your CAC documents check out now.' });
    expect((await auditRows(st.sellerId, 'seller_reopened'))[0].meta).toMatchObject({ from: 'REJECTED', resubmissionsBefore: 3 });
    expect((await outboxRows(st.sellerId)).at(-1)).toMatchObject({ type: 'seller.reopened', payload: { reason: 'Your CAC documents check out now.' } });
    await clearLimit('SELLER_APPLY');
    const { openApp } = await import('./seller-helpers.js');
    const again = await request(openApp).post('/api/v1/seller/application/resubmit').set(st.h);
    expect(again.body.data).toMatchObject({ status: 'PENDING', resubmissions: 1 });
  });
});

describe('audit row and email in the same transaction as the change (S6)', () => {
  const boom = async () => { throw new Error('forced failure after the change'); };
  it.each([
    ['approve', 'PENDING', 0, (id: string, u: string) => review.approveSeller(id, { userId: u }, { checklist: ALL }, { regNumberRequired: false }, { beforeCommit: boom })],
    ['reject', 'PENDING', 0, (id: string, u: string) => review.rejectSeller(id, { userId: u }, { reason: 'x x x' }, { beforeCommit: boom })],
    ['suspend', 'APPROVED', 0, (id: string, u: string) => review.suspendSeller(id, { userId: u }, { reason: 'x x x' }, { beforeCommit: boom })],
    ['reinstate', 'SUSPENDED', 0, (id: string, u: string) => review.reinstateSeller(id, { userId: u }, { beforeCommit: boom })],
    ['close', 'APPROVED', 0, (id: string, u: string) => review.closeSeller(id, { userId: u }, { reason: 'x x x' }, { beforeCommit: boom })],
    ['reopen', 'REJECTED', 3, (id: string, u: string) => review.reopenSeller(id, { userId: u }, { reason: 'x x x' }, { beforeCommit: boom })],
  ] as const)('%s', async (_name, status, resubmissions, run) => {
    const a = await makeUser({ role: 'ADMIN' });
    const st = await applicant();
    await setStore(st.sellerId, { status, resubmissions });
    const before = await storeRow(st.sellerId);
    await expect(run(st.sellerId, a.id)).rejects.toThrow('forced failure');
    expect(await storeRow(st.sellerId)).toEqual(before);
    expect((await auditRows(st.sellerId)).map((r) => r.type)).toEqual(['seller_applied']);
    expect((await outboxRows(st.sellerId)).map((r) => r.type)).toEqual(['seller.application_received']);
  });
});

describe('seller emails through the real worker (9.2)', () => {
  it('every seller event renders and is SENT to the owner account; none ends FAILED as an unknown type', async () => {
    const a = await adminUser();
    const st = await applicant(applicationBody({ storeName: 'Calabar Spice House' }));
    await admin(a.h).post(`/${st.sellerId}/reject`, { reason: 'Add your CAC number.' });
    await setStore(st.sellerId, { status: 'REJECTED', resubmissions: 3 });
    await admin(a.h).post(`/${st.sellerId}/reopen`, { reason: 'Reopened after review.' });
    await setStore(st.sellerId, { status: 'PENDING' });
    await admin(a.h).post(`/${st.sellerId}/approve`, { checklist: ALL });
    await admin(a.h).post(`/${st.sellerId}/suspend`, { reason: 'Late shipping.' });
    await admin(a.h).post(`/${st.sellerId}/reinstate`);
    const sent: OutgoingMail[] = [];
    const worker = createOutboxWorker({ name: 'fake', send: async (m) => { sent.push(m); } },
      { batchSize: 10, sendTimeoutMs: 300, leaseSeconds: 1, maxAttempts: 8, recordMarginMs: 400, preSendMarginMs: 100 });
    const r = await worker.runOnce();
    expect(r).toMatchObject({ claimed: 6, sent: 6, failed: 0, retried: 0 });
    const { rows } = await pool.query(`SELECT type, status FROM outbox_events ORDER BY created_at, id`);
    expect(rows.every((x: { status: string }) => x.status === 'SENT')).toBe(true);
    expect(new Set(sent.map((m) => m.to))).toEqual(new Set([st.user.email]));
    const bySubject = sent.map((m) => m.subject).sort();
    expect(bySubject).toEqual([
      'KOVA: Calabar Spice House is active again',
      'KOVA: Calabar Spice House is approved',
      'KOVA: Calabar Spice House is suspended',
      'KOVA: we received your application for Calabar Spice House',
      'KOVA: you can resubmit your application for Calabar Spice House',
      'KOVA: your application for Calabar Spice House was not approved',
    ]);
    const rejected = sent.find((m) => m.subject.includes('not approved'))!;
    expect(rejected.text).toContain('Reason: Add your CAC number.');
    expect(rejected.text).toContain('3 resubmissions left');
    expect(sent.find((m) => m.subject.includes('suspended'))!.text).toContain('Reason: Late shipping.');
  });
});
