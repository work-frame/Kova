# KOVA security architecture

Scope: the KOVA marketplace API (`backend/`). Companion docs: [session-management.md](session-management.md),
[api-protection.md](api-protection.md). Decisions: [adr/0003-api-security.md](adr/0003-api-security.md).

## Principles

1. **The server is the source of truth** for prices, discounts, delivery, VAT, stock and payment status.
   The browser sends only *what* it wants (variant id, quantity, coupon code), never amounts.
2. **Defense in layers.** Every request passes the same middleware pipeline (api-protection.md).
3. **Database rules back up code rules.** Postgres constraints stop impossible states even if code has a bug.
4. **Fail closed, answer safely.** Errors use one shape (`code, message, status, fieldErrors`); no stack
   traces, SQL or internal names reach clients.
5. **Least information.** Login and password reset never reveal whether an email is registered.

## Threats and controls

| Threat | Controls | Where |
|---|---|---|
| Password guessing | Argon2id hashes; per email+IP progressive cooldowns; per-IP cap; cross-IP attack signal; generic errors; timing equalised for unknown emails | `auth/loginGuard.ts`, `auth/auth.service.ts` |
| Account lockout as DoS | No account-wide lock: cooldowns are per email **and** IP and expire on their own | `config/rateLimits.ts` |
| Stolen refresh token | Rotation, single use, theft detection ends the session; tokens stored as SHA-256 hashes | `auth/sessions.service.ts` |
| Stolen access token | 15-minute lifetime; session checked on every request, so logout/revocation is immediate | `middleware/auth.ts` |
| CSRF | Access token in `Authorization` header (not a cookie); cookie endpoints require allowlisted Origin/Referer + `X-KOVA-Client` header; cookie `SameSite=Strict`, path-scoped | `middleware/csrf.ts`, `auth/cookies.ts` |
| XSS stealing tokens | Refresh token is `HttpOnly`; access token kept in memory, never localStorage; Helmet headers | frontend integration, `app.ts` |
| Mass assignment | Strict Zod schemas reject unknown keys; services map fields explicitly | `*.schemas.ts`, services |
| IDOR (other customers' data) | Every query scoped by `user_id`; foreign ids return 404 | account, orders services |
| Request flooding | Redis-backed limits per IP / per account; body size 100 KB | `middleware/rateLimit.ts` |
| Spoofed client IP | `trust proxy` only for configured proxies (`TRUST_PROXY`); never `true` | `config/env.ts` |
| Price manipulation | Prices read from the database on every bag read; strict bodies reject price/total fields; price changes must be acknowledged against the live price | `bag/bag.service.ts`, checkout (next) |
| Inventory races | Conditional `UPDATE ... WHERE stock >= n` in one transaction; `CHECK (stock >= 0)` | checkout (next), schema |
| Duplicate orders / payments | `Idempotency-Key` + `idempotency_keys` table; unique `(user, key)` on orders; one open payment per order (partial unique index) | schema, checkout/payments |
| Coupon abuse | Bag preview never redeems; per-user and global limits checked; 10 attempts per 10 min; store coupons only discount that store; atomic reservation at checkout | `bag/bag.service.ts`, checkout (next) |
| Forged / replayed webhooks | HMAC signature check (constant time); unique `(provider, event_id)`; re-verify with provider API before marking paid | payments (last phase) |
| Seller overreach | Sellers only see their own products and their own `seller_orders`; admin approves stores and products | seller module |
| Admin account takeover | Shorter sessions (8 h, max 3); **TOTP MFA required before production launch** (roadmap) | auth, admin |
| Secrets in logs | Pino redaction of auth headers, cookies, passwords, tokens | `shared/logger.ts` |

## Security assumptions

- TLS terminates at the proxy/CDN; the API runs behind it with `TRUST_PROXY` set to that proxy.
- Postgres and Redis are on a private network, not reachable from the internet.
- The frontend and API share a site (e.g. `shop.example` and `api.shop.example`) so `SameSite=Strict`
  cookies work. Different sites would need `SameSite=None; Secure` plus the CSRF header (already required).
- Redis holds only counters, the 30-second refresh grace map, and nothing long-lived. Losing Redis
  temporarily lifts rate limits and grace handling; sessions themselves live in Postgres.

## Environment variables (security-relevant)

| Variable | Purpose | Production rule |
|---|---|---|
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Token signing | 32+ random chars; placeholders refused at startup |
| `CORS_ORIGIN` | Comma-separated exact frontend origins | Only real origins |
| `WEB_APP_URL` | Base URL for email links | Real site URL |
| `TRUST_PROXY` | Which proxies may set the client IP | Hop count or proxy CIDRs; `true` refused |
| `COOKIE_SECURE` | `Secure` flag on refresh cookie | Defaults to true; `false` refused |
| `COOKIE_SAMESITE` | `strict` (default) or `lax` | `strict` unless cross-site deployment |
| `COOKIE_DOMAIN` | Optional parent domain for the cookie | Leave empty (host-only) unless needed |
| `RATE_LIMIT_<NAME>` | Override a limit: `"<max>/<seconds>"` | Optional |
| `RATE_LIMITS_DISABLED` | Test-only switch | Refused in production |

## Roadmap items (tracked)

| Item | When |
|---|---|
| Admin TOTP MFA (+ recovery codes) | Admin phase, **before production launch** |
| CAPTCHA on login after the attack signal fires | Before launch, if attack signals appear |
| Webhook signature + replay handling | Payments phase (tables and constraints already exist) |
| Idempotency middleware for checkout/payment start | Checkout and payments phases (table exists) |
| Dependency audit in CI (`npm audit --omit=dev`) | CI setup |
