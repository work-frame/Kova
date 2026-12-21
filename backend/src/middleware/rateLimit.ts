import type { Request, RequestHandler, Response } from 'express';
import { rateLimit, ipKeyGenerator, type RateLimitInfo } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { env } from '../config/env.js';
import { RATE_LIMITS, type LimitName } from '../config/rateLimits.js';
import { redis } from '../shared/redis.js';

/** Client IP as Express resolved it (respects TRUST_PROXY; never raw X-Forwarded-For). */
export const clientIp = (req: Request) => req.ip ?? req.socket.remoteAddress ?? 'unknown';

/** Signed-in user id if the auth middleware ran, else null. */
const userIdOf = (res: Response): string | null => (res.locals.auth?.userId as string | undefined) ?? null;

/**
 * Build a Redis-backed limiter for a named policy from src/config/rateLimits.ts.
 * "user" policies key by account when signed in (so shared Wi-Fi/NAT users don't block each other)
 * and fall back to IP. Responds 429 with Retry-After and the standard RateLimit headers.
 */
export function limit(name: LimitName, opts: { keyExtra?: (req: Request) => string | undefined } = {}): RequestHandler & { limitName: LimitName } {
  const policy = RATE_LIMITS[name];
  const limiter = rateLimit({
    windowMs: policy.windowSeconds * 1000,
    limit: policy.max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.RATE_LIMITS_DISABLED === 'true',
    store: new RedisStore({
      prefix: `rl:${name}:`,
      sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as Promise<RedisReply>,
    }),
    keyGenerator: (req, res) => {
      const base = policy.key === 'user' && userIdOf(res) ? `u:${userIdOf(res)}` : `ip:${ipKeyGenerator(clientIp(req))}`;
      const extra = opts.keyExtra?.(req);
      return extra ? `${base}:${extra}` : base;
    },
    handler: (req, res) => {
      const reset = (req as Request & { rateLimit?: RateLimitInfo }).rateLimit?.resetTime;
      const retryAfter = reset ? Math.max(1, Math.ceil((reset.getTime() - Date.now()) / 1000)) : policy.windowSeconds;
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        code: 'RATE_LIMITED',
        message: `Too many requests. Please try again in ${humanize(retryAfter)}.`,
        status: 429,
        retryAfterSeconds: retryAfter,
      });
    },
  });
  // Tagged with its policy name so the route-table tests can check which limit a route uses
  return Object.assign(limiter, { limitName: name });
}

export function humanize(seconds: number) {
  if (seconds < 90) return `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 90 ? `${minutes} minutes` : `${Math.ceil(minutes / 60)} hours`;
}
