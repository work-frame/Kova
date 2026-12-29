# Seller portal design, part 02: Database changes

Part of the seller portal API design, **revision 13, APPROVED by the owner 2026-12-18 (design only; each build step needs its own approval)**. Section 4.
Section numbers are shared by all parts, so a reference such as "section 6.3a" means the same section in every
file. The index, status and change history are in [`docs/seller-portal.md`](../seller-portal.md).

---

## 4. Database changes (proposed migration `0006_seller_portal`)

One migration, written by hand like `0005`, run on a copy of the seeded database before review.

### 4.1 New tables

```
seller_members
  seller_id  → sellers (restrict)               -- ordinary immediate foreign key: the store row must exist first
  user_id    → users (restrict), UNIQUE          -- a user belongs to at most one store
  role       seller_member_role: OWNER | MANAGER | STAFF
  added_by   → users (set null)
  created_at
  PRIMARY KEY (seller_id, user_id)
  UNIQUE (seller_id) WHERE role = 'OWNER'         -- AT MOST one owner per store (index guarantee)
  constraint trigger seller_owner_check           -- AT LEAST one, and the right one (section 5.3a)
    DEFERRABLE INITIALLY DEFERRED, FOR EACH ROW, fired by:
      AFTER INSERT ON sellers                     -- a new store must have its owner member by commit
      AFTER UPDATE OF user_id ON sellers          -- owner pointer changed
      AFTER INSERT ON seller_members
      AFTER UPDATE ON seller_members              -- role or store changed
      AFTER DELETE ON seller_members              -- member removed
    (two CREATE CONSTRAINT TRIGGER statements: one on sellers for INSERT and UPDATE OF user_id, one on
     seller_members for INSERT, UPDATE and DELETE; the same check function)
    at commit, every affected store has exactly one OWNER member and its user_id = sellers.user_id
    ("affected" = NEW.seller_id and, for UPDATE and DELETE on seller_members, OLD.seller_id too, so moving a
     member between stores checks both stores)
  trigger seller_members_no_admin                -- D8 in the database (section 5.1 rule 7)
    BEFORE INSERT OR UPDATE OF user_id ON seller_members:
    SELECT role FROM users WHERE id = NEW.user_id FOR UPDATE;   -- locks the user row first
    raise if that role = 'ADMIN'
  trigger users_admin_not_member                 -- the other direction of D8
    BEFORE UPDATE OF role ON users:
    raise if NEW.role = 'ADMIN' and the user has a seller_members row
    (the UPDATE itself already holds this user row's lock when the trigger runs)

seller_quota_guards                              -- one row per store, only ever locked, never updated
  seller_id  → sellers (cascade), PRIMARY KEY
  -- created with the store (application) and by the backfill; see section 6.7a

invitation_key_revocations                      -- keys withdrawn after a suspected leak (section 6.2c)
  key_id               text PRIMARY KEY
  revoked_at           timestamptz NOT NULL DEFAULT clock_timestamp()   -- set after the key lock is granted
  reason               text NOT NULL
  operator             text NOT NULL
  invitations_revoked  integer NOT NULL DEFAULT 0, CHECK (invitations_revoked >= 0)
  -- the command inserts the row with invitations_revoked = 0 explicitly, then sets the real count
  -- (rows it actually closed) before it commits (6.2c, steps 2 and 5)

seller_invitations
  id, seller_id → sellers (cascade)
  email      text (lower case)
  role       seller_member_role, CHECK (role <> 'OWNER')
  token_hash text UNIQUE                         -- SHA-256 of the emailed token; the token itself is never stored
  token_key_id text NOT NULL                     -- which key of INVITE_TOKEN_KEYS derived the token (section 6.2c)
  invited_by → users (set null)
  expires_at (7 days), accepted_at, accepted_by → users, created_at
  revoked_at, revoke_reason  REVOKED | EXPIRED | REPLACED | KEY_REVOKED   -- both set together, or neither (CHECK)
  CHECK (NOT (accepted_at IS NOT NULL AND revoked_at IS NOT NULL))
  UNIQUE (seller_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL   -- at most one OPEN invitation
  -- "open" includes expired ones until they are closed; see section 6.2a for how they are closed

inventory_movements                              -- one row per stock change, never updated or deleted
  id, variant_id → product_variants (restrict)
  seller_id  → sellers (restrict)                -- for store-scoped reads
  delta      integer, CHECK (delta <> 0)
  stock_after integer, CHECK (stock_after >= 0)
  reason     inventory_reason: OPENING | RESTOCK | CORRECTION | DAMAGED | RETURNED | SALE
  note       text (max 200)
  actor_user_id → users (RESTRICT)               -- null for system writes (OPENING backfill, SALE)
  order_id   → orders (RESTRICT)                 -- SALE rows only
  movement_no integer                            -- 1, 2, 3 per variant: the ledger's order (step 4, Q4-B; migration 0008)
  request_id uuid                                -- the Idempotency-Key of an adjustment; null for system rows (M3)
  created_at                                     -- for people to read, never for ordering
  UNIQUE (variant_id, movement_no), UNIQUE (seller_id, request_id)
  INDEX (variant_id, created_at), INDEX (seller_id, created_at)
  CHECK direction by reason (section 7.3a):
        (reason IN ('OPENING','RESTOCK','RETURNED') AND delta > 0)
     OR (reason IN ('DAMAGED','SALE')               AND delta < 0)
     OR (reason = 'CORRECTION')                     -- delta <> 0 by the CHECK above
  CHECK ((reason = 'SALE') = (order_id IS NOT NULL))
  trigger inventory_movements_number: BEFORE INSERT → lock the variant FOR UPDATE, then movement_no = highest + 1
  trigger inventory_movements_append_only: BEFORE UPDATE OR DELETE → raise exception (no exceptions)
  trigger inventory_movements_no_truncate: BEFORE TRUNCATE (statement level) → raise exception unless
    the role kova_test_reset exists and current_user is a member of it (see below)
```

The ledger is append-only. The trigger refuses every UPDATE and DELETE, and every foreign key on it is `RESTRICT`
(variant, store, actor, order), so no cascade can try to change a row either. A wrong entry is fixed by a new
`CORRECTION` row, never by editing an old one.

**TRUNCATE.** Row triggers do not fire on `TRUNCATE`, so the row trigger alone does not protect the ledger from it.
Three controls:

| Control | Where | Effect |
|---|---|---|
| 1. Privileges (main control) | Staging and production. The API connects as an application role that does not own the tables. On `inventory_movements` that role has `SELECT` and `INSERT` only: no `UPDATE`, `DELETE` or `TRUNCATE`. Migrations run as a separate owner role. The grants live in a deployment script kept with the migrations (`backend/db/roles.sql`), already implied by the existing "restricted production database role" item on the deployment checklist | The application cannot truncate, update or delete ledger rows even if its code tried |
| 2. Startup check | Staging and production. At startup the API asks PostgreSQL (`has_table_privilege`) whether its own role can `UPDATE`, `DELETE` or `TRUNCATE` `inventory_movements`, or owns it; if any answer is yes, it refuses to start | A deployment that forgot the grants fails loudly instead of running unprotected |
| 3. Statement trigger (backstop) | Every database. `BEFORE TRUNCATE` refuses unless the role `kova_test_reset` exists **and** `current_user` is a member of it. No database name is involved | Even the owner role cannot truncate the ledger, unless it was deliberately given the test-reset role |

**The test-reset role.** `kova_test_reset` is a `NOLOGIN` role created only by the test setup (the tests' global
setup creates it if missing and grants it to the test connection's role). It is never created by a migration or by
`roles.sql`. In staging and production the startup check (control 2) also refuses to start if:

- a role named `kova_test_reset` exists in the database cluster;
- the application role is a superuser (`rolsuper`), or is a member of `kova_test_reset`;
- the application role is a member, directly or through other roles, of the role that owns `inventory_movements`
  (`pg_has_role(current_user, owner, 'MEMBER')`), which covers `SET ROLE` to the owner;
- the owner role is a superuser (PostgreSQL treats superusers as members of every role, which would pass the
  backstop).

**Keeping the test-reset role away from deployment roles (revision 9).** The role must only ever be granted to a
test connection. Three rules make sure of that:

| Rule | How it is enforced |
|---|---|
| Deployment roles have fixed names and are never test roles | `roles.sql` creates exactly two roles, `kova_owner` (owns the tables, runs migrations) and `kova_app` (the API connects as it). Test setup refuses to create or grant `kova_test_reset`, and stops the test run with a clear message, if `NODE_ENV` or `DEPLOY_ENV` is not `test`; if `current_user` is `kova_owner` or `kova_app`, or a member of either (`pg_has_role`); or if either role exists in the cluster at all (a cluster that has deployment roles is not a test cluster) |
| Only the test setup creates the role | The name `kova_test_reset` appears only in `tests/globalSetup.ts`. A static test (S3) fails if it appears in any migration file, in `roles.sql`, in any other file under `backend/src`, or in the deployment scripts |
| Test setup checks which database it is connected to (revisions 10 and 11) | Environment variables alone do not prove this. Before creating or granting the role, test setup runs the test database identity check below on the connection that will do the work. Any failure stops the test run with a clear message, and nothing is created or granted |
| Deployment proves it is absent | The staging and production startup check above stays (role absent from the cluster, application role not a member, no superuser, no path to the owner role) |

**Test database identity check (revisions 11 and 12).** Runs in `tests/globalSetup.ts`, before `kova_test_reset` is
created or granted. Every step must pass; any error, timeout or unexpected value stops the run.

1. **Parse.** Read `TEST_DATABASE_URL` with `pg-connection-string`, the parser `pg` itself uses, so the check and the
   real pool read the URL the same way. Require exactly one host, a database name, and a port (default 5432).
   Refuse a list of hosts, a `hostaddr` parameter, or a `host` query parameter that disagrees with the URL host.
2. **Classify the host, before connecting.**

   | Host form | Accepted when |
   |---|---|
   | Unix socket (host starts with `/`) | Always: a socket file is on this machine |
   | Literal IP address | It is loopback: `127.0.0.0/8` or `::1`. An IPv4-mapped IPv6 address (`::ffff:127.0.0.1`) is converted to IPv4 first |
   | `localhost` | `dns.lookup(host, { all: true })` returns at least one address, and every address is loopback |
   | A name in `TEST_DB_ALLOWED_HOSTS` (default **empty**; the owner may add a Compose service name such as `postgres-test` when tests run inside Compose) | It resolves to at least one address, and every address is private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`) or loopback |
   | Anything else | Refused |

   A lookup error, an empty result, or a mix of accepted and other addresses is refused.

   `TEST_DB_ALLOWED_HOSTS` is validated before use: at most 5 entries, each a single DNS label (`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`, no dots, so no domain names, IP addresses or ports). A value that fails stops the run. So the setting cannot hold a public DNS name or an address. It can still name a host that resolves to a private address somewhere else (for example over a VPN); that is why rule 4 below, not the host check, is the safety boundary.
3. **Check the server, on the same connection.**

   | Value | Rule |
   |---|---|
   | `current_database()` | Equals the database name in the URL |
   | `inet_server_addr()` | `NULL` if and only if the URL is a Unix socket (PostgreSQL returns `NULL` for socket connections). For TCP: loopback or private (same ranges as above), after converting IPv4-mapped IPv6 |
   | `inet_server_port()` | Recorded in the error message, not compared |

   The address is checked by range, not compared for equality with the resolved host. With this repository's Docker
   Compose (the test service published as `5433:5432`, tests connecting to `localhost:5433`), the server sees its own
   container address (a private `172.x` address), not `127.0.0.1`, and port 5432, not 5433.
   Equality would refuse the normal setup or tempt people to loosen the check.
4. **The test cluster must not be the application's cluster (revision 12).** Roles live at cluster level: creating
   `kova_test_reset` or granting it changes every database on that cluster. So the comparison is by cluster, not by
   database. Read `system_identifier` from `pg_control_system()` on the test connection. Connect to the configured
   `DATABASE_URL` (as read by the global setup, before the per-test setup replaces it) and read its
   `system_identifier`. **Refuse if they are equal, whatever the database names.** Both database names go into the
   error message as a diagnostic only. A physical copy of a cluster keeps the original identifier, so it is refused
   too: a safe false positive. If `DATABASE_URL` is not set, or cannot be reached, stop: a difference that cannot be
   proven counts as a match (fail closed; changed at the step 1 review, 2026-12-18, which found the earlier
   "not set: skip" rule unsafe).
5. **The test cluster must be dedicated to tests (revision 12).** On the test connection, list
   `pg_database`. Refuse if it holds any database other than `kova_test`, `postgres`, `template0` and `template1`.
   A shared, staging or production cluster has other databases (at least the application's), so it fails here even
   if rule 4 had nothing to compare with.

Only after steps 1 to 5 pass does test setup create `kova_test_reset` and grant it. A failure at any step happens
before either statement runs.

**What the check proves, and what it does not.**

| Proves | Does not prove |
|---|---|
| The test database is on a different cluster from the application database (rule 4) and on a cluster that holds only the test database (rule 5), so the cluster-wide role cannot touch the application's cluster | That the server runs on this machine. Socket and loopback show the connection enters through this machine, but a loopback port forward or tunnel could lead elsewhere; a configured Compose name can resolve to a private address on another network |
| The connection is a Unix socket, a loopback address, or a host the owner configured, and every address it resolves to is loopback or private (rules 2 and 3) | That a private address belongs to Docker Compose |

The deployment-role checks in the table above (no `kova_owner` or `kova_app` in the cluster, connection role not a
deployment role) are a separate barrier. They do not prove locality either; they make sure a cluster set up for
staging or production is refused even if every other rule were somehow passed.

**The dedicated test cluster (revision 12, build step 1).** Checked: today `docker-compose.yml` has one `postgres`
service, and `backend/docker/init-test-db.sql` creates `kova_test` in that same cluster, next to `kova`. Rule 4
would refuse that. So step 1 changes the development setup, not application code:

| Item | Change |
|---|---|
| `docker-compose.yml` | New service `postgres-test`: `postgres:16-alpine`, published on `127.0.0.1:5433`, data on `tmpfs` (empty on every start; test setup runs the migrations anyway). Changed at the step 1 review: the tests connect as `kova`, an **ordinary** role (not a superuser, no CREATEDB) that owns `kova_test` and has CREATEROLE (to create the test-only reset role after the checks pass, and temporary roles in rolled-back test transactions). `backend/docker/init-test-cluster.sql` creates it, run once at container start by the bootstrap superuser `postgres`. The tests never connect as `postgres`, but the account is not locked (its password is in `docker-compose.yml`), so the port stays bound to `127.0.0.1` and the cluster holds only test data. Test setup refuses a superuser test connection. `init-test-db.sql` is removed |
| `backend/.env.example` | `TEST_DATABASE_URL=postgresql://kova:kova@localhost:5433/kova_test?schema=public` |
| The owner's machine | Update `.env` the same way and run `docker compose up -d`. The old `kova_test` database in the development volume is no longer used and can be dropped |
| Approved test suites | Unchanged; they run against the new cluster |

The staging-like privilege tests in S3 do not use the real role names: they create temporary roles with random
names, apply the same grants (`roles.sql` takes the two role names as `psql` variables, with `kova_owner` and
`kova_app` as defaults), and drop them afterwards. Both protections stay: the startup check catches a broken
deployment early; the role-based trigger is the backstop that still holds if a check is ever skipped.

So the backstop no longer trusts a naming convention: it needs a role that a correct staging or production cluster
does not have, and startup proves it is absent.

The test reset keeps working: it truncates every table in `kova_test` as a member of `kova_test_reset`. The
development reset (`npm run db:reset`) drops the whole schema instead of truncating, so it is not affected. A local
development database whose user is a superuser passes the backstop (superusers count as members of every role);
that is acceptable on a developer machine and impossible in staging and production because of the startup checks.
Development and test do not run the privilege startup check.

**The ledger sum is a service invariant, not a database one.** "The sum of a variant's deltas equals its `stock`"
is kept by the service (every stock change and its movement are written in the same transaction, section 7.3)
and checked by tests (S3). The database guarantees that ledger rows are never changed or removed, that each row's
direction matches its reason, and that `stock_after` is not negative; it does not compare the sum with `stock`.

Consequence: a user who made a ledger entry, and an order with a `SALE` entry, can no longer be deleted. That
matches today's rules (`orders.user_id` and `sellers.user_id` are already `RESTRICT`, and orders are never
deleted in normal operation). The existing test that deletes a whole order uses an order without `SALE` rows and
is unaffected. If account deletion is ever built, it must anonymise the user row instead of deleting it (section
13, risks).

### 4.2 Changed tables

| Table | Change | Why |
|---|---|---|
| `sellers` | Add `sku_prefix` text NOT NULL UNIQUE, CHECK `^[A-Z0-9]{2,6}$` (backfill `KV` for KOVA Studio) | SKUs stay unique across the marketplace (existing test), but each store owns its own prefix, so no store can take another store's SKUs |
| `sellers` | Add `business_type` (INDIVIDUAL, REGISTERED_BUSINESS), `business_reg_number` (nullable), `terms_accepted_at`, `submitted_at`, `reviewed_at`, `reviewed_by` → users, `status_reason` (reason for the latest reject, suspend or close), `resubmissions` int default 0 CHECK 0 to 3 | Application and review data |
| `seller_status` enum | Add `CLOSED` (D3) | Store closure |
| `products` | Add `submitted_at`, `reviewed_at`, `reviewed_by` → users | Review trail |
| `product_colors`, `product_sizes` | Add UNIQUE (`product_id`, `id`) | Target for composite foreign keys |
| `product_variants` | Replace the `color_id` and `size_id` foreign keys with composite keys (`product_id`, `color_id`) → `product_colors` (`product_id`, `id`) and the same for sizes, `ON DELETE SET NULL (color_id)` (PostgreSQL 15+ column list) | **Closes the gap in section 2:** the database refuses a variant that uses another product's colour or size |
| `product_images` | Same composite key for `color_id` | Same reason |
| `audit_events` | Add `seller_id` → sellers (set null), INDEX (`seller_id`, `created_at`); `user_id` may be NULL for operator-command actions, with the operator recorded in `meta` (section 6.6c) | Store activity view and admin filtering |
| `sessions` | **Only if D10 is approved:** add `reauthenticated_at` timestamptz (nullable) | Recent sign-in check (section 6.8) |
| `seller_orders` | Add `carrier` text | Shipping details |
| `order_events` | Add INDEX (`seller_order_id`, `created_at`) | Store order timelines |

### 4.3 Backfill, all inside the migration

0. **Preflight (D8).** (The D8 triggers are created in the same migration, after this check.) Before any backfill, the migration checks that no existing `sellers.user_id` belongs to an
   account with `role = 'ADMIN'`. If one does, it stops with the list of stores and accounts and changes nothing;
   the owner must move that store to a separate non-admin account first. (The seed's KOVA Studio is owned by
   `studio@kova.ng`, a customer account separate from the seed admin, so the seed passes.)
1. Create one OWNER member and one `seller_quota_guards` row for every existing store from `sellers.user_id`
   (the store rows already exist, so the store-first order holds), before the owner check trigger is created.
2. Set `sku_prefix` for existing stores:
   - A store with SKUs: the part of its SKUs before the first hyphen, if all its product and variant SKUs share it
     (`KV` for KOVA Studio). If they do not share one, the migration stops with the list.
   - A store with no SKUs (no products yet): a prefix generated from its slug by the rule in section 7.4
     (letters and digits of the slug, upper case, first 4; if taken, the first 3 plus a digit 2 to 9; if all are
     taken, the migration stops and asks for an explicit mapping). Deterministic: the same data always gives the
     same prefixes, processed in store id order.
   - Every prefix is checked against the reserved list (section 7.4) and against prefixes already assigned.
3. Write one `OPENING` inventory movement per variant with `stock > 0`, so the ledger adds up from day one.
4. Check before adding the composite keys that no existing variant or image points at another product's colour or
   size; the migration stops with a list if one does (none expected: the seed builds them per product).

`sellers.user_id` stays and still means the owner. The deferred owner check (4.1) makes the database refuse any
commit where the OWNER member and `sellers.user_id` disagree, or where a store has no owner. Owner transfer is not
in this stage.

### 4.4 Not changed

`orders`, `order_items`, `stock_reservations`, `coupon_redemptions`, `outbox_events`, `carts`, `cart_items`,
`wishlist_items`, `variant_available()`, the section 7a order money checks and their triggers.
