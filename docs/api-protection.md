# API protection

## Middleware order (`backend/src/app.ts`)

| # | Middleware | Rejects |
|---|---|---|
| 1 | `trust proxy` (from `TRUST_PROXY`) | — (decides which IP is "the client") |
| 2 | Helmet | — (security headers) |
| 3 | CORS allowlist (`CORS_ORIGIN`, credentials, allowed headers) | Browsers from other origins |
| 4 | `express.json({ limit: '100kb' })` | Oversized / malformed bodies (413 / 400) |
| 5 | Cookie parser, request id, logging | — |
| 6 | `limit('GLOBAL')` | Floods per IP (429) |
| 7 | Route: CSRF guard (cookie endpoints only) | Missing header, foreign origin (403) |
| 8 | Route: `requireAuth` | Missing/invalid token, ended session, suspended user (401) |
| 9 | Route: named rate limit | Over the policy (429) |
| 10 | Route: `validate()` with strict Zod schemas | Bad or unknown fields (422) |
| 11 | Route: role / ownership checks | Wrong role (403), others' resources (404) |
| 12 | Handler → service (transactions, server-side maths) | Business rule violations (409/422) |
| 13 | `notFoundHandler`, `errorHandler` | Unknown routes (404); everything else safely (500) |

## Rate-limit policies (`backend/src/config/rateLimits.ts`)

Override any policy with `RATE_LIMIT_<NAME>="<max>/<windowSeconds>"`. Responses over a limit are
`429` with `Retry-After`, `RateLimit` / `RateLimit-Policy` headers and `{ code, message, retryAfterSeconds }`.

| Name | Key | Default | Applies to |
|---|---|---|---|
| GLOBAL | IP | 300 / 1 min | every API request |
| LOGIN_IP | IP | 30 / 15 min | `/auth/login` (all attempts) |
| REGISTER | IP | 5 / 1 h | `/auth/register` |
| PASSWORD_RESET_IP | IP | 5 / 1 h | forgot / reset / verify-email |
| PASSWORD_RESET_EMAIL | email (custom) | 3 / 1 h | reset emails actually sent |
| VERIFY_EMAIL_RESEND | user | 3 / 1 h | `/auth/resend-verification` |
| REFRESH | IP | 30 / 5 min | `/auth/refresh` |
| ACCOUNT_WRITE | user | 30 / 1 min | profile, password, sessions, addresses |
| BROWSE | IP | 120 / 1 min | `/categories`, `/products/*`, `/home` (public, no sign-in) |
| CART | user | 60 / 1 min | bag and wishlist changes |
| COUPON_APPLY | user | 10 / 10 min | `PUT /bag/coupon` (stops guessing codes) |
| CHECKOUT | user | 10 / 10 min | checkout (next phase) |
| PAYMENT_INIT | user | 10 / 10 min | payment start (payments phase) |
| SELLER_WRITE | user | 60 / 1 min | seller portal writes |
| ADMIN_WRITE | user | 60 / 1 min | admin writes |

"user" policies key by account when signed in (people behind one shared IP don't block each other)
and fall back to IP otherwise.

### Login guard (custom, `auth/loginGuard.ts`)

Counts **failures only**; success clears them. Keys use a hash of the email, never the raw address.

| Rule | Value |
|---|---|
| Failures per email + IP before cooldown | 5 |
| Cooldowns (1st, 2nd, 3rd+ within 24 h) | 15 min, 30 min, 60 min |
| Other IPs for the same email | **not blocked** (no lockout DoS) |
| Attack signal | ≥ 20 failures from ≥ 5 IPs in 1 h → audit event + email to owner; no block |

## Proxies and client IPs

IP-based limits are only as good as the IP. Express takes the client IP from `X-Forwarded-For` **only**
when the immediate peer is a trusted proxy (`TRUST_PROXY`):

- Local: `loopback`.
- One reverse proxy (Nginx, Render, Railway): `1`.
- Cloudflare in front: list Cloudflare's published IP ranges (https://www.cloudflare.com/ips/) plus your
  own proxy, e.g. `TRUST_PROXY=173.245.48.0/20,103.21.244.0/22,...`. Do not trust `CF-Connecting-IP`
  from arbitrary peers.
- Never `true`: any client could then claim any IP and bypass limits. Startup refuses it in production.

## Idempotency (checkout and payment start)

Clients send `Idempotency-Key: <uuid>` with checkout and payment-start requests. The server stores
`(user, scope, key, hash(request), response)` in `idempotency_keys` for 24 h:

- Same key, same request → the stored response is returned; nothing runs twice.
- Same key, different request → `422 IDEMPOTENCY_KEY_REUSED`.
- Orders also carry a unique `(user_id, idempotency_key)`, and `payments` allows one open attempt per
  order, so duplicates are blocked by the database even if application code is bypassed.

Implemented with the checkout and payments modules; the tables and constraints exist and are tested now.

## Error responses

All errors: `{ code, message, status, fieldErrors? }`. Unknown errors return
`500 INTERNAL_ERROR` with a generic message and are logged server-side with the request id
(`x-request-id` header) for tracing.
