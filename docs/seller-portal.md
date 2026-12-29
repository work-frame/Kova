# Seller portal API: design

**Status: APPROVED, revision 13 (owner, 2026-12-18).** The owner approved this design and accepted every recommendation for D1 to D13, with D4 Option A (decisions recorded in section 13). The reviewer found it ready for approval (9.5/10). Design approval does **not** authorise implementation: each of the 7 build steps needs its own explicit approval. Where this design writes out how a recommendation is enforced (for example D7, D8, D10, D13), that text is now the approved design.

**Build progress** (details in `PROJECT.md`):

| Step | Status |
|---|---|
| 1. Migration `0006_seller_portal`, separate test cluster | Approved 2026-12-18, pushed (`7ceea35`) |
| 2. Store guard, applications, admin seller review, startup checks | Approved 2026-12-28, pushed (`09fda4c`) |
| Step 2 fix: application edits no longer deadlock | Approved 2026-12-28, pushed (`0f6c2a4`) |
| 3. Products, variants, prices, product review | Approved 2026-12-28, pushed (`fa00f97`, `5840acc`) |
| 4. Stock adjustments, ledger, inventory list (migration `0008_inventory`) | Authorised 2026-12-29, built, awaiting review |
| 5 to 7 | Not yet authorised |

The owner's step 3 decisions of 2026-12-28 (Q1 to Q18, amendments M1-B and M2-A) are recorded in section 13 and written into the text they change. So are the step 4 decisions of 2026-12-29 (Q1-A, Q2-A, Q3-C with amendment M3, Q4-B).

### Changes in revision 13 (D4 clarification only)

Documentation only. While preparing the owner's decisions, the reviewer recommended D4 Option A, provided the audit
trail records what changed, not just which fields changed. Nothing else changes.

| # | Priority | Finding | Change | Where |
|---|---|---|---|---|
| 1 | Clarification | D4 Option A audited only the names of changed fields, so after a bad edit nobody could see what the product said before | Option A written out as five rules: applies at once; the same validation as create (field rules, category exists, image URL rule 6.3a); `product_updated` on an ACTIVE product stores the **old and new value** of each changed content field (name, description, category, image URL list); new size caps keep those rows bounded (name 120 characters, description 5,000, at most 8 images per product, all also enforced at create); admin take-down at once, as before. The general "no seller text in audit rows" rule now names this exception | 9.1, 13 (D4), S4 |
| 2 | Clarification | D4 is about content only | Stated in the D4 row: price, compare-at price, stock and variant on/off are not part of D4 and keep their own rules (price cap, compare-at at most 10 times the price, typo guard, old and new price audited, stock only through the ledger with a reason). Unchanged | 3.4, 13 (D4) |
| 3 | Added after the reviewer confirmed D4 | The audit must hold the real stored values, and must not exist without the change | Old values come from the product row as locked `FOR UPDATE` inside the edit transaction (the lock every product edit already takes, section 8), not from the request or an earlier read. New values come from the row as written (`RETURNING`), after validation. The audit row is written with `auditTx` in that same transaction, only if at least one field actually changed (section 9.1 rule, unchanged). Extra test: one edit changing several fields at once records every old and new value | 13 (D4), S4 |
| 4 | Reviewer, Part 07 (P2) | Step 1 listed the D8 preflight and triggers as unconditional, though D8 is an open decision | Step 1 builds the D8 preflight, triggers and tests only if D8 is approved as recommended; step 2's guard check likewise. If D8 is rejected, the alternative (admins may be members) is built consistently and S1 tests that. A note above the plan lists every decision-dependent step: D8 (1, 2), D9 (5), D10 (6), D13 (3) | 12 |
| 5 | Reviewer, Part 07 (P2) | Step 5 did not mention the D9 self-purchase check, though the file list said `checkout.service.ts` changes if D9 is approved | Step 5 now includes, only if D9 is approved, the member self-purchase check and its tests, with the approved checkout tests rerun unchanged | 12 |
| 6 | Housekeeping | The header line of each of the 7 part files still said "revision 8", which is why an old revision number reached the reviewer | All 7 headers now say revision 13 | parts 01 to 07 |

### Changes in revision 12 (from the review of revision 11)

Documentation only. Facts marked "checked" were read from the repository at `ef235a1`.

| # | Priority | Finding | Change | Where |
|---|---|---|---|---|
| 1 | P1 | Comparing (`system_identifier`, `current_database()`) lets setup continue when the test database and the application database are different databases on the **same cluster**. Roles are cluster-wide, so creating and granting `kova_test_reset` would change the application's cluster | Test setup now refuses whenever the test cluster's `system_identifier` equals the application cluster's, whatever the database names. The database name is only reported in the message. New rule too: the test cluster must hold no database except `kova_test` (plus `postgres`, `template0`, `template1`) | 4.1, S3 |
| 2 | Follows from 1 | Checked: today the test database is on the **same** cluster as the development database (`docker-compose.yml` runs one `postgres` service, and `backend/docker/init-test-db.sql` creates `kova_test` in it). Under rule 1 that setup would be refused | Build step 1 adds a separate Compose service `postgres-test` (PostgreSQL 16, its own cluster, data on `tmpfs`, published on `localhost:5433`) that creates `kova_test`; `.env.example` points `TEST_DATABASE_URL` at it; the `init-test-db.sql` mount moves from `postgres` to `postgres-test`. Test code and the approved suites are unchanged; only their database target moves. Owner action at step 1: update `.env` and run `docker compose up -d` | 4.1, 12, 13 |
| 3 | P2 | "On this machine or a private Compose network" claimed more than a private address can prove (a VPN can resolve `postgres` to a remote private address) | The guarantee is reworded to what the check proves: the target is a **dedicated test cluster** (rule 1) reached through this machine (socket or loopback) or through a **configured private-network endpoint**. It does not prove the server runs on this machine (a loopback port forward could lead elsewhere). `TEST_DB_ALLOWED_HOSTS` now defaults to **empty**: only socket and loopback are accepted unless the owner names a Compose service. The deployment-role checks are described as an independent barrier, not as proof of locality | 4.1, S3 |

Kept unchanged: everything else in revision 11, including the runtime check in the key-lock helper. D1 to D13 remain
open; D5 must be decided before build step 2.

### Changes in revision 11 (from the review of revision 10)

Documentation only. The reviewer found no P1 and asked for one clarification: exactly how test setup proves which
database it is connected to. Facts marked "checked" were tested on PostgreSQL 16 or read from the repository at
`ef235a1`.

| # | Priority | Finding | Change | Where |
|---|---|---|---|---|
| 1 | P2 | The hostname in `TEST_DATABASE_URL` and `inet_server_addr()` are different kinds of value; the comparison was not defined for IPv4, IPv6, Docker or Unix sockets | A written algorithm (4.1, "Test database identity check"). Identity is no longer a hostname or port string: it is the pair (cluster `system_identifier`, `current_database()`), read from the server. Checked: `pg_control_system()` is readable by an ordinary non-superuser role on PostgreSQL 16. The URL is parsed with `pg-connection-string`, the same parser `pg` uses (checked: `pg` 8.23.1 depends on it). Unix socket, IPv4, IPv6 and IPv4-mapped IPv6 are each handled; unresolved, empty or mixed DNS results are refused. The server address is checked to be local or private, not compared for equality, because with this repository's Docker Compose (`localhost:5432` published to the container) the server sees its container address, not `127.0.0.1`. Revision 10's port comparison is dropped for the same reason | 4.1, S3 |
| 2 | P2 | Compare the complete target identity with the application `DATABASE_URL`, not just the name | Test setup also connects to the configured `DATABASE_URL` (if set) and refuses when both give the same (`system_identifier`, `current_database()`) pair. If `DATABASE_URL` is set but cannot be reached, it stops: a difference that cannot be proven is treated as a match | 4.1, S3 |
| 3 | P2 | `TEST_DB_ALLOWED_HOSTS` must not become a way to allow a remote database | Validated at start: at most 5 entries, each a single DNS label (letters, digits, hyphen, up to 63 characters; no dots, no IP addresses, no ports), so only Compose service or container names fit. Default `postgres`. Every address such a name resolves to must be private or loopback, or it is refused | 4.1, S3 |
| 4 | Note | The key-lock helper must not accept a pool or other client at run time either | Besides the transaction-only type, the helper proves it is inside a transaction: in the statement after taking the lock it checks `pg_locks` for that advisory lock held by `pg_backend_pid()`. Outside a transaction the lock would already be gone, so the helper throws | 6.2c, S2 |

Kept unchanged: everything else in revision 10, including the resend cases, the advisory-lock strategy and the
email render sequence. D1 to D13 remain open; D5 must be decided before build step 2.

### Changes in revision 10 (from the review of revision 9)

Documentation only. The reviewer found no remaining P1 and asked for two corrections plus implementation rules.
Facts marked "checked" were read from the repository at `ef235a1`.

| # | Priority | Finding | Change | Where |
|---|---|---|---|---|
| 1 | P2 | The resend race test said "the resend is refused and the old row stays as it was", which is wrong when the old invitation was made with the key being revoked | The resend tests now list each case and its exact end state: resend first; revocation first with the old invitation on the revoked key; revocation first with the old invitation on another key; and revocation of the old invitation's key while the current key is different | 6.2c, S2 |
| 2 | P2 | Environment variables do not prove which database the test setup is connected to | Before it creates or grants `kova_test_reset`, test setup checks the connection itself: `current_database()`, `inet_server_addr()` and `inet_server_port()` must match `TEST_DATABASE_URL`; that target must differ from the configured `DATABASE_URL`; the host must be a local test host. Any mismatch stops the run | 4.1, S3 |
| 3 | P2 | Key-lock implementation rules | One helper takes the lock: same namespace and hash everywhere, and it accepts only a transaction handle, so the lock and the revocation read run on the same connection and transaction. The email render returns its message only after its transaction has committed or rolled back and its connection is released. Static and runtime tests for both | 6.2c, 12, S2 |
| 4 | Note | The send timeout must be a real upper bound, not a nominal value | Checked: the worker aborts the send at `OUTBOX_SEND_TIMEOUT_MS` and the SMTP adapter destroys its socket on abort, with inner SMTP timeouts at 80% of it. Any future provider adapter must honour the same abort signal (the existing adapter contract); a test checks it for the invitation email | 6.2c, S2 |

Kept unchanged: everything else in revision 9. D1 to D13 remain open; D5 must be decided before build step 2.

### Changes in revision 9 (from the review of revision 8)

Documentation only; "tests" means tests the implementation must have. Facts marked "checked" were read from the
repository at `ef235a1` while writing this revision.

| # | Priority | Finding | Change | Where |
|---|---|---|---|---|
| 1 | P1 | The key revocation command could miss an invitation created at the same time in a store that had no open invitation under the key: its revocation row was not yet committed, so the create could not see it, and the command never locked that store | New key lock: every create, resend, accept and email render takes a transaction-scoped **shared** advisory lock on the key id before any row lock, then reads the revocation table in a separate statement. The command takes the **exclusive** lock on that key first. It therefore waits for every transaction already using the key, and every later one waits for it and then sees the revocation. No invitation made with the key can stay open after the command commits. Global lock order gains position 0 (the key lock, before all rows) | 6.2a, 6.2b, 6.2c, 8, 11, 12, 13, S2 |
| 2 | P1 | The command's claim to close every affected invitation needed a guarantee, including stores with no earlier invitation under the key | Follows from 1: after the exclusive lock is granted, every invitation made with the key is committed and visible, and no new one can be made until the command ends. The command re-checks each locked row and counts only rows it actually closed. Tests: the race in a store with no earlier invitation, both orders, for create **and** resend, plus accept and email render | 6.2c, 8, S2 |
| 3 | P2 | Email building had no defined point-in-time rule when it races the revocation | Chosen: the render serializes against the command with the same shared key lock, in its own short read-only transaction, and derives a token only there. No token is derived after the revocation commits. The send stays outside any lock (approved worker unchanged), so a link built just before the command can still reach the mail provider at most one send timeout (`OUTBOX_SEND_TIMEOUT_MS`, 30 s by default) after it commits; that link is already refused at accept, and the command prints this window | 6.2c, 8, S2 |
| 4 | P2 | `invitations_revoked integer NOT NULL` was inserted before the count was known; `revoked_at` read like a text column | The command inserts `invitations_revoked = 0` explicitly and updates it to the number of rows actually closed before commit (`DEFAULT 0` and `CHECK (>= 0)` too). `revoked_at` is `timestamptz NOT NULL`, set to `clock_timestamp()` after the lock is granted. Each column on its own line | 4.1, 6.2c |
| 5 | P2 | It was not shown that the test connection can never be a staging or production role, or that deployment never creates the test-reset role | Fixed role names in `roles.sql` (`kova_owner`, `kova_app`). Test setup refuses to create or grant `kova_test_reset` unless `NODE_ENV` and `DEPLOY_ENV` are `test`, the connection role is neither deployment role nor a member of one, and neither role exists in the cluster. A static test fails if the name appears anywhere but `tests/globalSetup.ts`. Staging-like privilege tests use temporary, randomly named roles. Startup check and role-based backstop both kept | 4.1, 12, 13, S3 |

Also fixed: S3 still said the `TRUNCATE` backstop "refuses outside a `*_test` database", left over from revision 7;
it now says what revision 8 designed (membership of `kova_test_reset`).

Kept unchanged: everything else in revision 8. D1 to D13 remain open.

### Changes in revision 8 (from the review of revision 7)

Documentation only; "tests" means tests the implementation must have. Facts marked "checked" were read from the
repository at `ef235a1` while writing this revision.

| # | Priority | Finding | Change | Where |
|---|---|---|---|---|
| 1 | P1 | The two D8 triggers could both pass under concurrency: a member insert and a promotion to ADMIN of the same user each miss the other's uncommitted change (the foreign key's `FOR KEY SHARE` does not conflict with the role `UPDATE`) | The member trigger locks the user row `FOR UPDATE` before reading the role; the promotion's `UPDATE` already holds that lock, and its trigger reads fresh. The second always waits and sees the first's committed result. Lock order (user row always last), no deadlock, tests in both orders with rollback cases | 4.1, 5.1, 8, S1 |
| 2 | P1 | With a token derived from the invitation id, reusing the id on resend would give the same token | Resend must close the old row, generate a new random id, derive the new token from it with the current key, insert a new row and a new outbox event, in one transaction. Test: same key, different token, old one refused | 6.2, 6.2b, S2 |
| 3 | P1 | Removing a leaked key does not invalidate tokens already made with it | Always-built `invitations:revoke-key` command: records the key in `invitation_key_revocations`, closes every open invitation made with it (`KEY_REVOKED`) in one transaction, audits the incident and count. Accept, email building, create and startup all refuse a revoked key afterwards | 4.1, 6.2c, 8, 9.1, 11, 12, 13, S2 |
| 4 | P1 | Payment confirmation lowered stock before consuming the hold, a temporary state that a stock-vs-holds check could refuse | Order inside step 5 is now: consume the hold, lower stock, insert the `SALE` row. Checked: no database constraint compares stock with holds today; the rule is enforced by stock adjustments and by a pre-commit check in confirmation; any future database check must be deferred | 7.3b, S3 |
| 5 | P2 | The `TRUNCATE` backstop trusted a database name ending in `_test` | The backstop now requires membership of a `kova_test_reset` role that only the test setup creates. Staging and production startup refuse if that role exists, if the application role is a superuser, is in the test-reset role, or can reach the table owner's role (`SET ROLE`), or if the owner is a superuser | 4.1, 11, 12, 13, S3 |
| 6 | P2 | The SKU prefix retry could not continue inside a transaction aborted by the unique violation | Full rollback and a new transaction per attempt, candidates recomputed, at most 5 attempts, no savepoints; test with every candidate taken during retries | 7.4, S4 |
| 7 | P2 | Checklist item 2 depended on the open D5, and item 6 ("abuse-related events") was vague | Item 2: CAC format rule (`RC`, `BN` or `IT` plus digits) and one setting, `SELLER_REG_NUMBER_REQUIRED`, that applies D5 once decided. Item 6: a fixed test (account `ACTIVE`, email verified); no other history disqualifies in this stage | 3.3, 12, 13, S2 |
| 8 | P2 | The price-0 sentinel was assumed safe, not verified | Checked: no CHECK on `min_price_kobo`; price filters, both price sorts and the filter-options price range all sit behind `visible()`, which needs an active variant; bag and checkout never read it. S4 runs every public catalogue endpoint with such a product present | 7.2, S4 |

Kept unchanged: everything else in revision 7. D1 to D13 remain open.

### Changes in revision 7 (from the review of revision 6)

Two reviews of revision 6 (one of the whole package, one of part 07) asked for the same targeted corrections.
Documentation only; "tests" means tests the implementation must have.

| # | Priority | Finding | Change | Where |
|---|---|---|---|---|
| 1 | P0 | The invitation table stores only a token hash, but the outbox email needs the token, so the outbox payload would have held it in plaintext | The token is never stored anywhere: it is **derived** when the email is built, as an HMAC of the invitation id with a secret key (`INVITE_TOKEN_KEYS`, from the secret store). The outbox payload holds only ids. Key storage, startup checks, rotation, emergency removal, failed events (nothing to delete) and closed invitations (no-link notice, worker unchanged) specified. Tests scan the table and the outbox for the token | 4.1, 6.2c, 9.2, 11, 12, 13, S2 |
| 2 | P0 | `sellerApprovalAvailable()` could be true with seller review only, so approved stores could have no way to get products approved | Replaced by `sellerLifecycleOperational()`: true only when one path (admin API or D13 operator command) covers **both** seller and product review. Capabilities come from the code, not configuration. D13's command, if approved, must cover both groups. Applications stay closed until build step 3 adds product review; tests inject capabilities | 3.1, 6.1a, 6.6, 6.6a, 6.6c, 12, 13, S2 |
| 3 | P0 | D8 was only a test, not an explicit rule | ADMIN accounts refused by the application route, invitation accept and `loadStoreContext` (even with a membership row); database triggers refuse an ADMIN member and promoting a member to ADMIN; migration preflight stops on an ADMIN store owner | 4.1, 4.3, 5.1, 5.2, 5.4, 6.1, 6.2, 6.2b, S1 |
| 4 | P1 | 6.2a said a second parallel invitation always gets `INVITATION_PENDING` | Only for the same store and email. Different emails both succeed if the limit allows. Cross-store accept by one person explained (unique index on `seller_members.user_id`, no deadlock) | 6.2a, 6.2b, 8, S2 |
| 5 | P1 | Reopening after three resubmissions had no API | `POST /admin/sellers/:id/reopen`: only REJECTED at 3 resubmissions; stays REJECTED; count reset to 0; reason; audit `seller_reopened`; email `seller.reopened` | 3.1, 6.6, 6.6c, 9.1, 9.2, S2 |
| 6 | P1 | The payment-confirmation sequence was not specified | Binding contract for the payments stage (7.3b): exact lock order and steps, consuming holds and lowering stock with a `SALE` row in one transaction, the invariant worked through (stock 10, holds 4, pay 2 → stock 8, holds 2), concurrency, and the G1 tests | 2, 7.3, 7.3b, 8, 13 |
| 7 | P1 | Row triggers do not stop `TRUNCATE` on the ledger | Application role has `SELECT` and `INSERT` only (no `UPDATE`, `DELETE`, `TRUNCATE`), grants in `backend/db/roles.sql`; startup refuses a role with more; `BEFORE TRUNCATE` backstop outside `*_test` databases. Stated that the ledger sum is a service invariant, not a database one | 4.1, 7.3, 11, 12, 13, S3 |
| 8 | P1 | Member locking said "caller FOR SHARE, target FOR UPDATE, ascending order", which can conflict | Both rows `FOR UPDATE` in one statement ordered by `user_id`, then re-check | 5.3, 8 |
| 9 | P2 | No SKU prefix for a store with no SKUs; taken suggestions undefined | Deterministic slug rule with digit fallback, reserved list, 409 with suggestions, race handling; migration uses the same rule | 4.3, 6.1, 7.4, S4, S7 |
| 10 | P2 | D10 had no enforcement rule | `POST /auth/reauthenticate`, `requireRecentAuth(10 min)`, exactly six protected routes; accept not protected; only if D10 is approved | 4.2, 6.1, 6.2, 6.8, 12, 13, S2 |
| 11 | P2 | D7 timing undefined | Read-time redaction from status and `delivered_at`; strictly before 30 days; cancelled and unpaid show name and city only; stored data unchanged | 5.5, 13, S5 |
| 12 | P2 | Development availability described loosely | Exact combinations listed; the bypass alone, or `ADMIN_API_ENABLED` alone, never opens applications | 6.1a |
| 13 | P2 | 6.5a rule 7 said "stays `PAID`" | "No change", tested for `PAID`, `PROCESSING` and `SHIPPED` | 6.5a, S5 |
| 14 | P2 | `min_price_kobo` with no active variant undefined | Column stays `NOT NULL`; set to 0 as a "no price" sentinel; the product stays ACTIVE but is hidden by the existing rule; tests | 7.2, S4 |
| - | review note | Human review was not tied to criteria | Minimum six-item approval checklist, required by the approve route and stored in the audit row | 3.3, 6.6, 9.1, S4 |

Kept unchanged: the ownership model, tenant isolation, quota guards, owner constraint, composite keys, inventory
rules, admin MFA boundary, image URL rules and the seven-step sequence (steps 1, 2, 3 and 6 gained the items above).
D1 to D13 remain open.

### Changes in revision 6 (from the review of revision 5)

Documentation only. "Tests" means tests the implementation must have.

| # | Finding | Change | Where |
|---|---|---|---|
| 1 | [P2] Section 8's lock table showed the quota guard only for product create and restore, and no lock on invitations, contradicting 6.2a and 6.2b | Three new columns: invitation create, resend and revoke; invitation accept; member role change and removal. Each shows the locks 6.2a, 6.2b and 5.3 actually take, in order | 8 |
| 2 | [P2] `IMAGE_HOST_ORIGINS` allowed `http://localhost` in development and test, but image URLs must be `https://`, so such an origin could never match | Exception removed. Every listed origin must be `https:`, in every environment. Tests never load images, so they use an `https://` test origin; development uses the seed's local paths or an HTTPS host | 6.3a |
| 3 | [P2] The CSP sentence said a redirect "could not load an image from anywhere else", but CSP only checks that a redirect target matches some origin in `img-src` (and ignores paths after a redirect) | Reworded: CSP limits redirect targets to the listed origins; it does not prevent redirects or keep them on the original host. The rule that approved hosts have no redirect endpoints stays the main control | 6.3a, 13 |
| 4 | [P2] Double encoding (`%252e%252e`) passes the parser unchanged and the single-decode check, and a component that decodes twice could read `..` | Image paths may only contain `A-Z a-z 0-9 - _ . ~ /`: no `%` at all, so there is nothing to decode once or twice. Decoding policy stated: KOVA never decodes a stored image URL. Double-encoded and other percent cases added to S4 (checked against Node 22) | 6.3a, S4 |
| 5 | [P2] Owner check tests did not exercise member UPDATE events | Direct database tests added for promoting a second member to OWNER, demoting the owner, moving the owner membership to another store, changing a non-owner's role, and a valid owner transfer in one transaction (with the required statement order) | 4.1, 5.3a, S1 |

Nothing else changed. D1 to D13 remain open.

### Changes in revision 5 (from the review of revision 4)

Documentation only. "Tests" means tests the implementation must have.

| # | Finding | Change | Where |
|---|---|---|---|
| 1 | [P2] Revision 4 required inserting store and owner member "in either order", but `seller_members.seller_id` is an ordinary (immediate) foreign key, so member-first fails before the deferred owner check is reached | Requirement removed rather than deferring the foreign key: the store row is always inserted first, then its owner member, in one transaction. Nothing needs the other order (only the application flow and the migration insert these rows, both store first). The foreign key stays immediate. Tests: store-then-member commits; member-first is refused at once by the foreign key | 4.1, 5.3a |
| 2 | [P2] The `..` check could miss traversal that the URL parser normalises away (`/a/%2e%2e/b.png` becomes `/b.png`) | Checks now run on the **raw input** before parsing (no dot segments, no percent-encoded dot, slash or backslash, no backslash), and the input must already be in the parser's normalised form: any URL the parser would change is refused, so nothing can disappear during parsing. The decoded-path check stays. Plain and encoded traversal tests kept | 6.3a |
| 3 | Browsers follow image redirects, which the server-side rule cannot see | An origin may be listed only if KOVA controls it and it serves stored files directly: no redirect, proxy, resize-by-URL or user-content endpoints. Defence in depth for the storefront stage: a Content-Security-Policy `img-src` limited to the same origins, which browsers also apply to redirect targets | 6.3a, 13 |

Nothing else changed. D1 to D13 remain open.

### Changes in revision 4 (from the review of revision 3)

Documentation only, like every revision. "Tests" means tests the implementation must have.

| # | Finding | Change | Where |
|---|---|---|---|
| 1 | [P2] The owner check did not clearly cover a store inserted without an owner member | The trigger events are now listed one per line, with `AFTER INSERT ON sellers` stated on its own. Revision 3 wrote `AFTER INSERT OR UPDATE OF user_id ON sellers`, which PostgreSQL reads as "INSERT, or UPDATE of user_id", but the wording was easy to misread as covering updates only. A required test inserts a store with no owner member and expects the commit to fail | 4.1, 5.3a, S1 |
| 2 | [P2] "Images only from KOVA's own host" was a policy, not a rule | Exact validation rule: HTTPS only, origin must exactly equal an entry in `IMAGE_HOST_ORIGINS` (no subdomain or suffix matching), no credentials, query or fragment, image file extension, length limit; the server never fetches the URL. Empty allowlist means image writes are refused. Startup validates the list. Applies to product images and store logos | 6.3a, 6.1, 12, 13, S4 |

Everything else is unchanged from revision 3. D1 to D13 remain open.

### Changes in revision 3 (from the review of revision 2)

All "tests" below are tests this design **requires** of the implementation. None exist yet: this revision, like the
earlier ones, is documentation only.

| # | Finding | Change | Where |
|---|---|---|---|
| 1 | [P1] Store-wide quotas were "protected" by a `FOR SHARE` lock on the store, but share locks do not exclude each other, so two requests could both pass the last slot | New one-row-per-store table `seller_quota_guards`. Every write that can consume a store-wide slot locks that row `FOR UPDATE` before counting, so those writes run one at a time per store. Checkouts never touch it. Per-product limits rely on the product row's `FOR UPDATE`, which is exclusive. Parallel last-slot tests required | 4.1, 5.1, 6.7, 6.7a, 8, S4, S2 |
| 2 | [P1] The ledger's `ON DELETE SET NULL` keys contradicted its append-only trigger and the SALE `order_id` CHECK | Both keys are now `RESTRICT`. Users and orders that ledger rows refer to cannot be deleted, matching the existing rule for users with orders. The trigger refuses every UPDATE and DELETE with no exceptions. Future account deletion must anonymise the user row, not delete it (recorded as a risk) | 4.1, 13 |
| 3 | [P1] Section 6.6a allowed the MFA bypass in "development and test" and later in "development and staging" | One policy, one function used by both startup validation and the middleware. New `DEPLOY_ENV` (development, test, staging, production). Bypass only when `DEPLOY_ENV` is development or test **and** `NODE_ENV` is not production. Staging and production always need real MFA; startup refuses the bypass there | 6.6a, S2 |
| 4 | [P2] The partial unique index gives at most one owner, not exactly one | Database: a deferred constraint trigger checks at commit that every affected store has exactly one OWNER member, and that it is `sellers.user_id`. Service: every lifecycle operation keeps the rule, listed one by one. Tests for each | 4.1, 5.3a, S1, S2 |
| 5 | [P2] Resend had no transaction rule, so its race with acceptance was undefined | Resend, revoke and accept all lock the quota guard, then the invitation row `FOR UPDATE`, and re-check that it is still open. Whichever locks first wins; a replaced token can never be accepted afterwards. Race tests in both orders required | 6.2a, 6.2b, 8, S2 |
| 6 | [P2] With no approval path in production (D13 default), applications could be accepted and never approved | Applications are accepted only when an approval path exists in that deployment (`sellerApprovalAvailable()`); otherwise 503 `SELLER_APPLICATIONS_CLOSED`. Startup refuses `SELLER_APPLICATIONS_ENABLED=true` where no approval path exists | 3.1, 6.1, 6.1a, 6.6a, 13, S2 |
| 7 | [P2] Revision 2's table said "tests added" | Reworded to "tests required" (here and in the revision 2 table) | top |

Kept unchanged: the ownership model, API structure, database design apart from the items above, the seven-step
implementation sequence, and all five revision 2 corrections. D1 to D13 remain open.

### Changes in revision 2 (from the review of revision 1)

| # | Finding | Change | Where |
|---|---|---|---|
| 1 | [P1] An expired invitation stays covered by the partial unique index on (store, email), so the same person could never be invited again | Creating an invitation first marks any expired open invitation for that email as revoked (`EXPIRED`), in the same transaction, then inserts the new one. A still-valid open invitation is refused (409) or replaced through an explicit resend. Parallel requests are settled by the unique index. Tests required | 4.1, 6.2, 6.2a, S2 |
| 2 | [P1] "Admin routes off in production" was not an enforceable mechanism | Three code-level controls: the admin router is not mounted unless `ADMIN_API_ENABLED=true`; every admin route needs `requireAdminMfa`, which no session can pass until the admin MFA stage ships (development-only bypass); production startup refuses an enabled admin API while MFA is not built, and refuses the bypass. Route-table and startup tests required (environment policy made consistent in revision 3) | 6.6, 6.6a, S2 |
| 3 | [P2] Adjustment reasons had no direction rules | RESTOCK and RETURNED positive only, DAMAGED negative only, CORRECTION either way; OPENING and SALE are system-only. Enforced by the service and by a database CHECK; the ledger is append-only (trigger refuses UPDATE and DELETE). Tests required | 4.1, 6.4, 7.3a, S3 |
| 4 | [P2] Commission scope read as contradictory | Approval sets the commission **rate** only (this stage). Commission amounts, deductions, seller balances and payouts stay in the payments stage; nothing in this stage writes `seller_orders.commission_kobo` | 1, 6.6, 6.6b |
| 5 | [P2] Buyer order status rule could turn an empty set into SHIPPED or DELIVERED | Exact rule over the non-cancelled store orders, with the empty set handled first (no change by fulfilment). Table for every case, forward-only, exhaustive test required | 6.5a, S5 |
| - | D3 wording | The decision table said "no unshipped paid orders". It now matches section 3.1: no store order in `TO_FULFIL` or `SHIPPED`, and also none in `AWAITING_PAYMENT` with an unexpired hold (stricter, explained in 3.1) | 3.1, 13 |

The ownership model, database safeguards, inventory locking and the seven-step implementation sequence are
unchanged.

Stage 1 of the remaining roadmap: seller portal API, then storefront integration, admin portal, payments (with G1),
full-system testing, launch preparation.

Approved work this design must not break: checkout and orders (Phase 2, revision 7, steps 1 to 4), bag and
wishlist (Phase 1), the outbox worker (step 4 revision 11), auth, sessions and rate limits. Section 12 lists every
existing file this design would touch.

---

## 1. Requirements and scope

### In scope

| # | Requirement |
|---|---|
| R1 | A signed-in customer with a verified email can apply to open one store |
| R2 | Admin reviews applications: approve (sets the commission **rate**), reject with a reason, suspend, reinstate |
| R3 | Store members with roles (owner, manager, staff) and a fixed permission table |
| R4 | Store profile: description, logo, contact details; name and address locked after approval |
| R5 | Sellers create products as drafts, add colours, sizes, images and variants, then submit for review |
| R6 | Admin reviews products: approve, reject with a reason, take down a live product |
| R7 | Sellers change prices and switch variants on or off, within limits |
| R8 | Inventory: stock changes as recorded adjustments with a reason, never below units held for unpaid orders |
| R9 | Sellers see only their own store orders and ship them (tracking number, delivered) |
| R10 | Rate limits per store user, quotas per store, strict input checks |
| R11 | Audit record for every important seller and admin action, written in the same transaction as the change |
| R12 | Emails for the seller lifecycle and for shipped orders, through the existing outbox |

### Out of scope (later stages)

- Seller and admin screens (storefront integration and admin portal stages). This stage is API only.
- Commission accounting: commission amounts per store order (`seller_orders.commission_kobo`), deductions,
  seller balances, payouts, bank details, KYC documents. All payments stage (ADR 0002). This stage only stores the
  commission **rate** a store is approved with (`sellers.commission_bps`, which exists today); checkout already
  copies that rate onto each store order (`seller_orders.commission_bps`, approved Phase 2 behaviour, unchanged).
- Seller cancellation of paid orders and refunds: payments stage (a refund must exist first).
- Public store pages (`/stores/:slug`): storefront integration stage.
- Reviews moderation, coupons created by sellers, bulk import (CSV), analytics: later.
- Image file upload and hosting: depends on decision D6 (section 13).

### What "done" means

All acceptance gates S1 to S7 (section 10) pass, the existing 268 tests still pass, and the owner approves each
implementation step after review, as in Phase 2.

---

## 2. What exists today (inspected at `ef235a1`)

| Area | Current state | Meaning for this design |
|---|---|---|
| Roles | `users.role` is `CUSTOMER` or `ADMIN` (`role` enum, `jwt.ts`). Role is read from the database on every request (`requireAuth`) | Sellers are not a role. Store access comes from store membership (section 5) |
| Stores | `sellers` table: one row per store, `user_id` unique (one store per user), `status` PENDING, APPROVED, REJECTED, SUSPENDED, `commission_bps` 0 to 10000, `review_note`, `approved_at` | Kept. New columns and a members table added |
| First-party store | Seed creates `kova-studio`, APPROVED, 0% commission, owned by a seed user | Becomes a normal store with an owner member |
| Products | `products.seller_id` (required), `status` DRAFT, PENDING_REVIEW, ACTIVE, REJECTED, ARCHIVED, `review_note`. Slug and model SKU unique across the marketplace. `min_price_kobo` is only set by the seed | Seller edits must keep `min_price_kobo` correct |
| Variants | Price (BIGINT kobo, `> 0`, `<= ₦1 billion`), `stock >= 0`, `is_active`, SKU unique across the marketplace. `color_id` and `size_id` point at `product_colors` and `product_sizes` by id only | **Gap:** a variant can point at another product's colour or size, even another store's. Fixed by composite keys (section 4.2) |
| Price cap | Approved Q3: configurable unit-price cap, ₦50 million. Only the ₦1 billion database ceiling exists in code | The seller API is the first code that sets prices, so it enforces the ₦50 million setting |
| Visibility | Buyers see a product only if it is ACTIVE, its store is APPROVED and it has an active variant (`catalogue.service.ts`). Bag and checkout use the same rule | Suspension and takedown already hide products at once. No change needed |
| Stock | `stock` = units on hand. Holds in `stock_reservations`. Available = `stock − unexpired ACTIVE holds` (`variant_available(variant, at)`) | Seller stock changes must never drop `stock` below the units held (section 7.3) |
| Payment confirmation | Designed (`confirmOrderPaid`: `stock = stock − held quantity`, store orders to `TO_FULFIL`), **not built yet** | No store order can reach `TO_FULFIL` until payments. Fulfilment is tested with orders set up directly in tests. Section 7.3b adds the ledger to its contract |
| Store orders | `seller_orders` per store per order: totals, `commission_bps` snapshot, `is_self_purchase`, `tracking_number`, `shipped_at`, `delivered_at`. `order_items.seller_order_id` | Seller order views read only these rows |
| Lock order | Design section 2 "Global lock order" already lists seller edits: `sellers` FOR SHARE in checkout, suspend FOR UPDATE; `products` FOR UPDATE for status and content; variants FOR UPDATE for price and stock | Seller writes follow the same order (section 8) |
| Audit | `audit()` is fire-and-forget (tracked background write), `audit_events` has no store column, `AuditType` is a fixed union | Important seller actions need an in-transaction audit write and a store column (section 9) |
| Rate limits | `SELLER_WRITE` (60/min per user) and `ADMIN_WRITE` already defined, not used | Used, plus new limits (section 6.7) |
| Email verification | `requireVerifiedEmail` exists ("for sensitive features, e.g. opening a seller store") | Required to apply |
| Outbox | Unknown event types are retried and end `FAILED` | Every new event type ships with its email template in the same change |

---

## Parts

The design is split into separate files so each part can be reviewed on its own (from revision 6). Section numbers
are the same in every file.

| Part | File | Sections |
|---|---|---|
| Overview (this file) | `docs/seller-portal.md` | Status, change history, 1 Requirements and scope, 2 What exists today |
| 01 | [`seller-portal/01-lifecycle.md`](seller-portal/01-lifecycle.md) | 3 Seller lifecycle (store status, what each status allows, verification, product status) |
| 02 | [`seller-portal/02-database.md`](seller-portal/02-database.md) | 4 Database changes (new and changed tables, backfill) |
| 03 | [`seller-portal/03-authorization.md`](seller-portal/03-authorization.md) | 5 Authorization model (principles, request flow, roles, exactly one owner, what a store can see) |
| 04 | [`seller-portal/04-api.md`](seller-portal/04-api.md) | 6 API (applications and when they open, members and invitations, invitation token delivery, products, image URLs, inventory, store orders, admin routes, MFA boundary and operator command, commission, rate limits and quotas, recent sign-in) |
| 05 | [`seller-portal/05-inventory-and-concurrency.md`](seller-portal/05-inventory-and-concurrency.md) | 7 Product and inventory ownership, payment confirmation contract, 8 Concurrency with checkout and orders (lock order table) |
| 06 | [`seller-portal/06-audit-tests-abuse.md`](seller-portal/06-audit-tests-abuse.md) | 9 Audit and notifications, 10 Tests and acceptance gates S1 to S7, 11 Abuse prevention |
| 07 | [`seller-portal/07-plan-risks-decisions.md`](seller-portal/07-plan-risks-decisions.md) | 12 Implementation sequence, 13 Risks and owner decisions D1 to D13 |

Where to start: the reviewer asked for the ownership and authorization model first, which is part 03, then the
API boundaries in part 04 (sections 6.1a, 6.2a, 6.2b, 6.2c, 6.6a, 6.6c, 6.8). For revision 7 specifically: the
token delivery (6.2c), the approval lifecycle (6.1a, 6.6c) and the payment contract (7.3b). Owner decisions are all
in part 07.
