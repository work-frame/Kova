/**
 * Seller application lifecycle (seller portal 3.1, 5.4, 6.1, 6.1a, 7.4, 9.1, 9.2): apply, edit, resubmit (max 3),
 * SKU prefixes, applications closed, audit rows written in the same transaction (S6, store part).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { pool } from '../src/db/client.js';
import { createApp } from '../src/app.js';
import * as seller from '../src/modules/seller/seller.service.js';
import { findMembership } from '../src/modules/seller/store-context.js';
import { app, closeConnections, insertStore, makeUser, resetDatabase } from './helpers.js';
import {
  adminUser, api, applicant, applicationBody, apply, auditRows, clearLimit, customer, outboxRows, setStore, storeRow,
} from './seller-helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

const actor = { userId: null, ip: '127.0.0.1' };

describe('POST /seller/application', () => {
  it('creates a PENDING store with its OWNER member, quota guard, audit row and email in one go', async () => {
    const c = await customer();
    const res = await apply(c.h, applicationBody({ storeName: 'Lagos Leather Co.' }));
    expect(res.status).toBe(201);
    const d = res.body.data;
    expect(d).toMatchObject({
      storeName: 'Lagos Leather Co.', slug: 'lagos-leather-co', status: 'PENDING', resubmissions: 0, role: 'OWNER',
      registrationNumber: 'RC1234567', contactEmail: 'shop@leather.test', skuPrefix: 'LAGO', businessType: 'REGISTERED_BUSINESS',
    });
    expect(d.termsAcceptedAt).toBeTruthy();
    expect(d.submittedAt).toBeTruthy();
    const { rows: members } = await pool.query(`SELECT user_id, role FROM seller_members WHERE seller_id = $1`, [d.sellerId]);
    expect(members).toEqual([{ user_id: c.user.id, role: 'OWNER' }]);
    const { rows: guards } = await pool.query(`SELECT 1 FROM seller_quota_guards WHERE seller_id = $1`, [d.sellerId]);
    expect(guards).toHaveLength(1);
    const audits = await auditRows(d.sellerId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ type: 'seller_applied', userId: c.user.id, meta: { skuPrefix: 'LAGO' } });
    expect(audits[0].ip).toBeTruthy();
    expect(JSON.stringify(audits[0].meta)).not.toContain('Handmade'); // seller text is never copied into audit rows
    expect(await outboxRows(d.sellerId)).toEqual([{ type: 'seller.application_received', payload: { sellerId: d.sellerId, resubmission: 0 } }]);
  });

  it('needs a signed-in account with a verified email', async () => {
    expect((await api().post('/api/v1/seller/application').send(applicationBody())).status).toBe(401);
    const unverified = await customer({ emailVerifiedAt: null });
    const res = await apply(unverified.h);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('refuses an ADMIN account first (D8), before the membership and open checks', async () => {
    const a = await adminUser();
    const res = await apply(a.h);
    expect([res.status, res.body.code]).toEqual([403, 'ADMIN_ACCOUNT_NOT_ALLOWED']);
    // also when applications are closed
    const closed = await apply(a.h, applicationBody(), app);
    expect([closed.status, closed.body.code]).toEqual([403, 'ADMIN_ACCOUNT_NOT_ALLOWED']);
  });

  it('refuses a user who is already a member of any store (409), checked before the open check', async () => {
    const first = await applicant();
    const again = await apply(first.h);
    expect([again.status, again.body.code]).toEqual([409, 'ALREADY_IN_STORE']);
    const closed = await apply(first.h, applicationBody(), app);
    expect([closed.status, closed.body.code]).toEqual([409, 'ALREADY_IN_STORE']);
  });

  it('answers 503 SELLER_APPLICATIONS_CLOSED while no complete review path exists (the real step 2 app)', async () => {
    const c = await customer();
    const res = await apply(c.h, applicationBody(), app); // default app: applications disabled, real capabilities
    expect([res.status, res.body.code]).toEqual([503, 'SELLER_APPLICATIONS_CLOSED']);
    // admin API and bypass on, still only seller review in the code: closed
    const devAll = createApp({ config: { ADMIN_API_ENABLED: 'true', ADMIN_MFA_DEV_BYPASS: 'true' } });
    const res2 = await apply(c.h, applicationBody(), devAll);
    expect([res2.status, res2.body.code]).toEqual([503, 'SELLER_APPLICATIONS_CLOSED']);
    // switch on but the review path is seller-only: startup refuses (same function)
    expect(() => createApp({ config: { SELLER_APPLICATIONS_ENABLED: 'true', ADMIN_API_ENABLED: 'true', ADMIN_MFA_DEV_BYPASS: 'true' },
      capabilities: { admin: { sellerReview: true, productReview: false }, operator: null } })).toThrow(/Refusing to start/);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM sellers');
    expect(rows[0].n).toBe(0);
  });

  it('refuses server-only fields and unknown keys (5.1 rule 6)', async () => {
    const c = await customer();
    for (const extra of [
      { sellerId: '00000000-0000-0000-0000-000000000000' }, { status: 'APPROVED' }, { commissionBps: 0 }, { approvedAt: new Date().toISOString() },
      { reviewNote: 'x' }, { slug: 'my-slug' }, { userId: c.user.id }, { resubmissions: 0 },
    ]) {
      await clearLimit('SELLER_APPLY');
      const res = await apply(c.h, applicationBody(extra));
      expect(res.status, JSON.stringify(extra)).toBe(422);
    }
    expect((await pool.query('SELECT count(*)::int AS n FROM sellers')).rows[0].n).toBe(0);
  });

  it('validates terms, CAC form and required fields', async () => {
    const c = await customer();
    expect((await apply(c.h, applicationBody({ acceptTerms: false }))).body.fieldErrors).toHaveProperty('acceptTerms');
    for (const bad of ['RC', 'AB123', 'RC123456789', 'RC-123', '1234567']) {
      await clearLimit('SELLER_APPLY');
      const res = await apply(c.h, applicationBody({ registrationNumber: bad }));
      expect(res.status, bad).toBe(422);
      expect(res.body.fieldErrors).toHaveProperty('registrationNumber');
    }
    for (const [given, stored] of [['bn 12', 'BN12'], ['It99999999', 'IT99999999'], ['RC1', 'RC1']]) {
      const u = await customer();
      const res = await apply(u.h, applicationBody({ registrationNumber: given }));
      expect(res.status).toBe(201);
      expect(res.body.data.registrationNumber).toBe(stored);
    }
    const none = await customer();
    const r = await apply(none.h, applicationBody({ registrationNumber: undefined, businessType: 'INDIVIDUAL' }));
    expect(r.status).toBe(201);
    expect(r.body.data.registrationNumber).toBeNull();
  });

  it('refuses reserved names and their spacing or hyphen variants (section 11)', async () => {
    const c = await customer();
    for (const name of ['KOVA', 'Kova Studio', 'kova-studio', 'K O V A', 'Admin', 'Official', 'support', 'Seller', 'STORE', '--']) {
      await clearLimit('SELLER_APPLY');
      const res = await apply(c.h, applicationBody({ storeName: name }));
      expect(res.status, name).toBe(422);
    }
  });

  it('store name and slug are unique (case does not matter)', async () => {
    await applicant(applicationBody({ storeName: 'Ikeja Threads' }));
    const c = await customer();
    for (const name of ['ikeja threads', 'Ikeja-Threads']) {
      const res = await apply(c.h, applicationBody({ storeName: name }));
      expect([res.status, res.body.code], name).toEqual([409, 'STORE_NAME_TAKEN']);
    }
  });

  it('is limited to 3 a day per user (SELLER_APPLY)', async () => {
    const c = await customer();
    for (let i = 0; i < 3; i++) expect((await apply(c.h, applicationBody({ acceptTerms: false }))).status).toBe(422);
    const res = await apply(c.h);
    expect(res.status).toBe(429);
  });
});

describe('SKU prefix (7.4)', () => {
  it('uses a free suggested prefix; a taken or reserved one gives 409 with up to 3 free suggestions and creates nothing', async () => {
    const a = await applicant(applicationBody({ storeName: 'Abuja Beads', skuPrefix: 'beads' }));
    expect(a.application.skuPrefix).toBe('BEADS');
    const c = await customer();
    const taken = await apply(c.h, applicationBody({ storeName: 'Abeokuta Crafts', skuPrefix: 'BEADS' }));
    expect([taken.status, taken.body.code]).toEqual([409, 'SKU_PREFIX_TAKEN']);
    expect(taken.body.suggestions).toEqual(['ABEO', 'ABE2', 'ABE3']);
    const reserved = await apply(c.h, applicationBody({ storeName: 'Abeokuta Crafts', skuPrefix: 'KV' }));
    expect([reserved.status, reserved.body.suggestions]).toEqual([409, ['ABEO', 'ABE2', 'ABE3']]);
    expect((await pool.query('SELECT count(*)::int AS n FROM sellers')).rows[0].n).toBe(1);
  });

  it('generates from the slug: first 4, then first 3 plus 2 to 9, skipping taken and reserved', async () => {
    const owner = await makeUser();
    await insertStore({ userId: owner.id, storeName: 'Old', slug: 'old', contactEmail: 'o@t.ng', contactPhone: '1234567', businessCity: 'X', businessState: 'Y', skuPrefix: 'LAGO' });
    const a = await applicant(applicationBody({ storeName: 'Lagos Leather' }));
    expect(a.application.skuPrefix).toBe('LAG2');
    // a name whose first 4 is reserved (TEST) moves on to TES2
    const t = await applicant(applicationBody({ storeName: 'Testament Shoes' }));
    expect(t.application.skuPrefix).toBe('TES2');
  });

  it('409 asking for a suggestion when every generated prefix is taken', async () => {
    const taken = ['IBAD', ...[2, 3, 4, 5, 6, 7, 8, 9].map((d) => `IBA${d}`)];
    for (const p of taken) {
      const o = await makeUser();
      await insertStore({ userId: o.id, storeName: `S ${p}`, slug: `s-${p.toLowerCase()}`, contactEmail: 'o@t.ng', contactPhone: '1234567', businessCity: 'X', businessState: 'Y', skuPrefix: p });
    }
    const c = await customer();
    const res = await apply(c.h, applicationBody({ storeName: 'Ibadan Foods' }));
    expect([res.status, res.body.code, res.body.suggestions]).toEqual([409, 'SKU_PREFIX_TAKEN', []]);
  });

  it('two applications racing for one free prefix: one gets it, the other the next candidate (full retry)', async () => {
    const [u1, u2] = [await makeUser({ emailVerifiedAt: new Date() }), await makeUser({ emailVerifiedAt: new Date() })];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let firstChosen!: () => void;
    const chosen = new Promise<void>((r) => { firstChosen = r; });
    const attempts: string[] = [];
    // first holds its transaction open after choosing KANO; the second chooses KANO too and commits first
    const p1 = seller.createApplication({ userId: u1.id, role: 'CUSTOMER' }, actor, { ...applicationBody({ storeName: 'Kano Dyes' }), registrationNumber: null } as never, true, {
      afterPrefixChosen: async (p, attempt) => { attempts.push(`1:${attempt}:${p}`); if (attempt === 1) { firstChosen(); await gate; } },
    });
    await chosen;
    const r2 = await seller.createApplication({ userId: u2.id, role: 'CUSTOMER' }, actor, { ...applicationBody({ storeName: 'Kano Dyed Cloth' }), registrationNumber: null } as never, true, {
      afterPrefixChosen: async (p, attempt) => { attempts.push(`2:${attempt}:${p}`); },
    });
    release();
    const r1 = await p1;
    expect(r2.skuPrefix).toBe('KANO');
    expect(r1.skuPrefix).toBe('KAN2');
    expect(attempts).toEqual(['1:1:KANO', '2:1:KANO', '1:2:KAN2']);
    expect((await pool.query('SELECT count(*)::int AS n FROM sellers')).rows[0].n).toBe(2);
  });

  it('every candidate taken by parallel applications during the retries: 409 after 5 attempts, nothing left behind', async () => {
    const u = await makeUser({ emailVerifiedAt: new Date() });
    const seen: string[] = [];
    let k = 0;
    const err = await seller.createApplication({ userId: u.id, role: 'CUSTOMER' }, actor, { ...applicationBody({ storeName: 'Jos Pottery' }), registrationNumber: null } as never, true, {
      afterPrefixChosen: async (p) => {
        seen.push(p);
        // a "parallel" application takes the chosen prefix and commits before this one inserts
        const o = await makeUser();
        await insertStore({ userId: o.id, storeName: `Racer ${++k}`, slug: `racer-${k}`, contactEmail: 'o@t.ng', contactPhone: '1234567', businessCity: 'X', businessState: 'Y', skuPrefix: p });
      },
    }).catch((e) => e);
    expect([err.status, err.code]).toEqual([409, 'SKU_PREFIX_TAKEN']);
    expect(seen).toEqual(['JOSP', 'JOS2', 'JOS3', 'JOS4', 'JOS5']);
    expect(await findMembership(u.id)).toBeNull();
    expect((await pool.query(`SELECT count(*)::int AS n FROM sellers WHERE user_id = $1`, [u.id])).rows[0].n).toBe(0);
  });
});

describe('GET and PATCH /seller/application', () => {
  it('shows the application with status, reason and resubmissions left', async () => {
    const a = await applicant();
    const res = await api().get('/api/v1/seller/application').set(a.h);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ sellerId: a.sellerId, status: 'PENDING', statusReason: null, resubmissionsLeft: null });
    await setStore(a.sellerId, { status: 'REJECTED', resubmissions: 1 });
    const r2 = await api().get('/api/v1/seller/application').set(a.h);
    expect(r2.body.data).toMatchObject({ status: 'REJECTED', resubmissionsLeft: 2 });
  });

  it('edits while PENDING or REJECTED; the audit row lists changed field names only; no change writes nothing', async () => {
    const a = await applicant(applicationBody({ storeName: 'Owerri Oils' }));
    const res = await api().patch('/api/v1/seller/application').set(a.h)
      .send({ storeName: 'Owerri Palm Oils', description: 'Cold-pressed palm oil and shea butter from Owerri.', city: 'Ikeja' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ storeName: 'Owerri Palm Oils', slug: 'owerri-palm-oils', skuPrefix: 'OWER' });
    const rows = await auditRows(a.sellerId, 'seller_application_updated');
    expect(rows).toHaveLength(1);
    expect(rows[0].meta).toEqual({ fields: ['storeName', 'description'] }); // city was already Ikeja
    expect(JSON.stringify(rows[0].meta)).not.toContain('palm');
    const same = await api().patch('/api/v1/seller/application').set(a.h).send({ city: 'Ikeja' });
    expect(same.status).toBe(200);
    expect(await auditRows(a.sellerId, 'seller_application_updated')).toHaveLength(1);
    await setStore(a.sellerId, { status: 'REJECTED' });
    expect((await api().patch('/api/v1/seller/application').set(a.h).send({ city: 'Yaba' })).status).toBe(200);
  });

  it('refuses edits when APPROVED, SUSPENDED or CLOSED (409, 3.2) and refuses server-only fields', async () => {
    const a = await applicant();
    for (const status of ['APPROVED', 'SUSPENDED', 'CLOSED']) {
      await setStore(a.sellerId, { status });
      const res = await api().patch('/api/v1/seller/application').set(a.h).send({ city: 'Yaba' });
      expect([res.status, res.body.code, res.body.storeStatus], status).toEqual([409, 'STORE_STATUS_NOT_ALLOWED', status]);
    }
    await setStore(a.sellerId, { status: 'PENDING' });
    for (const extra of [{ status: 'APPROVED' }, { skuPrefix: 'ABCD' }, { commissionBps: 1 }, { sellerId: a.sellerId }, { slug: 'x' }]) {
      expect((await api().patch('/api/v1/seller/application').set(a.h).send(extra)).status, JSON.stringify(extra)).toBe(422);
    }
    expect((await api().patch('/api/v1/seller/application').set(a.h).send({})).status).toBe(422);
  });

  it('renaming to a taken or reserved name is refused', async () => {
    await applicant(applicationBody({ storeName: 'Benin Bronze' }));
    const a = await applicant();
    expect((await api().patch('/api/v1/seller/application').set(a.h).send({ storeName: 'benin bronze' })).body.code).toBe('STORE_NAME_TAKEN');
    expect((await api().patch('/api/v1/seller/application').set(a.h).send({ storeName: 'Kova' })).body.code).toBe('STORE_NAME_RESERVED');
  });
});

describe('POST /seller/application/resubmit', () => {
  it('REJECTED -> PENDING, counted, audited and emailed; at most 3', async () => {
    const a = await applicant();
    for (let i = 1; i <= 3; i++) {
      await setStore(a.sellerId, { status: 'REJECTED' });
      await clearLimit('SELLER_APPLY');
      const res = await api().post('/api/v1/seller/application/resubmit').set(a.h);
      expect(res.status, `resubmission ${i}`).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'PENDING', resubmissions: i });
    }
    await setStore(a.sellerId, { status: 'REJECTED' });
    await clearLimit('SELLER_APPLY');
    const fourth = await api().post('/api/v1/seller/application/resubmit').set(a.h);
    expect([fourth.status, fourth.body.code]).toEqual([409, 'RESUBMISSION_LIMIT']);
    expect((await auditRows(a.sellerId, 'seller_resubmitted')).map((r) => r.meta.resubmission)).toEqual([1, 2, 3]);
    expect((await outboxRows(a.sellerId)).map((r) => r.payload.resubmission)).toEqual([0, 1, 2, 3]);
  });

  it('only from REJECTED (409 otherwise); 503 when applications are closed', async () => {
    const a = await applicant();
    const res = await api().post('/api/v1/seller/application/resubmit').set(a.h);
    expect([res.status, res.body.code]).toEqual([409, 'STORE_STATUS_NOT_ALLOWED']);
    await setStore(a.sellerId, { status: 'REJECTED' });
    const closed = await request(app).post('/api/v1/seller/application/resubmit').set(a.h);
    expect([closed.status, closed.body.code]).toEqual([503, 'SELLER_APPLICATIONS_CLOSED']);
    expect((await storeRow(a.sellerId)).status).toBe('REJECTED');
  });

  it('parallel resubmissions at 2 used: exactly one succeeds (store row FOR UPDATE)', async () => {
    for (let round = 0; round < 5; round++) {
      await resetDatabase();
      const a = await applicant();
      await setStore(a.sellerId, { status: 'REJECTED', resubmissions: 2 });
      const ctx = (await findMembership(a.user.id))!;
      const results = await Promise.allSettled([1, 2, 3, 4, 5].map(() => seller.resubmitApplication(ctx, actor, true)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results.filter((x) => x.status === 'rejected')) {
        expect((r as PromiseRejectedResult).reason.code).toMatch(/STORE_STATUS_NOT_ALLOWED|RESUBMISSION_LIMIT/);
      }
      expect(await storeRow(a.sellerId)).toMatchObject({ status: 'PENDING', resubmissions: 3 });
    }
  });
});

describe('audit and email in the same transaction (S6, store part)', () => {
  const boom = async () => { throw new Error('forced failure after the change'); };

  it('apply: a failure after every write leaves no store, member, guard, audit row or email', async () => {
    const u = await makeUser({ emailVerifiedAt: new Date() });
    const err = await seller.createApplication({ userId: u.id, role: 'CUSTOMER' }, actor, { ...applicationBody(), registrationNumber: null } as never, true, { beforeCommit: boom }).catch((e) => e);
    expect(err.message).toBe('forced failure after the change');
    for (const t of ['sellers', 'seller_members', 'seller_quota_guards', 'audit_events', 'outbox_events']) {
      expect((await pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, t).toBe(0);
    }
  });

  it('edit and resubmit: a failure after the change leaves neither the change nor the audit row nor the email', async () => {
    const a = await applicant(applicationBody({ city: 'Ikeja' }));
    const ctx = (await findMembership(a.user.id))!;
    await expect(seller.updateApplication(ctx, actor, { city: 'Yaba' }, { beforeCommit: boom })).rejects.toThrow('forced failure');
    expect((await storeRow(a.sellerId)).business_city).toBe('Ikeja');
    expect(await auditRows(a.sellerId, 'seller_application_updated')).toHaveLength(0);
    await setStore(a.sellerId, { status: 'REJECTED' });
    await expect(seller.resubmitApplication({ ...ctx, status: 'REJECTED' }, actor, true, { beforeCommit: boom })).rejects.toThrow('forced failure');
    expect(await storeRow(a.sellerId)).toMatchObject({ status: 'REJECTED', resubmissions: 0 });
    expect(await auditRows(a.sellerId, 'seller_resubmitted')).toHaveLength(0);
    expect(await outboxRows(a.sellerId)).toHaveLength(1); // only the original application email
  });
});
