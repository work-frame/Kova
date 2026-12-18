# KOVA

A multi-vendor marketplace for carry, apparel, desk and travel goods, built for Nigeria with worldwide delivery.
Approved stores list products, admins review them, and signed-in customers buy them. Prices are in naira and include 7.5% VAT.

| Part | Stack | Folder |
|---|---|---|
| Storefront | React 19, Vite 6, Tailwind CSS 4, React Router 7 | `src/` |
| API | Node 22, Express 5, TypeScript, PostgreSQL 16 (Drizzle ORM), Redis, Zod | `backend/` |
| Local services | Postgres, Redis, Mailpit (catches email) via Docker Compose | `docker-compose.yml` |

## Status

| Area | State |
|---|---|
| Storefront pages (home, shop, product, bag, checkout, account, auth) | Done, running on mock data |
| Sign-up, sign-in, sessions, password reset, email verification | API done |
| Profile, address book, signed-in devices | API done |
| Catalogue: categories, products, filters, reviews, home | API done |
| Bag and wishlist (multi-store) | API done |
| Checkout and orders (30-minute stock holds, order history, cancel, reorder) | API done ([design](docs/checkout-and-orders.md)) |
| Order emails (outbox worker) | Done for development (Mailpit); production email provider not chosen yet |
| Seller portal, admin portal | Planned |
| Connect storefront to the API | Planned |
| Payments (Paystack or Flutterwave) | Last |

The full log of decisions and progress is in [PROJECT.md](PROJECT.md).

## Run it locally

You need Node 22+, npm and Docker.

```bash
git clone https://github.com/work-frame/Kova.git
cd Kova
docker compose up -d
```

That starts Postgres on 5432, a separate test Postgres on 5433 (empty after every restart), Redis on 6379 and Mailpit on 8025.

**API** (terminal 1):

```bash
cd backend
cp .env.example .env
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

The API runs at http://localhost:4000/api/v1 and its interactive docs are at http://localhost:4000/api/docs.
Before you deploy, replace both `JWT_*_SECRET` values in `.env` with `openssl rand -hex 32`.

**Storefront** (terminal 2, repo root):

```bash
npm install
npm run dev
```

Open http://localhost:5173. The storefront still uses mock data. It switches to the API in the integration phase
(the `VITE_USE_MOCKS` flag in `src/services/apiClient.ts`).

**Email:** verification and reset emails land in Mailpit at http://localhost:8025. Nothing leaves your machine.

### Development accounts (created by the seed)

| Role | Email | Password |
|---|---|---|
| Admin | `admin@kova.ng` | value of `SEED_ADMIN_PASSWORD` in `backend/.env` |
| Store owner (KOVA Studio) | `studio@kova.ng` | same as admin |
| Buyer | `adaeze.okafor@kova-demo.ng` | `demo-buyer-password` |

These exist only in your local database. Never run the seed against production.

## Tests

```bash
cd backend
npm test
```

The tests run against `kova_test` on its own PostgreSQL server (the `postgres-test` service on port 5433) and Redis database 15, so your development data is never touched. The test setup refuses to start if the test database is on the same server as `DATABASE_URL`.
They cover sign-in abuse limits, session theft detection, CSRF, mass assignment, access to other customers' data, catalogue visibility, multi-store bag totals, VAT, delivery, coupon previews, price-change notices, checkout races (last unit, last coupon use, repeated requests), stock holds and expiry, the order email worker
(timeouts against real SMTP and HTTP servers, crashed and paused workers, the 8-attempt limit), and the database rules
that block duplicate orders, payments and webhooks.

## Project layout

```
Kova/
├── src/                     Storefront (React)
│   ├── pages/               Routes: home, shop, product, bag, checkout, account, auth
│   ├── components/          UI pieces
│   ├── context/             Auth, bag, wishlist, toasts
│   ├── services/            API calls (mock or real, see apiClient.ts)
│   └── types/               Shared shapes the API also returns
├── backend/
│   ├── src/
│   │   ├── config/          Environment checks, rate limits, store settings
│   │   ├── db/              Schema, migrations runner, seed
│   │   ├── middleware/      Auth, CSRF, rate limiting, errors
│   │   ├── modules/         auth, account, catalogue, bag (bag + wishlist), health
│   │   └── shared/          Logger, money, mailer, Redis, helpers
│   ├── drizzle/             SQL migrations (committed, applied in order)
│   └── tests/               Integration tests (Vitest + Supertest)
├── docs/                    Architecture, security, database design, decision records
├── docker-compose.yml
└── PROJECT.md               Progress log and next task
```

## API at a glance

All responses use `{ data, meta }`. Errors use `{ code, message, status, fieldErrors? }`. Money is in naira.

| Group | Endpoints |
|---|---|
| Auth | `POST /auth/register`, `/login`, `/refresh`, `/logout`, `/logout-all`, `/forgot-password`, `/reset-password`, `/verify-email`, `/resend-verification`; `GET /auth/me` |
| Account | `GET/PATCH /account/profile`, `POST /account/change-password`, `GET /account/sessions`, `DELETE /account/sessions/:id`, address book under `/account/addresses` |
| Catalogue | `GET /categories`, `/products`, `/products/filters`, `/products/:slug`, `/products/:slug/related`, `/products/:slug/reviews`, `/home` |
| Bag | `GET/DELETE /bag`, `POST /bag/items`, `PATCH/DELETE /bag/items/:id`, `PUT /bag/delivery`, `PUT/DELETE /bag/coupon`, `POST /bag/acknowledge-prices` |
| Wishlist | `GET/POST /wishlist`, `DELETE /wishlist/:productId` |
| Checkout and orders | `POST /checkout` (header `Idempotency-Key`), `GET /orders`, `GET /orders/:orderNumber`, `POST /orders/:orderNumber/cancel`, `POST /orders/:orderNumber/reorder` |
| Health | `GET /health`, `/health/ready`; `/health/ops` for the uptime monitor (header `X-Monitor-Token`) |

Full request and response details are in the Swagger docs at `/api/docs`.

## Order emails

Order emails are never sent inside a database transaction. Checkout, cancellation and expiry write an event to the
`outbox_events` table in the same transaction as the order change; a worker inside the API sends it afterwards and
retries failures with growing waits up to 8 attempts, then marks it `FAILED` (the exact schedule is in design
amendment 7.1, awaiting approval).

Delivery is **at least once**. If a worker is paused past its lease, another worker can send the same email, and
the customer may receive it twice. Each email carries the same `Message-ID` on every retry, but mail servers and
clients are not required to merge copies. Only an email provider that honours the idempotency key (the outbox event
id) can drop a repeat; SMTP and Mailpit cannot. A late worker can never overwrite another worker's result.

In development the emails arrive in Mailpit at http://localhost:8025. To inspect or retry events:

```bash
cd backend
npm run outbox:list -- --status FAILED        # id, type, order number, attempts, last error
npm run outbox:retry -- <eventId>             # retry one FAILED event (others are refused)
npm run outbox:retry -- --all-failed          # shows what would be retried
npm run outbox:retry -- --all-failed --yes    # retries them
```

Before launch an external uptime monitor must poll `/api/v1/health/ops`; it answers 503 when emails have failed or
stalled, or when expired orders are not being tidied.

## Security in short

- Passwords are hashed with Argon2id. Access tokens last 15 minutes and stay in memory, never in localStorage.
- Refresh tokens are rotated on every use, stored hashed, and sent in an HttpOnly, SameSite=Strict cookie. A stolen token that gets reused ends the session.
- Rate limits are stored in Redis and set in one file (`backend/src/config/rateLimits.ts`). Repeated failed sign-ins trigger cooldowns per email and IP, so an attacker can't lock the real owner out.
- The server calculates every price, discount, delivery fee and stock check. It ignores amounts sent by the browser.

Details: [security architecture](docs/security-architecture.md), [sessions](docs/session-management.md), [API protection](docs/api-protection.md).

## Documentation

| Document | Covers |
|---|---|
| [PROJECT.md](PROJECT.md) | Progress, decisions, known issues, next task |
| [docs/database-design.md](docs/database-design.md) | Tables, relationships, rules enforced by the database |
| [docs/security-architecture.md](docs/security-architecture.md) | Threats and the control for each |
| [docs/session-management.md](docs/session-management.md) | Token lifecycle, cookies, concurrent tabs |
| [docs/api-protection.md](docs/api-protection.md) | Middleware order, rate-limit table, proxies, idempotency |
| [docs/bag-and-wishlist.md](docs/bag-and-wishlist.md) | Multi-store bag rules, VAT and delivery maths, coupon funding |
| [docs/adr/](docs/adr/) | Decision records: Drizzle over Prisma, marketplace model, security design |
| [backend/README.md](backend/README.md) | API scripts and environment variables |
