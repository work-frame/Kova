# Session management

## Model

| Thing | Lives in | Lifetime |
|---|---|---|
| **Session** (a signed-in device) | `sessions` table | Customer: 30 days with "remember me", else 24 h. Admin: 8 h. |
| **Access token** (JWT, HS256) | Frontend memory only | 15 minutes. Claims: `sub` (user), `sid` (session), `role`. |
| **Refresh token** (256-bit random) | `kova_rt` cookie; DB stores SHA-256 hash | Single use; successor keeps the session's original expiry |

Every authenticated request verifies the JWT **and** loads the session row (one indexed query), so ending
a session takes effect immediately, not after 15 minutes. The user's role and status come from the
database row, not the token, so suspensions and role changes apply at once.

## Lifecycle

```
login/register ──► session created ──► refresh (rotate) ──► ... ──► expiry
                         │                    │
                         │                    └─ reused old token after grace ──► session ended (refresh_reuse)
                         ├─ logout ──────────────────────────────────────────────► ended (logout)
                         ├─ "end this session" from another device ──────────────► ended (user_revoked)
                         ├─ logout-all ──────────────────────────────────────────► all ended (logout_all)
                         ├─ password change ─────────────────────────────────────► others ended (password_changed)
                         ├─ password reset ──────────────────────────────────────► all ended (password_reset)
                         ├─ 11th customer / 4th admin sign-in ───────────────────► least recently used ended (session_limit)
                         └─ account suspended ───────────────────────────────────► rejected on next request
```

## Refresh rotation and concurrent tabs

`POST /api/v1/auth/refresh` runs in one transaction:

1. `SELECT ... FOR UPDATE` on the token row. Two requests with the same token are serialised.
2. Not used yet: mark used, insert successor, write `rt:grace:<hash(old)> = successor` to Redis
   (30 s TTL) **before commit**, return the successor.
3. Already used, grace entry present: a parallel request from another tab. Return the **same** successor.
   No new token, no alarm.
4. Already used, no grace entry: the token was copied and replayed later. The session is ended
   (`refresh_reuse`), audited, and both the attacker and the real holder must sign in again.

Trade-off: the raw successor sits in Redis for 30 seconds. Redis is private and the window is short;
in exchange, users with several tabs are never logged out by accident. Tested in `tests/sessions.test.ts`.

## Concurrent-session policy

Configurable in `src/config/rateLimits.ts` (`SESSION_POLICY`): customers 10, admins 3. Signing in beyond the
limit ends the least recently used session instead of refusing the sign-in (refusing would let a lost
device lock the owner out). Sign-ins for one user are serialised with a row lock, so racing logins
cannot exceed the limit.

## Cookie configuration

| Attribute | Value | Why |
|---|---|---|
| `HttpOnly` | always | JavaScript (including injected scripts) cannot read it |
| `Secure` | production default (`COOKIE_SECURE`) | Never sent over plain HTTP |
| `SameSite` | `Strict` (`COOKIE_SAMESITE`) | Not sent on cross-site requests |
| `Path` | `/api/v1/auth` | Only the auth endpoints receive it |
| `Domain` | unset by default (`COOKIE_DOMAIN`) | Host-only cookie |
| `Expires` | session expiry if "remember me", else none | Browser-session cookie otherwise |

Local development uses `Secure=false` because `http://localhost` has no TLS.

## Endpoints

| Method | Path | Auth |
|---|---|---|
| POST | `/auth/register` | none (rate limited) |
| POST | `/auth/login` | none (rate limited + login guard) |
| POST | `/auth/refresh` | refresh cookie + CSRF checks |
| POST | `/auth/logout` | refresh cookie + CSRF checks |
| POST | `/auth/logout-all` | access token |
| GET | `/auth/me` | access token |
| POST | `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-email` | none (rate limited) |
| POST | `/auth/resend-verification` | access token |
| GET | `/account/sessions` | access token |
| DELETE | `/account/sessions/:id` | access token (own sessions only) |
| POST | `/account/change-password` | access token |

## Frontend integration rules (next phase)

- Keep the access token in memory (a module variable), never `localStorage`.
- On 401 `UNAUTHORIZED`/expired token: call `/auth/refresh` once (credentials: include, header
  `X-KOVA-Client: web`), retry the request; share one in-flight refresh across parallel calls.
- On 401 `SESSION_ENDED` from refresh: clear state and send the user to sign in.
- On page load: call `/auth/refresh` to restore the session from the cookie.
