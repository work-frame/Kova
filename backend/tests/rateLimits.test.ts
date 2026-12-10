import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { auditEvents } from '../src/db/schema.js';
import { redis } from '../src/shared/redis.js';
import { testOutbox } from '../src/shared/mailer.js';
import { sha256 } from '../src/shared/crypto.js';
import { app, authed, closeConnections, login, makeUser, resetDatabase } from './helpers.js';

afterAll(closeConnections);
beforeEach(resetDatabase);

const ATTACKER = '198.51.100.66';
const OWNER = '203.0.113.10';

async function failTimes(email: string, n: number, ip = ATTACKER) {
  let last;
  for (let i = 0; i < n; i++) last = await login(email, 'WrongPass1', { ip });
  return last!.res;
}

describe('login brute-force protection', () => {
  it('starts a 15-minute cooldown for an email + IP after 5 failures', async () => {
    const u = await makeUser();
    await failTimes(u.email, 5);
    const blocked = await login(u.email, 'Passw0rd!x', { ip: ATTACKER }); // even the right password waits
    expect(blocked.res.status).toBe(429);
    expect(blocked.res.body.code).toBe('LOGIN_COOLDOWN');
    expect(blocked.res.body.message).toMatch(/15 minutes/);
  });

  it('does NOT lock the real owner out from their own IP (no account-wide lockout)', async () => {
    const u = await makeUser();
    await failTimes(u.email, 5, ATTACKER);
    const owner = await login(u.email, 'Passw0rd!x', { ip: OWNER });
    expect(owner.res.status).toBe(200);
  });

  it('makes cooldowns longer on repeat offences (progressive)', async () => {
    const u = await makeUser();
    await failTimes(u.email, 5);
    const key = (await redis.keys('login:cool:*'))[0];
    expect(await redis.ttl(key)).toBeGreaterThan(14 * 60);
    await redis.del(key); // first cooldown expires
    await failTimes(u.email, 5);
    expect(await redis.ttl((await redis.keys('login:cool:*'))[0])).toBeGreaterThan(29 * 60);
  });

  it('clears the failure count after a successful login', async () => {
    const u = await makeUser();
    await failTimes(u.email, 4);
    expect((await login(u.email, 'Passw0rd!x', { ip: ATTACKER })).res.status).toBe(200);
    // 4 more failures must not trigger the cooldown, because the earlier 4 were cleared
    await failTimes(u.email, 4);
    expect((await login(u.email, 'Passw0rd!x', { ip: ATTACKER })).res.status).toBe(200);
  });

  it('flags a cross-IP attack, alerts the owner, and still lets the owner in', async () => {
    const u = await makeUser();
    for (let ip = 1; ip <= 5; ip++) await failTimes(u.email, 4, `192.0.2.${ip}`);
    await new Promise((r) => setTimeout(r, 50));
    const events = await db.select().from(auditEvents).where(eq(auditEvents.userId, u.id));
    expect(events.some((e) => e.type === 'login_attack_suspected')).toBe(true);
    expect(testOutbox.some((m) => m.to === u.email && /Unusual sign-in attempts/.test(m.subject))).toBe(true);
    expect((await login(u.email, 'Passw0rd!x', { ip: OWNER })).res.status).toBe(200);
  });

  it('caps raw login requests per IP (30 per 15 minutes)', async () => {
    // different emails, so the email + IP cooldown never triggers: this is the IP-wide cap
    for (let i = 0; i < 30; i++) await login(`probe${i}@test.ng`, 'WrongPass1', { ip: ATTACKER });
    const res = (await login('probe-final@test.ng', 'WrongPass1', { ip: ATTACKER })).res;
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // a different IP is unaffected
    expect((await login('probe-final@test.ng', 'WrongPass1', { ip: OWNER })).res.status).toBe(401);
  });

  it('stores no raw emails in Redis keys', async () => {
    const u = await makeUser({ email: 'private.person@test.ng' });
    await failTimes(u.email, 2);
    const keys = await redis.keys('login:*');
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.join(' ')).not.toContain('private.person');
    expect(keys.some((k) => k.includes(sha256('private.person@test.ng').slice(0, 32)))).toBe(true);
  });
});

describe('endpoint rate limits', () => {
  it('limits registrations per IP and explains when to retry', async () => {
    const body = (i: number) => ({ firstName: 'A', lastName: 'B', email: `r${i}@test.ng`, password: 'Str0ngPass!', acceptTerms: true });
    for (let i = 0; i < 5; i++) {
      expect((await request(app).post('/api/v1/auth/register').set('X-Forwarded-For', ATTACKER).send(body(i))).status).toBe(201);
    }
    const res = await request(app).post('/api/v1/auth/register').set('X-Forwarded-For', ATTACKER).send(body(99));
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
    expect(res.headers['ratelimit']).toBeDefined();
    expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('limits password-reset emails per address without revealing anything', async () => {
    const u = await makeUser();
    for (let i = 0; i < 4; i++) {
      const res = await request(app).post('/api/v1/auth/forgot-password').set('X-Forwarded-For', `192.0.2.${i}`).send({ email: u.email });
      expect(res.status).toBe(200);
    }
    expect(testOutbox.filter((m) => m.to === u.email)).toHaveLength(3);
  });

  it('keys signed-in limits by account, not IP', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const ta = (await login(a.email)).token;
    const tb = (await login(b.email)).token;
    for (let i = 0; i < 30; i++) {
      await request(app).patch('/api/v1/account/profile').set(authed(ta)).send({ firstName: `A${i}` });
    }
    const limited = await request(app).patch('/api/v1/account/profile').set(authed(ta)).send({ firstName: 'Late' });
    expect(limited.status).toBe(429);
    // same IP, different account: unaffected
    expect((await request(app).patch('/api/v1/account/profile').set(authed(tb)).send({ firstName: 'Fine' })).status).toBe(200);
  });
});
