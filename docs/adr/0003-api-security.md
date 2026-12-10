# ADR 0003: API security, rate limiting and sessions

**Date:** 2026-12-10 · **Status:** Accepted (reviewed with modifications by the project owner)

## Decisions
- **Sessions table + rotating refresh tokens** (hashed) in an HttpOnly, SameSite=Strict, path-scoped cookie;
  15-minute JWT access tokens kept in memory. Session row checked per request for immediate revocation.
- **Concurrent refresh grace** (30 s, Redis) so multiple tabs never trigger theft detection; reuse after
  the grace window ends the session.
- **Session limits:** customers 10, admins 3 (8 h). Oldest is ended instead of refusing the sign-in.
- **Rate limiting:** `express-rate-limit` + `rate-limit-redis` (standard headers, shared counts across
  instances). A small custom Redis counter for login failures (counts failures only, clears on success).
- **No account-wide lockout:** cooldowns are per email + IP, progressive and temporary; cross-IP attacks
  raise a signal (audit + email) instead of blocking the owner.
- **Email verification** gates sensitive features (opening a seller store), not ordering. Stock abuse is
  handled by 30-minute reservations that release automatically.
- **Deployment-neutral:** origins, cookie flags and trusted proxies come from environment variables.
- **Admin MFA (TOTP)** required before production launch.

## Dependencies added and why
| Package | Why |
|---|---|
| `jsonwebtoken` | Sign/verify access tokens (HS256, issuer/audience checked) |
| `argon2` | Password hashing (Argon2id, memory-hard) |
| `express-rate-limit`, `rate-limit-redis` | Standard, tested rate limiting with a shared Redis store |
| `nodemailer` | Send verification/reset emails (Mailpit locally) |
| `cookie-parser`, `helmet`, `cors` | Cookie reading, security headers, origin allowlist |
