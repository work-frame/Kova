import { LOGIN_FAILURE_POLICY as P } from '../../config/rateLimits.js';
import { env } from '../../config/env.js';
import { redis } from '../../shared/redis.js';
import { sha256 } from '../../shared/crypto.js';

/**
 * Brute-force protection without account lockout.
 *
 * - Failures are counted per (email + IP). After P.emailIpMax failures that pair gets a cooldown:
 *   15 min, then 30 min, then 60 min if it keeps happening within 24 h (progressive).
 * - Other IPs are NOT blocked for that email, so an attacker cannot lock a customer out of their
 *   own account. Raw login volume per IP is capped separately (LOGIN_IP limiter).
 * - Many failures for one email from many IPs raises an "attack suspected" signal (audit + email to
 *   the owner) but still does not block the real owner.
 * - A successful login clears that email + IP's counters.
 */
const id = (email: string) => sha256(email.trim().toLowerCase()).slice(0, 32);
const k = {
  fail: (e: string, ip: string) => `login:fail:${id(e)}:${ip}`,
  strikes: (e: string, ip: string) => `login:strikes:${id(e)}:${ip}`,
  cooldown: (e: string, ip: string) => `login:cool:${id(e)}:${ip}`,
  acctFail: (e: string) => `login:acct:${id(e)}`,
  acctIps: (e: string) => `login:acctips:${id(e)}`,
  flagged: (e: string) => `login:flag:${id(e)}`,
};

const enabled = () => env.RATE_LIMITS_DISABLED !== 'true';

async function ready() {
  if (redis.status === 'wait') await redis.connect();
}

/** Seconds left on a cooldown for this email + IP, or 0. */
export async function cooldownRemaining(email: string, ip: string) {
  if (!enabled()) return 0;
  await ready();
  const ttl = await redis.ttl(k.cooldown(email, ip));
  return ttl > 0 ? ttl : 0;
}

/** Record a failed attempt. Returns the new cooldown (seconds) if one started, and whether an attack is suspected. */
export async function recordFailure(email: string, ip: string) {
  if (!enabled()) return { cooldownSeconds: 0, attackSuspected: false };
  await ready();
  const [[, fails]] = (await redis.multi()
    .incr(k.fail(email, ip)).expire(k.fail(email, ip), P.windowSeconds)
    .incr(k.acctFail(email)).expire(k.acctFail(email), P.attackWindowSeconds, 'NX')
    .sadd(k.acctIps(email), ip).expire(k.acctIps(email), P.attackWindowSeconds, 'NX')
    .exec()) as [[null, number], ...unknown[]];

  let cooldownSeconds = 0;
  if (fails >= P.emailIpMax) {
    const strikes = await redis.incr(k.strikes(email, ip));
    await redis.expire(k.strikes(email, ip), P.windowSeconds);
    cooldownSeconds = P.cooldowns[Math.min(strikes, P.cooldowns.length) - 1];
    await redis.multi().set(k.cooldown(email, ip), '1', 'EX', cooldownSeconds).del(k.fail(email, ip)).exec();
  }

  const [acctFails, distinctIps] = await Promise.all([
    redis.get(k.acctFail(email)).then(Number),
    redis.scard(k.acctIps(email)),
  ]);
  let attackSuspected = false;
  if (acctFails >= P.attackFailures && distinctIps >= P.attackDistinctIps) {
    // raise once per window
    attackSuspected = (await redis.set(k.flagged(email), '1', 'EX', P.attackWindowSeconds, 'NX')) === 'OK';
  }
  return { cooldownSeconds, attackSuspected };
}

export async function recordSuccess(email: string, ip: string) {
  if (!enabled()) return;
  await ready();
  await redis.del(k.fail(email, ip), k.strikes(email, ip), k.cooldown(email, ip));
}
