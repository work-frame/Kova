/**
 * Text PostgreSQL cannot store (a NUL character) is the caller's mistake: 422 naming the field, never a 500. The check
 * is in validate(), so every route that validates its input has it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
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

  it('real text is untouched: accents, emoji, other scripts, quotes and SQL', async () => {
    const c = await customer();
    for (const lastName of ['Ọ̀ṣúnkúnlé', 'O\'Brien; DROP TABLE users;--', '👩🏾‍💻 Ada', '李小龙', '\\u0000 as plain text']) {
      const res = await api().patch('/api/v1/account/profile').set(c.h).send({ lastName });
      expect([res.status, res.body.data?.lastName]).toEqual([200, lastName]);
    }
    expect((await api().get('/api/v1/products').query({ search: 'ẹ̀wà 👜' })).status).toBe(200);
  });
});
