# KOVA: PROJECT.md

**KOVA: Precision Objects for Daily Motion**
Full-stack e-commerce build: existing Antigravity React frontend + new Node/TypeScript backend.

Last updated: 2026-12-10 (Session 1)
Current phase: **Phase 1 accepted (`7beee8e`). Phase 2 (checkout + orders) design proposed in `docs/checkout-and-orders.md`, awaiting review. No Phase 2 code or migrations.**

Model: **multi-vendor marketplace** (like Jumia/Konga). Buyers need an account to buy. Portals: storefront, seller portal, admin portal.

Repo: https://github.com/work-frame/Kova (public). Local path: `~/Documents/Kova` on the Arch Linux machine.

---

## 1. Project overview

KOVA is an e-commerce store selling precision everyday-carry and travel products in four categories:

- Modular Carry
- Technical Apparel
- Desk Instruments
- Travel Systems

The frontend already exists (built with Antigravity, React + TypeScript, currently powered by mock data). The goal is a secure, tested backend that replaces every mock with real API calls without changing the KOVA design.

## 2. Technology stack

| Layer | Choice | Status |
|---|---|---|
| Frontend | React 19 + TypeScript 5.7 + Vite 6 + Tailwind v4 + React Router 7 + Lenis (Antigravity) | Exists, audited |
| Runtime | Node.js 22 + TypeScript 5.9 | In use |
| HTTP | Express 5 + helmet, cors, pino logging | In use |
| Database | PostgreSQL 16 (21 tables, SQL migrations in backend/drizzle) | In use |
| ORM | Drizzle ORM 0.45 + drizzle-kit 0.31 (Prisma dropped, see ADR 0001) | In use |
| Validation | Zod 4 (env + requests) | In use |
| Auth | 15-min JWT + rotating hashed refresh token in HttpOnly SameSite=Strict cookie; sessions table | In use (ADR 0003) |
| Password hashing | Argon2id | Proposed |
| Cache / rate limit | Redis: express-rate-limit + rate-limit-redis, login guard, refresh grace | In use |
| Local dev | docker-compose.yml: Postgres 16, Redis 7, Mailpit | In use |
| API docs | OpenAPI 3.1 at /api/docs | In use |
| Tests | Vitest 3 + Supertest against kova_test database | In use (20 passing) |
| Payments | Provider abstraction; Paystack or Flutterwave | Needs approval |

## 3. Existing frontend architecture

- **Build:** Vite 6, `npm run dev` / `npm run build` (`tsc -b && vite build`) / `npm run typecheck`. No lint script.
- **Styling:** Tailwind v4 with arbitrary hex classes. Design tokens in `src/index.css`: canvas `#08080a`, surface `#111114` / `#17171b`, ink `#f3f1ea`, muted `#807f78`, accent `#ff3b1d`. Fonts: Anton (display), Onest (body), JetBrains Mono (labels).
- **Motion:** Lenis smooth scroll in `MainLayout`, a session-once preloader, and `LiquidImage` / `MotionPrimitives` for reveals.
- **Routing (`src/App.tsx`):** `/`, `/shop`, `/shop/:category`, `/product/:slug`, `/cart`, `/checkout`, `/login`, `/register`, `/forgot-password`, `/reset-password`, `/account` (profile, orders, `orders/:orderId`, wishlist, settings), `*` 404. All pages except home load on demand.
- **State:** React contexts. `AuthContext` (user + recent orders in localStorage), `CartContext` (localStorage `kova_cart_v1`, computes subtotal/shipping/tax/promo client-side), `WishlistContext` (localStorage `kova_wishlist_v1`), `ToastContext`.
- **Services (`src/services/`):** `apiClient.ts` has `API_BASE_URL` (`VITE_API_BASE_URL`, default `/api/v1`), `USE_MOCK_DATA` flag (`VITE_USE_MOCKS`), `apiRequest<T>()` fetch wrapper and `ServiceError`. Services: `authService`, `productService`, `checkoutService`, `accountService`. **No cart or wishlist service.**
- **Mocks (`src/mocks/`):** `products.ts` (13 products), `categories.ts`, `reviews.ts` (+ testimonials), `orders.ts` (mock user, addresses, orders).
- **Types (`src/types/`):** `product`, `cart`, `order`, `user`, `api` (`ApiResponse`, `ApiError`).
- **Admin UI:** none exists.
- **Market:** Nigeria. NGN prices, 7.5% VAT, Nigerian states, worldwide country list.

## 4. Backend architecture

`backend/` beside the frontend (decided 2026-12-10). Modular monolith:

```text
backend/src/
  config/      env.ts (validated at startup), store.ts (VAT, reservation time)
  db/          schema.ts, client.ts, migrate.ts, seed.ts, reset.ts, errors.ts
  middleware/  errorHandler (one ApiError shape: code, message, status, fieldErrors)
  modules/     health (done); auth, account, catalog, cart, wishlist, checkout, orders, seller, admin (next)
  shared/      logger, errors, money (kobo), http (Zod validate), redis
  docs/        openapi.ts
```

Rules: totals, prices, stock and VAT are computed only on the server. Money in kobo. Checkout runs in one transaction with stock reservation (30 min) and an idempotency key.

## 5. Database design

Done: see `docs/database-design.md` (ER diagram + reason for every table). 21 tables. Constraints in Postgres: stock >= 0, price > 0, order total adds up, line total = price x qty, one default address, rating 1-5, unique SKU, NULLS NOT DISTINCT variant combos.

## 6. API modules (planned)

| Module | Key endpoints |
|---|---|
| Auth | register, login, logout, refresh, me, verify-email, forgot/reset/change password |
| Products | list (search, category, price, stock, rating, sort, paginate), detail, featured, best sellers, related |
| Categories | list, detail |
| Cart | get, add, update qty, remove, clear, server-side totals |
| Wishlist | get, add, remove, check |
| Orders | checkout, list, detail, cancel |
| Payments | initialize, verify, webhook |
| Account | profile, password, addresses |
| Admin | products, categories, inventory, orders, customers, stats |

## 7. Frontend/backend integration status

| Feature | Today | Integrated |
|---|---|---|
| Auth (login, register, reset) | `authService` mock, fake token `mock-frontend-session-placeholder`, demo user | No |
| Product listing, filters, search | `productService` filters `MOCK_PRODUCTS` in the browser | No |
| Product details, reviews, related | `productService` mock | No |
| Cart | `CartContext` + localStorage only, totals computed client-side | No |
| Wishlist | `WishlistContext` + localStorage only | No |
| Checkout / promo codes | `checkoutService` mock | No |
| Payment | Method picker only (Card / Bank Transfer / USSD); provider pending | No |
| Account profile, addresses | `accountService` mock | No |
| Order history / detail | `accountService` mock (`MOCK_ORDERS`) | No |
| Newsletter | `accountService.subscribeNewsletter` mock | No |

## 8. Development phases

0. Finish the frontend, **done** (pending real product photos)
1. Repository audit, **done**
2. Architecture and database design, **done, approved**
3. Backend foundation, **done**
4. Core backend modules: **auth + sessions + accounts done**; **catalogue done**; **bag + wishlist done and accepted**; next: checkout + orders (Phase 2 design under review), checkout + orders, seller portal API
5. Frontend integration
6. Admin
7. Payments (decided 2026-12-10: payment provider integration is the last step)
8. Quality assurance
9. Deployment preparation (no deploy without approval)

## 9. Completed tasks

- 2026-12-10: Read the KOVA backend brief. Created this PROJECT.md.
- 2026-12-10: Put the project under Git and pushed to `work-frame/Kova` (`.obsidian/`, `dist/`, `.env*` ignored).
- 2026-12-10: Fixed the build error (unused `React` import in `LiquidImage.tsx`).
- 2026-12-10: **Found where the frontend stopped:** the dark editorial redesign covered the home page, layout and shared components, but 17 pages still used the old light palette (dark text on the dark background).
- 2026-12-10: Restyled all 17 pages to the dark tokens: shop, product, cart, checkout, 5 auth files, 6 account files, 404. Headings now use Anton uppercase like the home page; small product names use Onest semibold like `ProductCard`. Status colors made readable on dark (success `#6fcf97`, error `#ff6b5b`, warning `#f5a524`).
- 2026-12-10: Fixed the fixed navbar covering breadcrumbs on every page except home (`pt-20` on `<main>`).
- 2026-12-10: **Brand logo added** from the supplied K-mark designs. Rebuilt as exact vectors: K mark on a 45° grid (stroke 7/100), wordmark from Outfit Medium outlines. Component `src/components/brand/Logo.tsx` (`KovaMark`, `KovaWordmark`, `KovaLockup`, all `currentColor`). Used in navbar (mark only on phones), footer, sign-in panel and preloader (red mark). Favicon `public/favicon.svg`, `apple-touch-icon.png`, `theme-color`. Source SVGs in `public/brand/`.
- 2026-12-10: **Mobile hero fixed.** Below 640 px the product photo was absolutely positioned at 82% width and covered the copy, buttons and the red KOVA STUDIO type. On phones it now sits in the page flow under the buttons, fades into the canvas, and the red name overlaps its lower edge. Scroll cue hidden on phones. Desktop composition unchanged.
- 2026-12-10: **Market set to Nigeria.** Prices in naira (USD x 1,400, rounded to N5,000; CBN NFEM was ~N1,389/$ on 7 Dec 2026). VAT 7.5% (Nigeria Tax Act 2025). Settings in `src/config/store.ts` (currency, locale `en-NG`, VAT, free-delivery threshold N350,000, 36 states + FCT). Footer, home copy, demo member (Adaeze Okafor, Lekki), sample orders, reviewer names and cities all localized. Material origins (Japanese membranes, Swiss movement, Italian leather) kept: they describe sourcing, not the store's location.
- 2026-12-10: **Worldwide delivery.** Country picker with ~170 countries (Nigeria first). Nigeria: Standard N5,000 (free over N350k), Express N12,000, Same-Day Lagos N15,000. Abroad: International Express N95,000, VAT 0% (exports zero-rated), duties paid by recipient, card only. Courier names are placeholders.
- 2026-12-10: **Payment methods** changed to Card / Bank Transfer / USSD (Nigeria) and Card (abroad). Raw card inputs removed: the provider's hosted window will collect card details, so KOVA never handles card numbers.
- 2026-12-10: **Accounts fixed.** New accounts no longer inherit the demo member's orders, address and phone. Sample data belongs to the demo member only; orders placed at checkout are stored per member. Profile has an editable Delivery Address card (empty state + form); checkout pre-fills from it and can save/update it.
- 2026-12-10: **Colour swatches.** Swatch taps now change the photo on cards and the product page, and the card shows the colour name. Colourway photos made by recolouring only the product in existing photos: Monolith (Deep Slate, Limestone), Kinto (Obsidian), Merino (Obsidian, Raw Oat), Radius (Obsidian). Others still need real photos per colour (see Known gaps).
- 2026-12-10: **Product photos cleaned up.** Galleries now show only photos of that product (they had been sharing other products' and editorial shots). Atelier's Matte Graphite no longer points at the Radius lamp photo. Solstice Overcoat, Datum Folio and Long-Haul Flight Kit had no real photo (street scene, laptop, plane wing); they now show a branded 'Photo coming soon' card until product photos are supplied.
- 2026-12-10: **Naming:** "Bag" used everywhere; route renamed `/bag` (`/cart` redirects).
- 2026-12-10: **Backend plan approved:** marketplace model, accounts required to buy, seller + admin portals, `backend/` folder.
- 2026-12-10: **Backend foundation built and tested:** Express 5 app, env validation, pino logging with secret redaction, request ids, helmet, CORS (frontend origin + credentials), central error format, health + readiness checks, OpenAPI docs, graceful shutdown, Dockerfile, docker-compose (Postgres, Redis, Mailpit).
- 2026-12-10: **Database:** Drizzle schema (21 tables), first SQL migration, seed with 13 products / 48 variants under KOVA Studio, admin + demo buyer, delivery rates, coupons. Seed is safe to repeat. ADR 0001 (Drizzle), ADR 0002 (marketplace).
- 2026-12-12: **Phase 1 accepted** by the owner: migration applied, 140 tests passing on the owner's machine, pushed as `7beee8e`. Local Docker had stopped after a reboot; `systemctl enable docker` set.
- 2026-12-12: **Phase 2 decisions settled:** BIGINT for every money value in kobo across the order and payment lifecycle (audit and safe-number rules required); 30-minute stock hold, with expiry enforced inside every stock check, not only by cleanup.
- 2026-12-12: **Phase 2 design proposal** written (`docs/checkout-and-orders.md`): one checkout transaction with fixed lock order (idempotency key, bag, coupon, variants by id); stock held in a new `stock_reservations` table where available = stock minus unexpired active holds; coupon uses counted from redemptions with the same expiry rule under a coupon row lock; idempotency via `idempotency_keys` claim-in-transaction plus bag emptying; per-store `seller_orders` with delivery, discount, VAT, total, commission rate snapshot (amount left for payments phase), self-purchase flag; deferred trigger keeping order totals equal to store-order sums; customer cancel for unpaid orders; in-process cleanup job with advisory lock and SKIP LOCKED; migrations `0004_money_bigint` and `0005_checkout` (not generated). Open questions Q1 to Q7 listed in the doc.
- 2026-12-12: **Reviewer feedback on the summary:** wants the full document before approval. Preliminary answers: Q1 yes (only after order creation), Q2 yes (return updated breakdown), Q3 ₦50M configurable, Q4 commission left empty, Q5 deferred but required before payment integration, Q6 in-process with distributed coordination, Q7 save address only with consent. Concern raised: email can't be inside a DB transaction. **Revision 2** of the proposal adds a transactional outbox (`outbox_events`, at-least-once delivery, back-off, FAILED after 8), a transaction-boundaries table, transaction-scoped advisory lock plus SKIP LOCKED for multi-instance cleanup, inline address with `saveAddress` consent, configurable unit-price cap with ₦1bn DB ceiling.
- 2026-12-12: **Revision 2.1** (before the reviewer's full read): failed outbox events alert via `/health/ready` counts, audit events, error logs and a daily owner email; `outbox:list` and `outbox:retry` scripts until the admin screens exist; duplicate-email crash window stated as unremovable in the database, reduced by `Message-ID` and provider idempotency keys (added to the deployment checklist). Pushed docs `cca61fd` was revision 2.
- 2026-12-12: **Reviewer findings on 2.1 (Phase 2 not approved):** idempotency 24 h expiry conflicted with the permanent unique key on orders; outbox held a transaction open while sending; alerts relied on email; stock reservations inserted before the order they reference. **Revision 3** fixes all four: checkout keys permanent (`expires_at` NULL enforced by CHECK, `order_id` link, retries return the order as it is now); outbox claim-and-lease (claim and commit, send with no transaction, record with lease-owner fencing, 2 min lease, recovery of expired leases, attempts counted at claim); mandatory external uptime monitor on token-protected `/health/ops` (503 on failed or stuck events), `/health/ready` unchanged; checkout split into a check phase (locks, no writes) and a write phase (order, store orders, items, then holds and redemption). Advisory lock dropped in favour of per-order `SKIP LOCKED` claims.
- 2026-12-11: **Phase 1 approved** with multi-seller requirements; design in `docs/bag-and-wishlist.md`. Reviewer refinements adopted: `price_seen_kobo` written only on line creation and acknowledgement (acknowledge compares the shown price with the live price); quantity limit 10 in code and database; store-owner self-purchases **allowed and flagged** (owner decision; flagging and exclusion from rankings/rewards in Phase 2); coupon funding recorded (`funded_by` PLATFORM/SELLER/SHARED, `seller_id` scope, `platform_share_bps`), payout maths deferred; VAT rate and VAT-on-delivery made settings (`VAT_RATE_BPS`, `VAT_ON_DELIVERY`), provisional until tax review; delivery prices and free-delivery amount stay in `shipping_rates`.
- 2026-12-11: Migration `0003_bag` approved, `price_seen_kobo` type checked against `product_variants.price_kobo` (both integer), applied.
- 2026-12-11: **Bag + wishlist built:** grouped by store, delivery once per store with per-store free-delivery threshold, discount split in proportion (store coupons only discount that store), VAT 7.5% on goods after discount per store (0% abroad), line statuses (ok, price_changed, insufficient_stock, sold_out, unavailable), checkout blocked until issues are fixed, coupon preview never redeems, cart row locking for concurrent writes, wishlist per product with unavailable products kept. 35 new tests (31 bag/wishlist, 4 pricing). Live check against seeded catalogue: Monolith ₦345,000 with KOVA10 = ₦338,787.50.
- 2026-12-11: Auth phase pushed to GitHub (`1c7c94c`); user ran migrate + 85 tests + live register, verification email received in Mailpit.
- 2026-12-11: **Catalogue API built:** `GET /categories`, `/products` (category, search, naira price range, colours, in-stock, rating, 5 sorts, pagination max 48), `/products/filters`, `/products/:slug`, `/products/:slug/related`, `/products/:slug/reviews`, `/home`. One visibility rule (ACTIVE product + APPROVED seller + active variant). Public stock capped at 10. Responses match the frontend `Product`/`Category`/`Review` types plus a `seller` field. Migration `0002_catalogue` (product `sku`, category `eyebrow`, `is_trending`, `is_best_seller`); seed backfills existing rows. Product `price` is the cheapest active variant ("from" price). 20 new tests.
- 2026-12-10: **Security requirements approved** (with reviewer changes): no account-wide lockout, concurrent-refresh grace, email verification only for sensitive features, environment-driven domains/cookies/proxies, admin MFA before launch. Sellers kept (owner decision).
- 2026-12-10: **Auth + sessions + accounts built:** register, login (login guard + IP cap), refresh rotation with 30 s concurrent grace and theft detection, logout, logout-all, me, forgot/reset password, email verification, change password, sessions list + end one, session limits (customer 10, admin 3 x 8 h), profile, address book. Migration `0001_security_sessions` adds sessions, audit_events, idempotency_keys, coupon_redemptions, payments, webhook_events.
- 2026-12-10: **Docs:** security-architecture.md, session-management.md, api-protection.md, ADR 0003; database-design.md updated.
- 2026-12-10: Pages now load on demand (`React.lazy`, Suspense in `MainLayout`). Main bundle 504 kB to 409 kB; Vite size warning gone.

**Backend verified (Phase 1 bag + wishlist):** 140 tests pass, build OK. Covers multiple stores in one bag, add/update/remove, stock and sold-out, price changes and acknowledgement, coupon preview and every invalid-coupon reason, VAT and delivery maths, unauthorised access, duplicate wishlist entries, store isolation, concurrent adds.

**Backend verified (catalogue phase):** 105 tests pass, build OK, seed re-runnable, live API checked against the real 13-product catalogue.

**Backend verified (auth phase):** 85 tests pass: auth (18), sessions incl. concurrent refresh, theft detection, CSRF, revocation, limits (19), rate limits incl. no-lockout and attack signal (10), account incl. mass assignment and IDOR (14), schema incl. duplicate payment/webhook/idempotency rules (16), health (8).

**Backend verified (foundation):** `tsc` clean, build OK, 20 integration tests pass (health, error format, CORS, security headers, 10 database rules, money maths), server boots and reports DB + Redis ready.

**Verified (session 1, round 2):** hero at 360/390/1440 px, logo in navbar, footer, sign-in, preloader; no page errors.

**Verified:** `tsc --noEmit` clean, `npm run build` clean, all 15 routes rendered in headless Chrome at 1440 px and 390 px with zero page errors, demo login, add to bag, order detail.

## 10. Pending tasks

- You review the restyled pages in your own browser (`npm run dev`), especially checkout and the account area.
- Decide whether the frontend needs anything else before backend work (see open items below).
- Connect GitHub to Claude so changes can be pushed directly instead of by patch file.

## 11. Known bugs / gaps

- No cart or wishlist service: both live only in localStorage until the backend exists.
- **Product photos needed:** Solstice Overcoat, Datum Workstation Folio, Long-Haul Flight Kit (no photo at all). Colourway photos missing for: Transit sling (Deep Moss), Archive rolltop (Storm Slate), Aero shell (Deep Moss, Warm Clay), Solstice (Signal Ochre), Atelier lamp (Matte Graphite), Datum (Charcoal), Field timepiece (Raw Titanium), Flight kit (Terracotta). Their photos are scene shots or multi-item shots, so recolouring is not reliable. Needs product photography per colour.
- Wishlist is stored per browser, not per member, until the backend exists.
- Cart totals, shipping and tax are computed in the browser. The backend must recompute them (brief rule).
- No lint script (ESLint not set up).
- Dev-only audit findings (Vitest 3 / drizzle-kit transitive deps); production deps: 0 vulnerabilities. Retry Vitest 4 when its npm install bug is fixed.
- Admin MFA not built yet (required before production launch).
- VAT rate and whether delivery carries VAT are provisional settings: confirm with an accountant before launch.
- Money columns are still integer kobo (max about ₦21.4M per value); moving all of them to BIGINT is decided and planned in migration `0004_money_bigint` (Phase 2).

## 12. Technical decisions

Open decisions needing your approval:

1. **Payment provider:** Paystack vs Flutterwave. Market decided: Nigeria, priced in NGN, with worldwide shipping (international customers pay by card in NGN).
2. **Guest carts:** proposal is a guest cart keyed by an httpOnly cookie ID, merged into the user cart on login.
3. **Token storage:** access token in memory, refresh token in an httpOnly Secure SameSite cookie, rotated on every refresh with reuse detection.
4. **Prisma vs alternatives:** default Prisma unless the audit shows a reason not to.
5. **Admin UI:** build inside the existing frontend or as a separate app, decided after checking what exists.
6. **Shipping rules:** zone-based placeholder rates in place (see completed tasks); confirm real courier contracts and prices.
7. **Email provider** for verification and password reset (Resend, Mailgun, SMTP).

ADRs will live in `docs/adr/`.

## 13. Testing status

No tests yet. Backend not started.

## 14. Deployment status

Not started. Hosting target not chosen.

---

## Next exact task

**Wait for the reviewer's review of `docs/checkout-and-orders.md` revision 3 and final owner approval.** Do not write Phase 2 code or generate migrations until approved.
