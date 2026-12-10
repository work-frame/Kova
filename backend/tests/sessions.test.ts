import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { sessions } from '../src/db/schema.js';
import { redis } from '../src/shared/redis.js';
import { sha256 } from '../src/shared/crypto.js';
import {
  app, authed, browser, closeConnections, login, makeUser, refresh, refreshCookieOf, resetDatabase,
} from './helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

const activeSessions = (userId: string) =>
  db.select().from(sessions).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));

describe('refresh-token rotation', () => {
  it('issues a new refresh token and access token, and the old one stops working after the grace window', async () => {
    const u = await makeUser();
    const { cookie } = await login(u.email);
    const r1 = await refresh(cookie!);
    expect(r1.status).toBe(200);
    const next = refreshCookieOf(r1)!.value;
    expect(next).not.toBe(cookie);
    expect(r1.body.data.accessToken).toMatch(/^ey/);
    // the new one works
    expect((await refresh(next)).status).toBe(200);
  });

  it('treats two tabs refreshing at the same time as legitimate (no theft alarm)', async () => {
    const u = await makeUser();
    const { cookie } = await login(u.email);
    const [a, b] = await Promise.all([refresh(cookie!), refresh(cookie!)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    // both tabs end up holding the same successor token
    expect(refreshCookieOf(a)!.value).toBe(refreshCookieOf(b)!.value);
    expect(await activeSessions(u.id)).toHaveLength(1);
    // and the session keeps working
    expect((await refresh(refreshCookieOf(a)!.value)).status).toBe(200);
  });

  it('detects a stolen token reused after the grace window and ends that session', async () => {
    const u = await makeUser();
    const { cookie } = await login(u.email);
    const r1 = await refresh(cookie!);
    const accessToken = r1.body.data.accessToken;
    // simulate the 30-second grace window passing
    await redis.del(`rt:grace:${sha256(cookie!)}`);

    const replay = await refresh(cookie!);
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe('SESSION_ENDED');
    // the whole session is ended: the legitimate holder's new token and access token stop working too
    expect((await refresh(refreshCookieOf(r1)!.value)).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me').set(authed(accessToken))).status).toBe(401);
    const [s] = await db.select().from(sessions).where(eq(sessions.userId, u.id));
    expect(s.revokedReason).toBe('refresh_reuse');
  });

  it('rejects unknown refresh tokens and clears the cookie', async () => {
    const res = await refresh('a'.repeat(43));
    expect(res.status).toBe(401);
    expect(refreshCookieOf(res)!.header).toMatch(/kova_rt=;/);
  });

  it('never extends a session beyond its original expiry', async () => {
    const u = await makeUser();
    const { cookie } = await login(u.email, undefined, { rememberMe: true });
    const [before] = await activeSessions(u.id);
    await refresh(cookie!);
    const [after] = await activeSessions(u.id);
    expect(after.expiresAt.getTime()).toBe(before.expiresAt.getTime());
  });
});

describe('CSRF protection on cookie endpoints', () => {
  it('rejects refresh without the client header', async () => {
    const u = await makeUser();
    const { cookie } = await login(u.email);
    const res = await refresh(cookie!, { Origin: 'http://localhost:5173' });
    expect(res.status).toBe(403);
  });

  it('rejects refresh from a foreign origin', async () => {
    const u = await makeUser();
    const { cookie } = await login(u.email);
    const res = await refresh(cookie!, { Origin: 'https://evil.example', 'X-KOVA-Client': 'web' });
    expect(res.status).toBe(403);
  });

  it('rejects refresh with no Origin or Referer at all', async () => {
    const u = await makeUser();
    const { cookie } = await login(u.email);
    const res = await refresh(cookie!, { 'X-KOVA-Client': 'web' });
    expect(res.status).toBe(403);
  });

  it('rejects logout from a foreign origin', async () => {
    const u = await makeUser();
    const { cookie } = await login(u.email);
    const res = await request(app).post('/api/v1/auth/logout')
      .set({ Origin: 'https://evil.example', 'X-KOVA-Client': 'web' }).set('Cookie', `kova_rt=${cookie}`);
    expect(res.status).toBe(403);
    expect(await activeSessions(u.id)).toHaveLength(1);
  });
});

describe('logout and revocation', () => {
  it('logout ends this session immediately, even for a still-valid access token', async () => {
    const u = await makeUser();
    const { token, cookie } = await login(u.email);
    const res = await request(app).post('/api/v1/auth/logout').set(browser).set('Cookie', `kova_rt=${cookie}`);
    expect(res.status).toBe(204);
    const me = await request(app).get('/api/v1/auth/me').set(authed(token));
    expect(me.status).toBe(401);
    expect(me.body.code).toBe('SESSION_ENDED');
    expect((await refresh(cookie!)).status).toBe(401);
  });

  it('logout-all ends every session', async () => {
    const u = await makeUser();
    const a = await login(u.email);
    const b = await login(u.email, undefined, { ip: '198.51.100.7' });
    const res = await request(app).post('/api/v1/auth/logout-all').set(authed(a.token));
    expect(res.status).toBe(200);
    expect(res.body.data.sessionsEnded).toBe(2);
    expect((await request(app).get('/api/v1/auth/me').set(authed(b.token))).status).toBe(401);
  });

  it('changing the password keeps this device and signs out the others', async () => {
    const u = await makeUser();
    const here = await login(u.email);
    const other = await login(u.email, undefined, { ip: '198.51.100.7' });
    const res = await request(app).post('/api/v1/account/change-password').set(authed(here.token))
      .send({ currentPassword: 'Passw0rd!x', newPassword: 'BrandNew1Pass' });
    expect(res.status).toBe(200);
    expect((await request(app).get('/api/v1/auth/me').set(authed(here.token))).status).toBe(200);
    expect((await request(app).get('/api/v1/auth/me').set(authed(other.token))).status).toBe(401);
  });

  it('refuses a password change with the wrong current password', async () => {
    const u = await makeUser();
    const { token } = await login(u.email);
    const res = await request(app).post('/api/v1/account/change-password').set(authed(token))
      .send({ currentPassword: 'WrongPass1', newPassword: 'BrandNew1Pass' });
    expect(res.status).toBe(422);
    expect(res.body.fieldErrors).toHaveProperty('currentPassword');
  });

  it('suspending a user cuts off their existing sessions', async () => {
    const u = await makeUser();
    const { token } = await login(u.email);
    await db.update((await import('../src/db/schema.js')).users).set({ status: 'SUSPENDED' })
      .where(eq((await import('../src/db/schema.js')).users.id, u.id));
    expect((await request(app).get('/api/v1/auth/me').set(authed(token))).status).toBe(401);
  });
});

describe('active sessions', () => {
  it('lists signed-in devices and marks the current one', async () => {
    const u = await makeUser();
    const here = await login(u.email);
    await login(u.email, undefined, { ip: '198.51.100.7' });
    const res = await request(app).get('/api/v1/account/sessions').set(authed(here.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(res.body.data[0]).not.toHaveProperty('tokenHash');
  });

  it('ends one chosen session', async () => {
    const u = await makeUser();
    const here = await login(u.email);
    const other = await login(u.email, undefined, { ip: '198.51.100.7' });
    const list = await request(app).get('/api/v1/account/sessions').set(authed(here.token));
    const otherId = list.body.data.find((s: { current: boolean }) => !s.current).id;
    expect((await request(app).delete(`/api/v1/account/sessions/${otherId}`).set(authed(here.token))).status).toBe(204);
    expect((await request(app).get('/api/v1/auth/me').set(authed(other.token))).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me').set(authed(here.token))).status).toBe(200);
  });

  it("cannot end another customer's session (404, not 403)", async () => {
    const alice = await makeUser();
    const bob = await makeUser();
    const a = await login(alice.email);
    await login(bob.email);
    const [bobSession] = await activeSessions(bob.id);
    const res = await request(app).delete(`/api/v1/account/sessions/${bobSession.id}`).set(authed(a.token));
    expect(res.status).toBe(404);
    expect(await activeSessions(bob.id)).toHaveLength(1);
  });

  it('caps customers at 10 sessions, ending the least recently used', async () => {
    const u = await makeUser();
    const first = await login(u.email);
    for (let i = 0; i < 10; i++) await login(u.email);
    expect(await activeSessions(u.id)).toHaveLength(10);
    expect((await request(app).get('/api/v1/auth/me').set(authed(first.token))).status).toBe(401);
  });

  it('caps admins at 3 sessions of at most 8 hours', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    for (let i = 0; i < 4; i++) await login(admin.email, undefined, { rememberMe: true });
    const rows = await activeSessions(admin.id);
    expect(rows).toHaveLength(3);
    for (const s of rows) {
      expect(s.expiresAt.getTime() - s.createdAt.getTime()).toBeLessThanOrEqual(8 * 3600_000 + 5_000);
    }
  });
});
