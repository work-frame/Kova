/**
 * Every rate limit in one place. Values can be overridden per environment with
 * RATE_LIMIT_<NAME>="<max>/<windowSeconds>", e.g. RATE_LIMIT_LOGIN_IP="30/900".
 * "ip" = keyed by client IP; "user" = by account id when signed in, else IP.
 */
export type LimitPolicy = { max: number; windowSeconds: number; key: 'ip' | 'user' };

const defaults = {
  GLOBAL: { max: 300, windowSeconds: 60, key: 'ip' },
  // login failures are counted separately (see LOGIN_*); this caps raw login requests per IP
  LOGIN_IP: { max: 30, windowSeconds: 15 * 60, key: 'ip' },
  REGISTER: { max: 5, windowSeconds: 60 * 60, key: 'ip' },
  PASSWORD_RESET_IP: { max: 5, windowSeconds: 60 * 60, key: 'ip' },
  PASSWORD_RESET_EMAIL: { max: 3, windowSeconds: 60 * 60, key: 'ip' },
  VERIFY_EMAIL_RESEND: { max: 3, windowSeconds: 60 * 60, key: 'user' },
  REFRESH: { max: 30, windowSeconds: 5 * 60, key: 'ip' },
  ACCOUNT_WRITE: { max: 30, windowSeconds: 60, key: 'user' },
  BROWSE: { max: 120, windowSeconds: 60, key: 'user' },
  CART: { max: 60, windowSeconds: 60, key: 'user' },
  /** Coupon attempts: stops guessing codes through the bag */
  COUPON_APPLY: { max: 10, windowSeconds: 600, key: 'user' },
  CHECKOUT: { max: 10, windowSeconds: 10 * 60, key: 'user' },
  PAYMENT_INIT: { max: 10, windowSeconds: 10 * 60, key: 'user' },
  /** Seller application create and resubmit (seller portal 6.7) */
  SELLER_APPLY: { max: 3, windowSeconds: 24 * 60 * 60, key: 'user' },
  /** Every seller GET (6.7) */
  SELLER_READ: { max: 300, windowSeconds: 60, key: 'user' },
  SELLER_WRITE: { max: 60, windowSeconds: 60, key: 'user' },
  /** Stock adjustments: a stock count is many small requests (6.7) */
  SELLER_STOCK: { max: 120, windowSeconds: 60, key: 'user' },
  ADMIN_WRITE: { max: 60, windowSeconds: 60, key: 'user' },
} satisfies Record<string, LimitPolicy>;

export type LimitName = keyof typeof defaults;

function withOverride(name: string, base: LimitPolicy): LimitPolicy {
  const raw = process.env[`RATE_LIMIT_${name}`];
  const m = raw?.match(/^(\d+)\/(\d+)$/);
  return m ? { ...base, max: Number(m[1]), windowSeconds: Number(m[2]) } : base;
}

export const RATE_LIMITS = Object.fromEntries(
  Object.entries(defaults).map(([k, v]) => [k, withOverride(k, v)]),
) as Record<LimitName, LimitPolicy>;

/**
 * Login failure policy (custom counter: only failures count, success clears them).
 * No permanent lockout: cooldowns expire on their own.
 */
export const LOGIN_FAILURE_POLICY = {
  /** Failures allowed per email+IP before a cooldown starts */
  emailIpMax: 5,
  /** Progressive cooldowns (seconds) for the 1st, 2nd, 3rd+ time the threshold is hit */
  cooldowns: [15 * 60, 30 * 60, 60 * 60],
  /** Window for counting failures and remembering past cooldowns */
  windowSeconds: 24 * 60 * 60,
  /** Cross-IP attack signal: this many failures from at least `distinctIps` IPs in an hour */
  attackFailures: 20,
  attackDistinctIps: 5,
  attackWindowSeconds: 60 * 60,
} as const;

/** Session policy (README: docs/session-management.md) */
export const SESSION_POLICY = {
  accessTokenSeconds: 15 * 60,
  customer: { rememberMs: 30 * 24 * 3600_000, sessionMs: 24 * 3600_000, maxConcurrent: 10 },
  admin: { rememberMs: 8 * 3600_000, sessionMs: 8 * 3600_000, maxConcurrent: 3 },
  /** Concurrent refresh grace: a just-rotated token may be presented again for this long */
  refreshGraceSeconds: 30,
  /** Touch lastUsedAt at most this often (avoids a write on every request) */
  touchIntervalSeconds: 60,
} as const;
