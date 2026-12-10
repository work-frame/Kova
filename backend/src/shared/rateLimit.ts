import { redis } from './redis.js';

async function ready() {
  if (redis.status === 'wait') await redis.connect();
}

/**
 * Fixed-window counter in Redis. Returns whether the action is still allowed and,
 * if not, how many seconds until the window resets. Shared across API instances.
 */
export async function hit(key: string, max: number, windowSeconds: number) {
  await ready();
  const k = `rl:${key}`;
  const [[, count], [, ttl]] = (await redis.multi().incr(k).ttl(k).exec()) as [[null, number], [null, number]];
  if (ttl < 0) await redis.expire(k, windowSeconds);
  return { allowed: count <= max, count, retryAfter: ttl > 0 ? ttl : windowSeconds };
}

/** Current count without incrementing. */
export async function peek(key: string) {
  await ready();
  return Number((await redis.get(`rl:${key}`)) ?? 0);
}

export async function clear(key: string) {
  await ready();
  await redis.del(`rl:${key}`);
}
