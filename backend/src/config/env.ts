import { existsSync } from 'node:fs';
import { z } from 'zod';

// Load backend/.env when present (does not override variables already set)
if (existsSync('.env')) process.loadEnvFile('.env');

/**
 * All configuration comes from environment variables and is validated at startup.
 * The process refuses to start with missing or malformed settings.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  /** Comma-separated exact origins allowed to call the API with credentials */
  CORS_ORIGIN: z.string().min(1),
  /** Frontend base URL used in email links (reset password, verify email) */
  WEB_APP_URL: z.string().url().default('http://localhost:5173'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  /**
   * Express "trust proxy": which reverse proxies may set X-Forwarded-For.
   * "false" (no proxy), a hop count ("1"), or comma-separated IPs/CIDRs (e.g. Cloudflare ranges).
   * Never "true": that trusts any client-supplied header and breaks IP rate limits.
   */
  TRUST_PROXY: z.string().default('loopback'),
  /** Refresh cookie settings (deployment-specific) */
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  COOKIE_SAMESITE: z.enum(['strict', 'lax']).default('strict'),
  /** Leave empty for host-only cookies; set e.g. ".example.com" only if the API and site share a parent domain */
  COOKIE_DOMAIN: z.string().optional(),
  /** Set to "true" only in automated tests that need to bypass Redis rate limits */
  RATE_LIMITS_DISABLED: z.enum(['true', 'false']).default('false'),
  /** VAT in basis points (750 = 7.5%). Provisional: confirm against current Nigerian tax rules before launch. */
  VAT_RATE_BPS: z.coerce.number().int().min(0).max(5000).default(750),
  /** Whether delivery charges carry VAT. Provisional, same review. */
  VAT_ON_DELIVERY: z.enum(['true', 'false']).default('false'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  MAIL_FROM: z.string().default('KOVA <no-reply@kova.ng>'),
});

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production') {
    if (parsed.data.JWT_ACCESS_SECRET.startsWith('change-me') || parsed.data.JWT_REFRESH_SECRET.startsWith('change-me')) {
      throw new Error('Refusing to start in production with placeholder JWT secrets.');
    }
    if (parsed.data.TRUST_PROXY === 'true') throw new Error('TRUST_PROXY=true is unsafe; list proxy IPs or a hop count.');
    if (parsed.data.COOKIE_SECURE === 'false') throw new Error('COOKIE_SECURE must not be false in production.');
    if (parsed.data.RATE_LIMITS_DISABLED === 'true') throw new Error('Rate limits cannot be disabled in production.');
  }
  return parsed.data;
}

export const env = loadEnv();
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
export const corsOrigins = env.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);

/** Express "trust proxy" value parsed from TRUST_PROXY */
export const trustProxy: boolean | number | string | string[] = (() => {
  const v = env.TRUST_PROXY.trim();
  if (v === 'false') return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v.split(',').map((s) => s.trim());
})();

export const cookieConfig = {
  secure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProd,
  sameSite: env.COOKIE_SAMESITE,
  domain: env.COOKIE_DOMAIN || undefined,
} as const;
