# KOVA API

Node 22 · Express 5 · PostgreSQL 16 (Drizzle ORM) · Redis · Vitest

## First run

```bash
# from the repo root: start Postgres, Redis and Mailpit
docker compose up -d

cd backend
cp .env.example .env          # then set the two JWT secrets (openssl rand -hex 32)
npm install
npm run db:migrate            # create tables
npm run db:seed               # load the catalogue, admin and demo accounts
npm test                      # integration tests against kova_test (postgres-test, port 5433)
npm run dev                   # http://localhost:4000/api/v1  · docs: http://localhost:4000/api/docs
```

| Script | What it does |
|---|---|
| `db:generate` | After editing `src/db/schema.ts`, writes a new SQL migration to `drizzle/` |
| `db:migrate` | Applies pending migrations |
| `db:seed` | Loads development data (safe to repeat) |
| `db:reset` | Development only: wipe, migrate, seed |
| `db:studio` | Browse the database in the browser |

Email in development goes to Mailpit: http://localhost:8025

## Environment variables

Startup checks every value and refuses unsafe production settings.

| Variable | Purpose | Local value |
|---|---|---|
| `DATABASE_URL`, `TEST_DATABASE_URL` | Postgres for development and tests | from `.env.example` |
| `REDIS_URL` | Rate limits, sign-in cooldowns, refresh grace window | `redis://localhost:6379` |
| `CORS_ORIGIN` | Exact storefront origins, comma-separated | `http://localhost:5173` |
| `WEB_APP_URL` | Base URL for links in emails | `http://localhost:5173` |
| `TRUST_PROXY` | Which proxies may report the client IP. Never `true` | `loopback` |
| `COOKIE_SECURE`, `COOKIE_SAMESITE`, `COOKIE_DOMAIN` | Refresh cookie flags | defaults |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Token signing, 32+ random characters | `openssl rand -hex 32` |
| `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM` | Outgoing email (Mailpit locally) | `localhost`, `1025` |
| `RATE_LIMIT_<NAME>` | Override one limit as `max/windowSeconds`, e.g. `RATE_LIMIT_BROWSE=300/60` | unset |
| `VAT_RATE_BPS`, `VAT_ON_DELIVERY` | VAT rate (750 = 7.5%) and whether delivery is taxed. Provisional until tax review | `750`, `false` |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | Development admin account | any |

See [docs/security-architecture.md](../docs/security-architecture.md) for the production rules.

## Modules

| Module | Endpoints |
|---|---|
| `auth` | Register, sign in, refresh, sign out, password reset, email verification |
| `account` | Profile, password change, signed-in devices, address book |
| `catalogue` | Categories, product list with filters, product detail, related, reviews, home highlights |
| `bag` | Multi-store bag with live prices and stock, delivery, coupon preview, price-change notices; wishlist |
| `health` | Liveness and readiness |
