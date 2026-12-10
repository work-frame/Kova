import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { app, authed, closeConnections, login, makeUser, resetDatabase } from './helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

const lagos = {
  firstName: 'Ada', lastName: 'Obi', phone: '+234 803 123 4567',
  addressLine1: '22 Akin Adesola Street', city: 'Victoria Island', state: 'Lagos', country: 'Nigeria',
};

async function signedIn() {
  const u = await makeUser();
  const { token } = await login(u.email);
  return { u, h: authed(token) };
}

describe('profile', () => {
  it('returns the frontend UserProfile shape', async () => {
    const { u, h } = await signedIn();
    const res = await request(app).get('/api/v1/account/profile').set(h);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: u.id, firstName: 'Ada', lastName: 'Obi', avatarInitials: 'AO',
      preferences: { orderUpdatesEmail: true, editorialNewsletter: false, preferredCurrency: 'NGN' },
    });
    expect(res.body.meta.timestamp).toBeDefined();
  });

  it('updates allowed fields', async () => {
    const { h } = await signedIn();
    const res = await request(app).patch('/api/v1/account/profile').set(h)
      .send({ firstName: 'Adaeze', phone: '+234 803 555 0142', editorialNewsletter: true });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ firstName: 'Adaeze', phone: '+234 803 555 0142' });
    expect(res.body.data.preferences.editorialNewsletter).toBe(true);
  });

  it.each([
    [{ role: 'ADMIN' }],
    [{ email: 'takeover@test.ng' }],
    [{ status: 'ACTIVE', firstName: 'X' }],
    [{ passwordHash: 'x' }],
    [{ emailVerifiedAt: '2026-01-01' }],
  ])('rejects protected field %j (mass assignment)', async (body) => {
    const { u, h } = await signedIn();
    const res = await request(app).patch('/api/v1/account/profile').set(h).send(body);
    expect(res.status).toBe(422);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row.role).toBe('CUSTOMER');
    expect(row.email).toBe(u.email);
  });

  it('rejects an invalid phone number', async () => {
    const { h } = await signedIn();
    const res = await request(app).patch('/api/v1/account/profile').set(h).send({ phone: 'call me' });
    expect(res.status).toBe(422);
    expect(res.body.fieldErrors).toHaveProperty('phone');
  });
});

describe('address book', () => {
  it('makes the first address the default', async () => {
    const { h } = await signedIn();
    const res = await request(app).post('/api/v1/account/addresses').set(h).send(lagos);
    expect(res.status).toBe(201);
    expect(res.body.data.isDefault).toBe(true);
  });

  it('switches the default and keeps exactly one', async () => {
    const { h } = await signedIn();
    await request(app).post('/api/v1/account/addresses').set(h).send(lagos);
    const second = await request(app).post('/api/v1/account/addresses').set(h).send({ ...lagos, city: 'Lekki' });
    expect(second.body.data.isDefault).toBe(false);
    await request(app).post(`/api/v1/account/addresses/${second.body.data.id}/default`).set(h);
    const list = await request(app).get('/api/v1/account/addresses').set(h);
    expect(list.body.data.filter((a: { isDefault: boolean }) => a.isDefault)).toHaveLength(1);
    expect(list.body.data[0].city).toBe('Lekki');
  });

  it('promotes another address when the default is deleted', async () => {
    const { h } = await signedIn();
    const first = await request(app).post('/api/v1/account/addresses').set(h).send(lagos);
    await request(app).post('/api/v1/account/addresses').set(h).send({ ...lagos, city: 'Lekki' });
    expect((await request(app).delete(`/api/v1/account/addresses/${first.body.data.id}`).set(h)).status).toBe(204);
    const list = await request(app).get('/api/v1/account/addresses').set(h);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].isDefault).toBe(true);
  });

  it("never exposes or changes another customer's address (404)", async () => {
    const alice = await signedIn();
    const bob = await signedIn();
    const bobs = await request(app).post('/api/v1/account/addresses').set(bob.h).send(lagos);
    const id = bobs.body.data.id;

    const list = await request(app).get('/api/v1/account/addresses').set(alice.h);
    expect(list.body.data).toHaveLength(0);
    expect((await request(app).patch(`/api/v1/account/addresses/${id}`).set(alice.h).send({ city: 'Hacked' })).status).toBe(404);
    expect((await request(app).post(`/api/v1/account/addresses/${id}/default`).set(alice.h)).status).toBe(404);
    expect((await request(app).delete(`/api/v1/account/addresses/${id}`).set(alice.h)).status).toBe(404);

    const still = await request(app).get('/api/v1/account/addresses').set(bob.h);
    expect(still.body.data[0].city).toBe('Victoria Island');
  });

  it('rejects userId or unknown fields in the body', async () => {
    const alice = await signedIn();
    const bob = await signedIn();
    const res = await request(app).post('/api/v1/account/addresses').set(alice.h).send({ ...lagos, userId: bob.u.id });
    expect(res.status).toBe(422);
  });

  it('requires sign-in', async () => {
    expect((await request(app).get('/api/v1/account/addresses')).status).toBe(401);
  });
});
