import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { auditEvents, users } from '../src/db/schema.js';
import { testOutbox } from '../src/shared/mailer.js';
import { app, authed, closeConnections, login, makeUser, refreshCookieOf, resetDatabase } from './helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

const registerBody = {
  firstName: 'Daniel', lastName: 'Ugbekile', email: 'Daniel@Example.com', password: 'Str0ngPass!', acceptTerms: true,
};
const tokenFromMail = (text: string) => text.match(/token=([A-Za-z0-9_-]+)/)?.[1] ?? '';

describe('register', () => {
  it('creates an account, signs in, and sets a hardened refresh cookie', async () => {
    const res = await request(app).post('/api/v1/auth/register').send(registerBody);
    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ email: 'daniel@example.com', firstName: 'Daniel', role: 'CUSTOMER', emailVerified: false });
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.accessToken).toMatch(/^ey/);
    const cookie = refreshCookieOf(res)!.header;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    expect(testOutbox.at(-1)?.subject).toMatch(/Confirm your KOVA email/);
  });

  it('stores an argon2id hash, never the password', async () => {
    await request(app).post('/api/v1/auth/register').send(registerBody);
    const [u] = await db.select().from(users).where(eq(users.email, 'daniel@example.com'));
    expect(u.passwordHash).toMatch(/^\$argon2id\$/);
    expect(u.passwordHash).not.toContain('Str0ngPass!');
  });

  it('rejects a duplicate email with 409', async () => {
    await request(app).post('/api/v1/auth/register').send(registerBody);
    const res = await request(app).post('/api/v1/auth/register').send({ ...registerBody, email: 'daniel@example.com' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EMAIL_TAKEN');
  });

  it('rejects unknown fields such as role (mass assignment)', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({ ...registerBody, role: 'ADMIN' });
    expect(res.status).toBe(422);
    const [u] = await db.select().from(users).where(eq(users.email, 'daniel@example.com'));
    expect(u).toBeUndefined();
  });

  it('validates fields and returns per-field errors', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({ ...registerBody, password: 'short', email: 'nope' });
    expect(res.status).toBe(422);
    expect(res.body.fieldErrors).toHaveProperty('password');
    expect(res.body.fieldErrors).toHaveProperty('email');
  });

  it('requires accepting the terms', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({ ...registerBody, acceptTerms: false });
    expect(res.status).toBe(422);
    expect(res.body.fieldErrors).toHaveProperty('acceptTerms');
  });
});

describe('login', () => {
  it('signs in with correct credentials', async () => {
    const u = await makeUser();
    const { res, token } = await login(u.email);
    expect(res.status).toBe(200);
    expect(res.body.data.user.id).toBe(u.id);
    const me = await request(app).get('/api/v1/auth/me').set(authed(token));
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe(u.email);
  });

  it('gives the same generic error for a wrong password and an unknown email', async () => {
    const u = await makeUser();
    const wrong = await login(u.email, 'WrongPass1');
    const unknown = await login('nobody@test.ng', 'WrongPass1');
    expect(wrong.res.status).toBe(401);
    expect(unknown.res.status).toBe(401);
    expect(wrong.res.body).toEqual(unknown.res.body);
    expect(wrong.res.body.message).toBe('Email or password is incorrect.');
  });

  it('is case-insensitive for email', async () => {
    const u = await makeUser({ email: 'mixed@test.ng' });
    const { res } = await login('MIXED@Test.ng');
    expect(res.status).toBe(200);
    expect(res.body.data.user.id).toBe(u.id);
  });

  it('refuses suspended accounts', async () => {
    const u = await makeUser({ status: 'SUSPENDED' });
    const { res } = await login(u.email);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ACCOUNT_SUSPENDED');
  });

  it('uses a browser-session cookie unless "remember me" is set', async () => {
    const u = await makeUser();
    const session = await login(u.email, undefined, { rememberMe: false });
    const remembered = await login(u.email, undefined, { rememberMe: true });
    expect(refreshCookieOf(session.res)!.header).not.toMatch(/Expires=/);
    expect(refreshCookieOf(remembered.res)!.header).toMatch(/Expires=/);
  });

  it('records sign-in events in the audit log', async () => {
    const u = await makeUser();
    await login(u.email, 'WrongPass1');
    await login(u.email);
    await new Promise((r) => setTimeout(r, 50));
    const events = await db.select().from(auditEvents).where(eq(auditEvents.userId, u.id));
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['login_failed', 'login_success']));
  });
});

describe('protected routes', () => {
  it('reject missing, malformed and tampered tokens', async () => {
    const u = await makeUser();
    const { token } = await login(u.email);
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer nonsense')).status).toBe(401);
    const tampered = token.slice(0, -4) + (token.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect((await request(app).get('/api/v1/auth/me').set(authed(tampered))).status).toBe(401);
  });
});

describe('password reset', () => {
  it('answers the same way for known and unknown emails', async () => {
    const u = await makeUser();
    const known = await request(app).post('/api/v1/auth/forgot-password').send({ email: u.email });
    const unknown = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'ghost@test.ng' });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.body.data).toEqual(unknown.body.data);
    expect(testOutbox).toHaveLength(1);
    expect(testOutbox[0].to).toBe(u.email);
  });

  it('resets the password once, and signs out every device', async () => {
    const u = await makeUser();
    const { token: oldAccess } = await login(u.email);
    await request(app).post('/api/v1/auth/forgot-password').send({ email: u.email });
    const resetToken = tokenFromMail(testOutbox.at(-1)!.text);

    const res = await request(app).post('/api/v1/auth/reset-password').send({ token: resetToken, newPassword: 'NewPassw0rd!' });
    expect(res.status).toBe(200);
    // existing sessions ended
    expect((await request(app).get('/api/v1/auth/me').set(authed(oldAccess))).status).toBe(401);
    // old password no longer works, new one does
    expect((await login(u.email)).res.status).toBe(401);
    expect((await login(u.email, 'NewPassw0rd!')).res.status).toBe(200);
    // the link cannot be used twice
    const again = await request(app).post('/api/v1/auth/reset-password').send({ token: resetToken, newPassword: 'Another1Pass' });
    expect(again.status).toBe(400);
  });

  it('invalidates an older reset link when a new one is requested', async () => {
    const u = await makeUser();
    await request(app).post('/api/v1/auth/forgot-password').send({ email: u.email });
    const first = tokenFromMail(testOutbox.at(-1)!.text);
    await request(app).post('/api/v1/auth/forgot-password').send({ email: u.email });
    const res = await request(app).post('/api/v1/auth/reset-password').send({ token: first, newPassword: 'NewPassw0rd!' });
    expect(res.status).toBe(400);
  });
});

describe('email verification', () => {
  it('verifies the email with the emailed link', async () => {
    await request(app).post('/api/v1/auth/register').send(registerBody);
    const token = tokenFromMail(testOutbox.at(-1)!.text);
    const res = await request(app).post('/api/v1/auth/verify-email').send({ token });
    expect(res.status).toBe(200);
    const [u] = await db.select().from(users).where(eq(users.email, 'daniel@example.com'));
    expect(u.emailVerifiedAt).not.toBeNull();
  });

  it('rejects an invalid verification token', async () => {
    const res = await request(app).post('/api/v1/auth/verify-email').send({ token: 'x'.repeat(43) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_TOKEN');
  });
});
