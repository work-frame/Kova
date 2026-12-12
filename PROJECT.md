# KOVA: PROJECT.md

**KOVA: Precision Objects for Daily Motion**
Full-stack e-commerce build: existing Antigravity React frontend + new Node/TypeScript backend.

Last updated: 2026-12-12
Current phase: **Phase 1 (bag + wishlist) accepted (`7beee8e`). Phase 2 (checkout + orders) design revision 7 APPROVED (2026-12-12). Implementation authorised 2026-12-12. Steps 1 (`0004_money_bigint`, gate G6) and 2 (`0005_checkout`) applied and passing on the owner's machine. Step 3 (checkout service and orders API, gates G2 and G5) built and awaiting owner review. Phase 2 is not complete: outbox sending (G3, G4) and payment confirmation (G1) remain.**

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
| Database | PostgreSQL 16 (29 tables, migrations 0000 to 0005 in backend/drizzle) | In use |
| ORM | Drizzle ORM 0.45 + drizzle-kit 0.31 (Prisma dropped, see ADR 0001) | In use |
| Validation | Zod 4 (env + requests) | In use |
| Auth | 15-min JWT + rotating hashed refresh token in HttpOnly SameSite=Strict cookie; sessions table | In use (ADR 0003) |
| Password hashing | Argon2id | In use |
| Cache / rate limit | Redis: express-rate-limit + rate-limit-redis, login guard, refresh grace | In use |
| Local dev | docker-compose.yml: Postgres 16, Redis 7, Mailpit | In use |
| API docs | OpenAPI 3.1 at /api/docs | In use |
| Tests | Vitest 3 + Supertest against kova_test database | In use (164 passing) |
| Payments | Provider abstraction; Paystack or Flutterwave | Needs approval |

## 3. Existing frontend architecture

- **Build:** Vite 6, `npm run dev` / `npm run build` (`tsc -b && vite build`) / `npm run typecheck`. No lint script.
- **Styling:** Tailwind v4 with arbitrary hex classes. Design tokens in `src/index.css`: canvas `#08080a`, surface `#111114` / `#17171b`, ink `#f3f1ea`, muted `#807f78`, accent `#ff3b1d`. Fonts: Anton (display), Onest (body), JetBrains Mono (labels).
- **Motion:** Lenis smooth scroll in `MainLayout`, a session-once preloader, and `LiquidImage` / `MotionPrimitives` for reveals.
- **Routing (`src/App.tsx`):** `/`, `/shop`, `/shop/:category`, `/product/:slug`, `/cart`, `/checkout`, `/login`, `/register`, `/forgot-password`, `/reset-password`, `/account` (profile, orders, `orders/:orderId`, wishlist, settings), `*` 404. All pages except home load on demand.
- **State:** React contexts. `AuthContext`, `CartContext`, `WishlistContext`, `ToastContext`. Until frontend integration they still run on mock data and localStorage; the backend APIs that replace them (auth, account, catalogue, bag, wishlist) are built.
- **Services (`src/services/`):** `apiClient.ts` has `API_BASE_URL` (`VITE_API_BASE_URL`, default `/api/v1`), `USE_MOCK_DATA` flag (`VITE_USE_MOCKS`), `apiRequest<T>()` fetch wrapper and `ServiceError`. Services: `authService`, `productService`, `checkoutService`, `accountService`. Bag and wishlist services get added in frontend integration, calling the existing `/bag` and `/wishlist` APIs.
- **Mocks (`src/mocks/`):** `products.ts` (13 products), `categories.ts`, `reviews.ts` (+ testimonials), `orders.ts` (mock user, addresses, orders).
- **Types (`src/types/`):** `product`, `cart`, `order`, `user`, `api` (`ApiResponse`, `ApiError`).
- **Admin UI:** none exists.
- **Market:** Nigeria. NGN prices, 7.5% VAT, Nigerian states, worldwide country list.

## 4. Backend architecture

`backend/` beside the frontend (decided 2026-12-10). Modular monolith:

```text
backend/src/
  config/      env.ts (validated at startup), store.ts (VAT, limits), rateLimits.ts
  db/          schema.ts, client.ts, migrate.ts, seed.ts, reset.ts, errors.ts
  middleware/  errorHandler, auth, csrf, rateLimit
  modules/     health, auth, account, catalogue, bag (bag + wishlist): done
               checkout + orders (Phase 2, design under review); seller, admin, payments: later
  shared/      logger, errors, money (kobo), http (Zod validate), redis, crypto, mailer, audit, rateLimit
  docs/        openapi.ts
```

Rules: totals, prices, stock and VAT are computed only on the server. Money in kobo. Checkout runs in one transaction with stock reservation (30 min) and an idempotency key.

## 5. Database design

Done: see `docs/database-design.md` (ER diagram + reason for every table). 27 tables. Constraints in Postgres: stock >= 0, price > 0, order total adds up, line total = price x qty, one default address, rating 1-5, unique SKU, NULLS NOT DISTINCT variant combos.

## 6. API modules

| Module | Key endpoints | Status |
|---|---|---|
| Auth | register, login, logout, logout-all, refresh, me, verify-email, forgot/reset password | Built |
| Account | profile, change password, sessions, addresses | Built |
| Catalogue | categories, products (search, filters, sort, paginate), filters, detail, related, reviews, home | Built |
| Bag | get, add, update qty, remove, clear, delivery, coupon preview, acknowledge prices (server-side totals per store) | Built |
| Wishlist | get, add, remove | Built |
| Checkout + orders | checkout, list, detail, cancel, reorder; 30-minute stock holds; hold-expiry job | Built (step 3, awaiting review); emails queued in outbox, not sent yet |
| Seller portal | store application, products, stock, own orders | Planned |
| Admin | stores, products, orders, customers, coupons, delivery rates, outbox, stats | Planned |
| Payments | initialize, verify, webhook, refunds | Last phase |

## 7. Frontend/backend integration status

| Feature | Storefront today | Backend API | Connected |
|---|---|---|---|
| Auth (login, register, reset) | `authService` mock, demo user | Built | No |
| Product listing, filters, search | `productService` filters mock data | Built | No |
| Product details, reviews, related | `productService` mock | Built | No |
| Bag | `CartContext` + localStorage | Built (server-side totals per store) | No |
| Wishlist | `WishlistContext` + localStorage | Built (per account) | No |
| Checkout / promo codes | `checkoutService` mock | Coupon preview built; checkout in Phase 2 | No |
| Payment | Method picker only | Last phase | No |
| Account profile, addresses | `accountService` mock | Built | No |
| Order history / detail | `accountService` mock | Phase 2 | No |
| Newsletter | `accountService.subscribeNewsletter` mock | Table exists, endpoint not built | No |

Connecting the storefront to the built APIs is phase 5.

## 8. Development phases

0. Finish the frontend, **done** (pending real product photos)
1. Repository audit, **done**
2. Architecture and database design, **done, approved**
3. Backend foundation, **done**
4. Core backend modules: **auth + sessions + accounts done**; **catalogue done**; **bag + wishlist (Phase 1) done and accepted**; **checkout + orders (Phase 2) design approved, implementation waiting for authorisation**; then seller portal API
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
- 2026-12-10: **Database:** Drizzle schema (21 tables at that point; 27 now: migration 0001 added `sessions`, `audit_events`, `idempotency_keys`, `coupon_redemptions`, `payments` and `webhook_events`; 0002 and 0003 added columns only), first SQL migration, seed with 13 products / 48 variants under KOVA Studio, admin + demo buyer, delivery rates, coupons. Seed is safe to repeat. ADR 0001 (Drizzle), ADR 0002 (marketplace).
- 2026-12-12: **Phase 1 accepted** by the owner: migration applied, 140 tests passing on the owner's machine, pushed as `7beee8e`. Local Docker had stopped after a reboot; `systemctl enable docker` set.
- 2026-12-12: **Phase 2 decisions settled:** BIGINT for every money value in kobo across the order and payment lifecycle (audit and safe-number rules required); 30-minute stock hold, with expiry enforced inside every stock check, not only by cleanup.
- 2026-12-12: **Phase 2 design proposal** written (`docs/checkout-and-orders.md`): one checkout transaction with fixed lock order (idempotency key, bag, coupon, variants by id); stock held in a new `stock_reservations` table where available = stock minus unexpired active holds; coupon uses counted from redemptions with the same expiry rule under a coupon row lock; idempotency via `idempotency_keys` claim-in-transaction plus bag emptying; per-store `seller_orders` with delivery, discount, VAT, total, commission rate snapshot (amount left for payments phase), self-purchase flag; deferred trigger keeping order totals equal to store-order sums; customer cancel for unpaid orders; in-process cleanup job with advisory lock and SKIP LOCKED; migrations `0004_money_bigint` and `0005_checkout` (not generated). Open questions Q1 to Q7 listed in the doc.
- 2026-12-12: **Reviewer feedback on the summary:** wants the full document before approval. Preliminary answers: Q1 yes (only after order creation), Q2 yes (return updated breakdown), Q3 ₦50M configurable, Q4 commission left empty, Q5 deferred but required before payment integration, Q6 in-process with distributed coordination, Q7 save address only with consent. Concern raised: email can't be inside a DB transaction. **Revision 2** of the proposal adds a transactional outbox (`outbox_events`, at-least-once delivery, back-off, FAILED after 8), a transaction-boundaries table, transaction-scoped advisory lock plus SKIP LOCKED for multi-instance cleanup, inline address with `saveAddress` consent, configurable unit-price cap with ₦1bn DB ceiling.
- 2026-12-12: **Revision 2.1** (before the reviewer's full read): failed outbox events alert via `/health/ready` counts, audit events, error logs and a daily owner email; `outbox:list` and `outbox:retry` scripts until the admin screens exist; duplicate-email crash window stated as unremovable in the database, reduced by `Message-ID` and provider idempotency keys (added to the deployment checklist). Pushed docs `cca61fd` was revision 2.
- 2026-12-12: **Step 1 applied by the owner** (149 tests passing on the owner's machine; gate G6 passed). Git history rewritten at the owner's request: Claude author and commit trailers removed from all commits (author now work-frame), force-pushed; files unchanged. Empty `claude.md` removed.
- 2026-12-12: **Phase 2 step 2, migration `0005_checkout`** (database part of the approved design): tables `stock_reservations` and `outbox_events` (+ enums, partial indexes, lease and attempt checks); `coupon_redemptions.expires_at` and FK to orders; `idempotency_keys.order_id` and permanent checkout keys (CHECK); `seller_orders` discount/shipping/VAT/total (BIGINT), commission rate snapshot, nullable commission amount, self-purchase flag and index, total and amount CHECKs; `orders` VAT-on-delivery, coupon funding snapshot, cancel reason; `order_items.color_hex`; `shipping_rates.allowed_states` (same-day = Lagos, set by migration and seed); ₦1 billion unit-price ceiling; hand-written `variant_available(variant, at)`, `check_order_money`, dispatcher with parent-order lock, and three deferred constraint triggers, exactly as in design section 7a. Tests: `tests/checkout-schema.test.ts` (15, including a two-connection write-skew test and opposite-direction moves); `tests/fixtures.ts` gains `makeOrder` (consistent order in one transaction); schema, money and bag tests updated to build valid orders instead of bare rows. Full suite 164/164, build OK; migration run on the seeded workspace database (data kept, API unchanged). Awaiting owner review; not applied on the owner's machine.
- 2026-12-12: **Phase 2 implementation authorised by the owner.** Step 1, migration `0004_money_bigint` (gate G6): all 19 audited money columns changed to BIGINT (19 `ALTER COLUMN ... SET DATA TYPE bigint`, nothing else); Drizzle `bigint(..., { mode: 'number' })`; every BIGINT from Postgres parsed through `koboFromDb` (registered as the pg int8 parser), which throws instead of rounding beyond 2^53 - 1. 9 new tests in `tests/money.test.ts` (column types, non-money columns stay integer, CHECKs on large values, ₦322.5M order round-trip, ₦30M product in catalogue and filters, 10 × ₦30M bag with VAT, guard limits, guard applied to every BIGINT read). Full suite 149/149, build OK. Migration run on the seeded workspace database: 48 variants, price sum unchanged, API unchanged. Awaiting owner review; not applied on the owner's machine.
- 2026-12-12: **Phase 2 design revision 7 APPROVED** by the owner after independent review. Approval covers the design only: Phase 2 is not implemented, not complete and not production-ready. Mandatory implementation gates recorded: G1 payment confirmation racing checkout on the same variants (before any payment feature); G2 service-level concurrency tests; G3 HTTP/SMTP cancellation in the real adapters; G4 outbox pause/resume and lease expiry against the real worker; G5 full checkout integration suite plus all existing tests; G6 BIGINT migration and money conversion verification. Phase 2 complete only when G2, G5, G6 pass (G1, G3, G4 before the features they guard).
- 2026-12-12: **Reviewer findings on revision 6 (Phase 2 not approved):** opposite-direction moves between orders were claimed deadlock-free but untested; this file still said revision 4 under pending tasks. **Revision 7** (documentation only, not committed): two-session test on a throwaway PostgreSQL 16 database with a test-only pause between lock acquisitions. Lowest-id-first: both moves committed, 4 of 4 runs, 0 errors; control (old order first): deadlock detected, one rolled back, data consistent. Money moves: deadlock without the lock-orders-first rule (safe rollback), clean sequential completion with it. No inconsistent state committed in any run. Payment-confirmation race, service-level tests, HTTP/SMTP abort, pause timing, full checkout and BIGINT conversion remain unverified.
- 2026-12-12: **Reviewer findings on revision 5 (Phase 2 not approved):** (1) checkout priced the bag before locking variants, and store/product status wasn't locked; (2) the totals trigger allowed write skew between concurrent transactions; (3) expiry compared with `now()`, the transaction start time. All three reproduced on a throwaway PostgreSQL 16 database before fixing. **Revision 6** (documentation only, not committed): checkout identifies rows, locks delivery rate (share), stores and products (share), variants (update), reads a `clock_timestamp()` cutoff, then builds the final bag; global lock order table for checkout, payment confirmation, cancel/expiry and admin edits; `variant_available(variant, at)` and coupon live uses take the cutoff; dispatcher locks affected orders `FOR NO KEY UPDATE` lowest id first; retry wrapper covers COMMIT; section 18 records the reproductions and fixes (expired hold counted 0 vs 1, coupon 1 vs 0, write skew 0 store orders vs rejected, price ₦200,000 vs ₦250,000 after locks, archive waited for checkout).
- 2026-12-12: **Reviewer findings on revision 4 (Phase 2 not approved):** lock-clause order, outbox lease guarantee overstated, overdue monitoring counted scheduled retries, trigger dispatcher and CREATE statements missing, two stale history figures here. **Revision 5** (documentation only, not committed): `LIMIT` before `FOR UPDATE SKIP LOCKED` (PostgreSQL 16 accepts both orders, checked; changed for readability); lease table of what is and isn't guaranteed (claims exclusive, sends at least once, overlapping sends possible after a pause); `AbortController` cancellation, lease-loss handling, no heartbeat (with reason), provider idempotency keys required unless the owner records an exception; `outboxMaxOverdueMinutes` counted from due time or lease expiry only; `trg_check_order_money` dispatcher and three `CREATE CONSTRAINT TRIGGER` statements; section 18 records a run of the document's SQL on a throwaway PostgreSQL 16 database, which also found and fixed a bug in `check_order_money` (row compared with a multi-column subquery). Catalogue milestone count (105 = whole suite) and table count history clarified.
- 2026-12-12: **Reviewer findings on revision 3 (Phase 2 not approved):** outbox batch could outlive its leases; crashes could bypass the attempt limit; lease constraint too loose; stalled cleanup not alerted; deferred trigger unspecified; PROJECT.md stale. **Revision 4:** batch of 5 sent in parallel, one batch at a time, lease safety rule checked at startup and before each send; expired leases at the attempt limit become `FAILED` (logged, audited, monitored); strict two-way lease constraint; `/health/ops` 503 when an unpaid order is 10 minutes past expiry and untidied; full `check_order_money` function and trigger events on orders, seller_orders, order_items; this file corrected (stale cart/wishlist, testing and decision sections).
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

**Backend verified (catalogue phase):** 105 tests pass in the whole suite at that milestone (85 earlier + 20 new catalogue tests), build OK, seed re-runnable, live API checked against the real 13-product catalogue.

**Backend verified (auth phase):** 85 tests pass: auth (18), sessions incl. concurrent refresh, theft detection, CSRF, revocation, limits (19), rate limits incl. no-lockout and attack signal (10), account incl. mass assignment and IDOR (14), schema incl. duplicate payment/webhook/idempotency rules (16), health (8).

**Backend verified (foundation):** `tsc` clean, build OK, 20 integration tests pass (health, error format, CORS, security headers, 10 database rules, money maths), server boots and reports DB + Redis ready.

**Verified (session 1, round 2):** hero at 360/390/1440 px, logo in navbar, footer, sign-in, preloader; no page errors.

**Verified:** `tsc --noEmit` clean, `npm run build` clean, all 15 routes rendered in headless Chrome at 1440 px and 390 px with zero page errors, demo login, add to bag, order detail.

- 2026-12-12: **Step 2 applied by the owner** (164 tests passing on the owner's machine), pushed `5e441cd`.
- 2026-12-12: **Phase 2 step 3, checkout service and orders API.** `POST /checkout` (Idempotency-Key header required) runs the approved single transaction: claim key, lock bag, coupon, delivery rates (share), stores and products (share), variants (update), each by id; cutoff from `clock_timestamp()` after the last lock; final bag rebuilt from locked rows; refuses with 409 `OUT_OF_STOCK`, `BAG_NEEDS_ATTENTION`, `TOTAL_CHANGED`, `DESTINATION_CHANGED` or `COUPON_*` (with the fresh bag), 422 `BAG_EMPTY`, `DELIVERY_METHOD_UNAVAILABLE`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`; writes order, store orders (commission rate snapshot, self-purchase flag), item snapshots, timeline, 30-minute stock holds, reserved coupon use, optional address save, empties the bag, queues `order.created` in the outbox, links the key. Retries deadlock, serialization and lock-timeout errors 3 times, then 503 `CHECKOUT_BUSY` with `Retry-After: 2`. `GET /orders`, `GET /orders/:orderNumber`, `POST .../cancel` (unpaid only, repeat-safe, releases holds and coupon use), `POST .../reorder` (current prices, `notAdded[]`). Expired holds stop counting at once (`variant_available`); orders past their hold show as cancelled on read; a 60-second sweep (one order per transaction, SKIP LOCKED) tidies them and queues `order.expired`. Bag, catalogue and coupon counts now use the same expiry-aware rules. Order view never exposes commission, self-purchase flags, keys or store ids; stores and items listed in a stable order. Tests: `tests/checkout.test.ts` (25): multi-store order, idempotency (same key, different body, missing key, 5 concurrent same-key requests = 1 order), last unit with 10 buyers = 1 order, 5 units with 8 buyers = 5 orders, last coupon use with 5 buyers = 1, opposite bag orders without deadlock, stale total, price change, suspended store, same-day outside Lagos, destination mismatch, another user's address and orders (404), held stock in catalogue and bag, expired hold frees stock immediately, cancel, concurrent sweeps, lazy expiry, reorder, self-purchase flag, address consent, snapshots, ₦322.5M order, 401s, Retry-After. Full suite 189/189 (checkout file stable over 8 repeated runs), build OK, end-to-end run against the seeded database. Awaiting owner review; not applied on the owner's machine.

## 10. Pending tasks

- Owner review of step 3 (checkout service and orders API).
- Remaining Phase 2 gates: G3 and G4 (outbox worker sending emails), G1 (payment confirmation race, before any payment feature).
- Real product photos (see known gaps).
- Owner decisions still open (section 12).

## 11. Known bugs / gaps

- Storefront not connected to the backend yet (phase 5): bag, wishlist, auth and catalogue in the browser still use mock data and localStorage, although the APIs exist.
- **Product photos needed:** Solstice Overcoat, Datum Workstation Folio, Long-Haul Flight Kit (no photo at all). Colourway photos missing for: Transit sling (Deep Moss), Archive rolltop (Storm Slate), Aero shell (Deep Moss, Warm Clay), Solstice (Signal Ochre), Atelier lamp (Matte Graphite), Datum (Charcoal), Field timepiece (Raw Titanium), Flight kit (Terracotta). Their photos are scene shots or multi-item shots, so recolouring is not reliable. Needs product photography per colour.
- No lint script (ESLint not set up).
- Dev-only audit findings (Vitest 3 / drizzle-kit transitive deps); production deps: 0 vulnerabilities. Retry Vitest 4 when its npm install bug is fixed.
- Admin MFA not built yet (required before production launch).
- VAT rate and whether delivery carries VAT are provisional settings: confirm with an accountant before launch.
- Order emails (`order.created`, `order.expired`, `order.cancelled`) are queued in the outbox but not sent until the outbox worker is built (gates G3, G4).
- No payment yet: orders stay awaiting payment until they are cancelled or their 30-minute hold expires.

## 12. Technical decisions

**Settled** (details in `docs/adr/` and the docs folder):

| Decision | Outcome |
|---|---|
| ORM | Drizzle (ADR 0001; Prisma's engine download is blocked here) |
| Marketplace model | Multi-vendor with seller and admin portals (ADR 0002); sellers kept |
| Accounts | Buying requires an account; no guest checkout or guest bag |
| Token storage and sessions | 15-min access token in memory, rotating hashed refresh token in an HttpOnly SameSite=Strict cookie, sessions table (ADR 0003) |
| Rate limiting | Redis-backed, one config file; no account-wide lockout (ADR 0003) |
| Bag | Grouped by store, delivery once per store, VAT per store, coupon preview only (`docs/bag-and-wishlist.md`) |
| Self-purchases | Allowed and flagged, excluded from rankings and rewards |
| Coupon funding | Recorded (PLATFORM, SELLER, SHARED); payout maths deferred to payments |
| Money size | BIGINT kobo everywhere in orders and payments (Phase 2 migration) |
| Stock hold | 30 minutes, expiry enforced in every stock check |
| Checkout and orders design | Revision 7 approved 2026-12-12, including answers Q1 to Q7 (`docs/checkout-and-orders.md` section 16) |

**Open** (need the owner):

1. **Payment provider:** Paystack vs Flutterwave.
2. **Late payment after a hold expired:** must be designed and approved before payment integration (Q5).
3. **Admin UI:** inside the existing frontend or a separate app.
4. **Delivery prices:** placeholder rates in `shipping_rates`; real courier prices needed.
5. **Email provider** for production: must support per-request idempotency keys and timeouts (or an explicit, recorded owner exception accepting duplicate emails).
6. **External uptime monitor** service and alert channel (required before launch).
7. **VAT:** rate and whether delivery carries VAT, to be confirmed with an accountant.
8. **Hosting target.**

## 13. Testing status

189 backend tests in 12 files in the workspace (2026-12-12; 164 confirmed on the owner's machine before step 3):
health, database rules, auth, sessions, rate limits, account, catalogue, bag and wishlist, pricing maths, money (9),
checkout schema (15), checkout and orders (25). Gates passed: G6 (BIGINT), G2 and G5 for checkout (step 3, pending owner run).
Integration tests run against a separate `kova_test` database and Redis database 15. Frontend: type check and build
pass; no automated frontend tests yet. Phase 2 test plan: `docs/checkout-and-orders.md` section 15.

## 14. Deployment status

Not started. Hosting target not chosen. Checklist so far: external uptime monitor on `/health/ops`, restricted production database role, admin MFA, email provider, VAT review (see `docs/checkout-and-orders.md` section 17).

---

## Next exact task

**Owner reviews and applies step 3 (checkout service and orders API).** Then step 4: the outbox worker (claim and lease, batch of 5, 30-second timeout, 120-second lease, 8 attempts, FAILED alerts) sending order emails, with gates G3 and G4. Payment confirmation (G1) comes with the payments phase, last.
