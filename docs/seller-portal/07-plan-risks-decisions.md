# Seller portal design, part 07: Build plan, risks and owner decisions

Part of the seller portal API design, **revision 13, APPROVED by the owner 2026-12-18 (design only; each build step needs its own approval)**. Sections 12 to 13.
Section numbers are shared by all parts, so a reference such as "section 6.3a" means the same section in every
file. The index, status and change history are in [`docs/seller-portal.md`](../seller-portal.md).

---

## 12. Implementation sequence

Each step is a separate review patch, approved before the next, like Phase 2. Work tied to an open decision is
built only as that decision is made (revision 13): D8 in steps 1 and 2, D9 in step 5, D10 in step 6, D13 in step 3.
If the owner rejects D8, the alternative is built consistently in its place: no D8 preflight, triggers or guard
checks, an ADMIN account may hold a store membership, and S1 tests that instead (5.1 rule 7, "removed together").

| Step | Content | Gates |
|---|---|---|
| 1 | Migration `0006_seller_portal`: schema, `invitation_key_revocations`, **D8 parts only if D8 is approved as recommended:** the D8 preflight, the two D8 triggers (with the user row lock) and their tests; if D8 is rejected, none of them, and step 2 and S1 follow the alternative below; ledger triggers including the `TRUNCATE` backstop (role-based); separate test cluster: `postgres-test` Compose service and `TEST_DATABASE_URL` on port 5433 (4.1); test setup creates `kova_test_reset` after the identity check; backfill (owners, quota guards, SKU prefixes including stores with no SKUs, opening movements); `backend/db/roles.sql` for staging and production grants; database rule tests | S1 (DB part), S3 (ledger privileges), S7 |
| 2 | Store context guard (with the D8 check if D8 is approved), permission table, route-table test; application routes; admin seller review routes (including reopen and the approval checklist) with the production boundary (6.6a); `sellerLifecycleOperational()` (returns false until step 3, so applications stay closed; tests inject capabilities, 6.1a); seller lifecycle emails; `auditTx`; ledger privilege startup check | S1, S2, S6 (store part) |
| 3 | Products, colours, sizes, images, variants, prices, submit and review (seller and admin routes), `min_price_kobo` upkeep including the no-active-variant case. **After this step the review lifecycle is complete**, so applications can open in development and test. If D13 is approved, the operator command (both groups, 6.6c) is built here too | S1, S2, S4 |
| 4 | Inventory adjustments, ledger, inventory views | S3 |
| 5 | Store orders, fulfilment, buyer order status rule, `order.shipped` email; **only if D9 is approved:** the self-purchase check in `checkout.service.ts` also flags purchases by any member of the store, with its tests, and the approved checkout tests rerun unchanged | S5 (and the D9 tests, if approved) |
| 6 | Members and invitations, including token derivation and keys (6.2c), resend with a new invitation id (6.2b), the key revocation command `invitations:revoke-key` and the key lock on create, resend, accept and email render through the one helper `invitation-key-lock.ts` (6.2c), member locking (5.3); D10 re-authentication if approved (6.8) | S1, S2 (members, token secrecy, D10) |
| 7 | OpenAPI, README, PROJECT.md, full regression and repeated runs | S7 |

Existing files that would change:

| File | Change |
|---|---|
| `backend/src/db/schema.ts`, `backend/drizzle/0006_seller_portal.sql` | Section 4 |
| `backend/src/app.ts` | Mount the seller router; mount the admin router only when `ADMIN_API_ENABLED` (6.6a) |
| `backend/src/config/env.ts`, `backend/.env.example` | `DEPLOY_ENV`, `ADMIN_API_ENABLED`, `ADMIN_MFA_DEV_BYPASS`, `SELLER_APPLICATIONS_ENABLED`, `IMAGE_HOST_ORIGINS`, `INVITE_TOKEN_KEYS`, `INVITE_TOKEN_CURRENT_KEY`, `SELLER_REG_NUMBER_REQUIRED` (from D5); startup checks through the shared policy functions (6.1a, 6.2c, 6.3a, 6.6a) and the ledger privilege check (4.1) |
| `backend/db/roles.sql` (new, deployment) | Application and owner roles; `SELECT, INSERT` only on `inventory_movements` for the application role (4.1) |
| `backend/src/config/rateLimits.ts`, `config/store.ts` | New limits, quotas, price cap |
| `backend/src/shared/audit.ts` | New event types, `seller_id`, `auditTx` |
| `backend/src/modules/outbox/messages.ts` | New templates, including the invitation template that derives the token at send time or sends the no-link notice (6.2c). Worker unchanged |
| `backend/src/shared/logger.ts` | Redaction of invitation links and tokens (6.2c) |
| `backend/src/modules/auth/` | **Only if D10 is approved:** `POST /auth/reauthenticate` and `requireRecentAuth` (6.8) |
| `backend/src/db/seed.ts` | Owner member, SKU prefix, opening movements |
| `backend/src/modules/orders/checkout.service.ts` | **Only if D9 is approved:** self-purchase check includes store members. One query and its tests |
| `backend/src/docs/openapi.ts`, README, PROJECT.md, `docs/database-design.md`, `docs/security-architecture.md`, `docs/api-protection.md` | Documentation |

Not changed: bag, wishlist, catalogue queries, checkout (unless D9), orders, expiry, the outbox worker, auth and
sessions (unless D10).

Scripts: `backend/src/scripts/invitations-revoke-key.ts` (always, 6.2c); `backend/src/scripts/seller-review.ts`
**only if D13 is approved** (6.6c). Test setup (`tests/globalSetup.ts`): creates the `kova_test_reset` role if
missing and grants it to the test connection's role, after refusing deployment roles, non-test environments and a
connection that fails the test database identity check (4.1).

**Safeguards to keep during implementation (from the revision 12 review, 2026-12-18).** These are not design
changes; each one is checked when its step is reviewed:

| Step | Safeguard |
|---|---|
| 1 | Test setup runs every identity check (steps 1 to 5 in 4.1) and the database inventory check before `CREATE ROLE` or `GRANT`; a failure at any step leaves no role and no membership (tested for each step) |
| 1 | The checks run on the actual test connection; the original `DATABASE_URL` is captured in the global setup before the per-test setup changes it |
| 1 | `pg_control_system()` is read by the ordinary test role; no extra privilege or superuser is granted for it |
| 1 | `postgres-test` never mounts or reuses the development data volume; its data stays on its own `tmpfs` |
| 1 | Test setup waits until `postgres-test` passes its health check and accepts connections; container start order alone is not relied on |
| 1 | Before the first run of the new setup, the owner's `.env` is checked to point `TEST_DATABASE_URL` at `localhost:5433` |
| 1 | One real Docker Compose run confirms the empty-on-restart storage and the health check |
| all | The `postgres-test` service is created only in build step 1, after that step is approved |

New module: `backend/src/modules/seller/` (application, store, members, products, inventory, orders, permissions,
context guard) and `backend/src/modules/admin/` (seller and product review only).

---

## 13. Risks and open decisions

### Risks

| Risk | Mitigation |
|---|---|
| A seller route forgets the store scope | URL design (no store id), shared lookup helpers, route-table test, S1 matrix over every route |
| Ledger keys are `RESTRICT` (4.1): users with ledger entries and orders with `SALE` entries cannot be deleted | Consistent with existing rules. Any future account deletion (for example a data-protection request) must anonymise the user row instead of deleting it; recorded for that work |
| No applications in staging or production before admin MFA (6.1a) | Intended. D13 is the only way to open them earlier, and only with an operator command that reviews both sellers and products |
| Invitation key leaked or lost | Key only in the secret store. A leak: run the key revocation command (takes the exclusive key lock, closes every open invitation made with the key in one transaction, and accept refuses that key from then on), then switch keys (6.2c). Link emails built just before the command can still be delivered for up to one send timeout; their links are already refused. A lost key only stops unsent invitation emails (they become no-link notices); owners resend |
| Application role given too many privileges by mistake | Startup refuses to run if the role can change or truncate the ledger, owns it, can `SET ROLE` to its owner, is a superuser, or if the test-reset role exists (4.1); role-based `TRUNCATE` backstop; tests use their own cluster, and test setup refuses a cluster shared with the application database or holding other databases (4.1); test setup refuses to grant the test-reset role to a deployment role (4.1) |
| Payments stage breaks the stock and ledger rules | Binding contract in 7.3b with its tests in gate G1 |
| No database-level tenant isolation (no row-level security) | Composite keys and triggers cover the links. Full row-level security is possible later (D11) |
| Fulfilment cannot happen in production until payments exist | Tested with store orders set to `TO_FULFIL` directly. Payments stage must follow the confirmation contract in 7.3b (`SALE` ledger rows) and decide whether to check the store's status at confirmation |
| Paid orders of a suspended store | D2. The admin portal stage needs a "reassign or refund" tool. Recorded as a known gap |
| Admin routes before admin MFA | Enforced in code (6.6a): not mounted unless enabled, MFA middleware no session can pass yet outside development and test, staging and production startup refuse an enabled admin API or the bypass |
| Image hosting undecided | D6. Until built, image URLs must match the exact-origin allowlist in 6.3a; with an empty list, image writes (and so product submission) are refused |
| An approved image host that redirects | Main control: only KOVA-controlled hosts with no redirect, proxy or fetch-by-URL endpoints may be listed (deployment checklist). Defence in depth: storefront CSP `img-src` limited to the same origins (storefront stage), which keeps redirect targets inside the list but does not prevent redirects |
| Locking adds waits on hot products | FOR SHARE on stores and products lets checkouts run together. Only price and stock edits on the same variant wait, briefly |

### Owner decisions (recorded 2026-12-18)

The owner approved revision 13 and accepted **every recommendation below, D1 to D13, with D4 Option A**. So:

| # | Decided | What it switches on |
|---|---|---|
| D1 | Drafts before approval, no submit | 3.4 rules as written |
| D2 | Suspended stores read and fulfil paid orders only | 3.2 rules as written |
| D3 | `CLOSED` status, self-close only with no open orders | Built in step 2 |
| D4 | Option A | Immediate content edits, old and new values audited, caps (name 120, description 5,000, 8 images) |
| D5 | CAC optional now, required before payouts | `SELLER_REG_NUMBER_REQUIRED=false`; required again in the payments stage |
| D6 | Cloudflare R2 with signed direct uploads | URL allowlist rule (6.3a) applies until the upload work is built |
| D7 | 30 days after delivery, then name and city | 5.5 read-time rule |
| D8 | Admin accounts cannot be store members | D8 preflight and triggers in step 1, guard check in step 2 |
| D9 | Purchases by any store member are self-purchases | Checkout change and tests in step 5 |
| D10 | Recent sign-in (10 minutes) on the six routes | Built in step 6 |
| D11 | No row-level security in this stage | Revisit before launch |
| D12 | Staff may adjust stock, with reasons and the ledger | Permission table as written |
| D13 | No real-store approval before the admin portal | No operator command is built; applications stay closed in staging and production until admin MFA |

### Step 3 decisions (owner, 2026-12-28)

| # | Decided | Where |
|---|---|---|
| Q1 | 8 images per product | 6.7 |
| Q2 | A draft needs a category and a name | 3.4 |
| Q4 | ARCHIVED products are read only, except restore | 3.4 |
| Q6 | The slug is set once | 7.4 |
| Q7a, Q7b-A | The exact fields a seller may set; SKUs editable in DRAFT and REJECTED only | 6.3, 3.4 |
| Q8 | Audit: field names by default, old and new values for the D4 fields, SKUs and prices | 9.1 |
| Q9 | Approve needs the store APPROVED and runs the submit checks again | 3.4 |
| Q10 | One shared retry, `withTxRetry` | 8 |
| Q13, Q16 | The ₦50 million cap covers compare-at; the large-change guard covers switched-off variants of a live product | 7.2 |
| Q14-A | The application deadlock fixed first, as its own patch | pushed as `0f6c2a4` |
| Q15 | Restore does not run the submit checks; it reports what fails | 3.4 |
| Q17 | A live product keeps an image, a subtitle and a description | 3.4 |
| Q18 | Invitation accept locks the user first and inserts the member before marking the invitation (built in step 6) | 6.2b, 8 |
| M1-B | On a live product, colours, sizes and new variants are allowed; a new variant starts switched off | 3.4 |
| M2-A | DRAFT and REJECTED products can be archived | 3.4 |

The owner's step 4 decisions (2026-12-29):

| # | Decision | Where |
|---|---|---|
| Q1-A | Low-stock number per store: `sellers.low_stock_threshold`, default 3, 0 to 1,000 | 6.1, 6.4 |
| Q2-A | Stock can be adjusted while a product waits for review (APPROVED stores) | 3.4 |
| Q3-C, amendment M3 | Every adjustment carries an `Idempotency-Key`, kept in the ledger for ever | 4.1, 6.4, 7.3 |
| Q4-B | Ledger lines are numbered per variant by the database; the number is the order | 4.1, 6.4 |

### Decisions for the owner (the options as they were presented)

| # | Question | Recommendation |
|---|---|---|
| D1 | Can PENDING or REJECTED stores prepare draft products before approval? | Yes, drafts only, no submit until approved |
| D2 | What can a SUSPENDED store do with paid store orders? | Read and fulfil existing paid orders. Nothing else. Admin can step in later |
| D3 | Add a CLOSED status so a store can close itself? | Yes, only when no store order is in `TO_FULFIL` or `SHIPPED`, and none is in `AWAITING_PAYMENT` with an unexpired hold (section 3.1) |
| D4 | Content edits to an ACTIVE product (name, description, images, category). Not price, compare-at price, stock or variant on/off: those keep their own rules (7.2 and 7.3) | Option A (recommended for this stage; revision 13): (1) the edit applies at once; (2) the same validation as create: field rules, category must exist, image URL rule 6.3a; (3) `product_updated` stores the old and new value of each changed field: name, description, category id, image URL list. Old values are read from the product row locked `FOR UPDATE` in the edit transaction, new values from the row as written (`RETURNING`); the row is written with `auditTx` in the same transaction and only if a field actually changed; (4) caps keep those rows bounded and apply at create too: name at most 120 characters, description at most 5,000, at most 8 images per product; (5) admin can take the product down at once. Option B: keep the live version and review a pending copy (more tables, better control). Option C: send the product back to review (buyers can't see it until it is approved again) |
| D5 | Business registration (CAC) number required for registered businesses now? | Optional now, required before payouts. Whatever is decided is applied by one setting, `SELLER_REG_NUMBER_REQUIRED` (default `false` per this recommendation), so checklist item 2 never depends on an admin's judgement (3.3). Must be decided before build step 2 |
| D6 | Image upload and hosting | A host with signed direct uploads; the reviewer recommends Cloudflare R2. Until decided and built, image URLs must pass the allowlist rule in 6.3a |
| D7 | How long can a store see a buyer's delivery details after delivery? | 30 days after `delivered_at`, checked at read time (strictly before `delivered_at + 30 days`), then name and city only; stored data unchanged (exact rule in 5.5) |
| D8 | Can an admin account also be a store member? | No. Separate accounts. Enforced in the application route, invitation accept, the store guard, the database and the migration preflight (5.1 rule 7); removed together if the owner decides otherwise |
| D9 | Should purchases by any store member count as self-purchases (changes approved checkout code slightly)? | Yes, with its own tests, in step 5 |
| D10 | Ask for the password again before member management and store closure? | Yes, within the last 10 minutes, on exactly six routes: invitation create, resend, revoke; member role change; member removal; store close. Not invitation accept (6.8) |
| D11 | Row-level security in PostgreSQL as a second wall? | Not in this stage. Revisit before launch |
| D12 | Should store staff (STAFF) adjust stock? | Yes, with reasons and the ledger. Prices stay with owner and manager |
| D13 | Should real stores be approved in staging or production before the admin portal stage? | No by default: review waits for admin MFA, and applications stay closed there until then (6.1a). If yes: an operator command run on the server, covering **both** seller review and product review, audited with the operator's name, no network path (6.6c). A seller-only command is not an option: `sellerLifecycleOperational()` stays false without product review |
