/**
 * Text PostgreSQL cannot store (a NUL character) is the caller's mistake: 422 naming the field, never a 500. The check
 * is in validate(), so every route that validates its input has it.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { ok, validate } from '../src/shared/http.js';
import { closeConnections, resetDatabase } from './helpers.js';
import { adminUser, api, applicant, applicationBody, clearLimit, customer, IMG, PATH, productIn, shop, snapshot } from './seller-helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

type H = Record<string, string>;
type Case = { name: string; field: string; send: (bad: string) => request.Test };

/** Every kind of route that takes free text, with the field that carries the bad character */
async function cases(): Promise<Case[]> {
  const c = await customer();
  const admin = await adminUser();
  const pending = await applicant();
  const s = await shop();
  const live = await productIn(s.sellerId, 'ACTIVE');
  const review = await productIn(s.sellerId, 'PENDING_REVIEW');
  const v1 = '/api/v1';
  const post = (h: H, path: string, body: object) => api().post(`${v1}${path}`).set(h).send(body);
  const address = { firstName: 'Ada', lastName: 'Obi', addressLine1: '1 Allen Avenue', city: 'Ikeja', state: 'Lagos', country: 'Nigeria', phone: '+234 803 000 0000' };
  const saved = (await post(c.h, '/account/addresses', { ...address, label: 'Home' })).body.data.id as string;
  const register = { firstName: 'Ada', lastName: 'Obi', email: 'new@test.ng', password: 'Passw0rd!x', acceptTerms: true };
  return [
    { name: 'register', field: 'firstName', send: (t) => post({}, '/auth/register', { ...register, firstName: t }) },
    { name: 'register, password', field: 'password', send: (t) => post({}, '/auth/register', { ...register, password: `Passw0rd!${t}` }) },
    { name: 'login, password', field: 'password', send: (t) => post({}, '/auth/login', { email: c.user.email, password: t }) },
    { name: 'verify email', field: 'token', send: (t) => post({}, '/auth/verify-email', { token: t.padEnd(30, 'x') }) },
    { name: 'profile', field: 'lastName', send: (t) => api().patch(`${v1}/account/profile`).set(c.h).send({ lastName: t }) },
    { name: 'address create', field: 'city', send: (t) => post(c.h, '/account/addresses', { ...address, city: t }) },
    { name: 'address edit', field: 'addressLine2', send: (t) => api().patch(`${v1}/account/addresses/${saved}`).set(c.h).send({ addressLine2: t }) },
    { name: 'checkout, new address', field: 'address.addressLine1', send: (t) => post({ ...c.h, 'Idempotency-Key': randomUUID() }, '/checkout', { address: { ...address, addressLine1: t }, saveAddress: true, expectedTotal: 1 }) },
    { name: 'public search', field: 'search', send: (t) => api().get(`${v1}/products`).query({ search: t }) },
    { name: 'seller application', field: 'description', send: (t) => post(c.h, '/seller/application', applicationBody({ description: t.padEnd(30, 'x') })) },
    { name: 'seller application edit', field: 'storeName', send: (t) => api().patch(`${v1}/seller/application`).set(pending.h).send({ storeName: t }) },
    { name: 'admin rejects a store', field: 'reason', send: (t) => post(admin.h, `/admin/sellers/${pending.sellerId}/reject`, { reason: t }) },
    { name: 'admin rejects a product', field: 'reason', send: (t) => post(admin.h, `/admin/products/${review.id}/reject`, { reason: t }) },
    { name: 'live product name', field: 'name', send: (t) => api().patch(`${PATH}/${live.id}`).set(s.h).send({ name: t }) },
    { name: 'product specification', field: 'specifications.0.value', send: (t) => api().patch(`${PATH}/${live.id}`).set(s.h).send({ specifications: [{ label: 'Size', value: t }] }) },
    { name: 'product image text', field: 'images.0.alt', send: (t) => api().patch(`${PATH}/${live.id}`).set(s.h).send({ images: [{ url: `${IMG}/a.png`, alt: t }] }) },
  ];
}
describe('text that cannot be stored', () => {
  it.each([['a NUL character', 'Ade\u0000yemi'], ['half of a surrogate pair', 'Ade\ud83dyemi']])('%s: every route answers 422 with the field, and nothing changes', async (_name, bad) => {
    const all = await cases();
    const before = await snapshot();
    for (const c of all) {
      // A URL cannot carry half a pair: supertest would refuse to build it
      if (c.name === 'public search' && !bad.includes('\u0000')) continue;
      await clearLimit('*');
      const res = await c.send(bad);
      expect([res.status, res.body.code, Object.keys(res.body.fieldErrors ?? {})], `${c.name}: ${JSON.stringify(res.body)}`).toEqual([422, 'VALIDATION_FAILED', [c.field]]);
      expect(JSON.stringify(res.body), c.name).not.toContain('yemi'); // the text is not sent back
    }
    expect(await snapshot()).toEqual(before);
  });

  it('several bad fields are all named', async () => {
    const c = await customer();
    const res = await api().patch('/api/v1/account/profile').set(c.h).send({ firstName: 'A\u0000', lastName: '\u0000B', phone: null });
    expect([res.status, Object.keys(res.body.fieldErrors)]).toEqual([422, ['firstName', 'lastName']]);
  });

  it('object keys are checked too, and a bad key is reported on its parent without being sent back', async () => {
    // No KOVA schema accepts arbitrary keys today, so this uses a route of its own with the real validate()
    const a = express().use(express.json());
    a.post('/top', validate({ body: z.record(z.string(), z.unknown()) }), (_req, res) => ok(res, res.locals.body));
    a.post('/nested', validate({ body: z.strictObject({ options: z.array(z.record(z.string(), z.unknown())) }) }), (_req, res) => ok(res, res.locals.body));
    a.use(errorHandler);
    for (const bad of ['Ade\u0000yemi', 'Ade\ud83dyemi']) {
      for (const [path, body, field] of [['/top', { [bad]: 1 }, '_'], ['/top', { [bad]: { deep: bad } }, '_'], ['/top', { a: { b: { [bad]: 1 } } }, 'a.b'],
        ['/nested', { options: [{ fine: 'x' }, { [bad]: 'x' }] }, 'options.1']] as const) {
        const res = await request(a).post(path).send(body);
        expect([res.status, res.body.code, Object.keys(res.body.fieldErrors)], path).toEqual([422, 'VALIDATION_FAILED', [field]]);
        expect(JSON.stringify(res.body)).not.toContain('yemi');
      }
    }
    const good = { 'Ọ̀ṣun 👜': { 'key with spaces': [null, 1, true, 'x'] } };
    expect((await request(a).post('/top').send(good)).body.data).toEqual(good);
  });

  it('values read outside validate() cannot carry a NUL: seller ids give the normal 404, the checkout key must be a UUID', async () => {
    const s = await shop();
    const f = await productIn(s.sellerId);
    for (const path of ['/products/%00', `/products/${f.id}%00`]) expect((await api().get(`/api/v1/seller${path}`).set(s.h)).status, path).toBe(404);
    for (const part of ['colors', 'sizes', 'images']) expect((await api().delete(`${PATH}/${f.id}/${part}/%00`).set(s.h)).status, part).toBe(404);
    expect((await api().patch('/api/v1/seller/variants/%00').set(s.h).send({ priceKobo: 1 })).status).toBe(404);
    const key = await api().post('/api/v1/checkout').set({ ...s.h, 'Idempotency-Key': 'not-a-uuid' }).send({ addressId: randomUUID(), expectedTotal: 1 });
    expect(key.status).toBe(422);
  });

  it('real text is untouched: accents, emoji, other scripts, quotes and SQL', async () => {
    const c = await customer();
    for (const lastName of ['Ọ̀ṣúnkúnlé', 'O\'Brien; DROP TABLE users;--', '👩🏾‍💻 Ada', '李小龙', '\\u0000 as plain text']) {
      const res = await api().patch('/api/v1/account/profile').set(c.h).send({ lastName });
      expect([res.status, res.body.data?.lastName]).toEqual([200, lastName]);
    }
    expect((await api().get('/api/v1/products').query({ search: 'ẹ̀wà 👜' })).status).toBe(200);
  });
});
