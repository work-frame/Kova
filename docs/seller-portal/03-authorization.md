# Seller portal design, part 03: Authorization model

Part of the seller portal API design, **revision 13, APPROVED by the owner 2026-12-18 (design only; each build step needs its own approval)**. Section 5.
Section numbers are shared by all parts, so a reference such as "section 6.3a" means the same section in every
file. The index, status and change history are in [`docs/seller-portal.md`](../seller-portal.md).

---

## 5. Authorization model

This is the part the reviewer asked to check first.

### 5.1 Principles

1. **The store comes from the session, never from the request.** Every seller route lives under `/api/v1/seller`
   and acts on "my store". No route takes a store id. The guard finds the store from the signed-in user's
   membership. A request cannot name another store.
2. **Every resource lookup is scoped to that store in SQL.** Products: `WHERE id = $1 AND seller_id = $store`.
   Variants, colours, sizes, images: joined to their product with `products.seller_id = $store`. Store orders:
   `WHERE seller_orders.seller_id = $store`. A row that exists but belongs to another store returns **404, the
   same as a missing row** (no 403), so ids cannot be probed. This is the rule customers already have for orders
   and addresses.
3. **Membership, role and store status are read from the database on every request**, like `users.role` today.
   Removing a member or suspending a store takes effect on the next request, not at token expiry.
4. **Writes check again under a lock.** Each write transaction locks the store row `FOR SHARE` and the caller's
   member row `FOR SHARE`, and re-checks status and role before writing. A suspension or member removal that
   commits after the guard ran but before the write cannot be bypassed: the suspension waits for the write
   transaction (FOR UPDATE against FOR SHARE), or the write sees the new status and refuses. `FOR SHARE` locks do
   **not** exclude each other, so they are not used to enforce store-wide limits; writes that consume a
   store-wide quota slot also lock the store's `seller_quota_guards` row `FOR UPDATE` (section 6.7a).
5. **The database refuses cross-store links** that the service should never create anyway: composite keys for
   colours, sizes and images (section 4.2); `inventory_movements.seller_id` must equal the variant's store,
   checked by a constraint trigger.
6. **Server-only fields are never accepted from sellers.** Zod schemas are strict (unknown keys refused, as
   everywhere today). Fields a seller can never send: `seller_id`, `status`, `commission_bps`, `approved_at`,
   `review_note`, `is_featured`, `is_trending`, `is_best_seller`, `rating_avg`, `review_count`, `sales_count`,
   `min_price_kobo`, `stock` (stock changes only through adjustments), any `*_at` time.
7. **Admins are not store members (D8, as recommended).** Admin routes live under `/api/v1/admin`, need
   `role = ADMIN`, and use their own limits. There is no "act as store" or impersonation in this stage. An admin
   who also sells must use a separate account. Enforced at every entry point, not only by a test:

   | Where | Rule | Answer |
   |---|---|---|
   | Seller application (5.4) | Refused when `users.role = 'ADMIN'` | 403 `ADMIN_ACCOUNT_NOT_ALLOWED` |
   | Invitation accept (6.2b) | Refused when the signed-in account is ADMIN | 403 `ADMIN_ACCOUNT_NOT_ALLOWED` |
   | `loadStoreContext` (5.2) | Refused when the account is ADMIN, **even if a membership row exists** | 403 `ADMIN_ACCOUNT_NOT_ALLOWED` |
   | Database | `seller_members_no_admin` locks the user row and refuses a member row for an ADMIN account; `users_admin_not_member` refuses promoting a member to ADMIN; both serialize on the user row lock (below, and 4.1) | error, the transaction is rolled back |
   | Migration | Preflight stops if an existing store owner is ADMIN (4.3 step 0) | migration stops, nothing changed |

   **Why the two database triggers are safe together.** Each trigger checks the other table, so without care, a
   membership insert and a promotion to ADMIN of the same user could run at the same time, each miss the other's
   uncommitted change, and both commit. The ordinary foreign-key lock does not prevent this: the member insert
   takes only `FOR KEY SHARE` on the user row, which does not conflict with the `UPDATE` of `role` (a non-key
   column). So both operations are serialized on **the same user row lock**:

   | Order of arrival | What happens |
   |---|---|
   | Membership insert first | Its trigger locks the user row `FOR UPDATE` and finds role CUSTOMER. A promotion arriving now must lock the same row for its `UPDATE`, so it waits until the membership transaction ends. Its trigger then runs with a fresh read (default READ COMMITTED isolation: each statement in the trigger takes a new snapshot), sees the committed member row and refuses. If the membership transaction rolled back instead, the promotion goes ahead |
   | Promotion first | The `UPDATE` holds the user row lock. The membership trigger's `SELECT ... FOR UPDATE` waits, then reads the committed role ADMIN and refuses. If the promotion rolled back, it reads CUSTOMER and the insert goes ahead |

   Lock order: the user row is always the **last** lock a membership write takes (the trigger runs at the insert,
   after the store, quota guard and invitation locks of 6.2b, or after the store insert of an application). A
   promotion locks only the user row. Neither waits for the other while holding something the other needs, so
   they cannot deadlock. Any future tool that changes roles must change only the `users` row in that transaction,
   or take its other locks after it.

   Required tests (S1): both orders of arrival, each with a test pause inside the first transaction before commit,
   and each also with the first transaction rolling back; plus `UPDATE OF user_id` on a member row to an ADMIN
   account.

   If the owner decides D8 differently, these rules are removed together; until then the design assumes the
   recommendation.

### 5.2 Request flow

```
requireAuth                 existing: token → active session → active user, role from DB
  → loadStoreContext        ADMIN account → 403 ADMIN_ACCOUNT_NOT_ALLOWED (D8), before any lookup
                            SELECT member + store WHERE member.user_id = auth.userId  (0 or 1 row)
                            none → 404 NO_STORE (or 403 for application routes, see 5.4)
                            sets res.locals.store = { sellerId, role, status }
  → requireStorePermission('products.write')
                            role allows it (5.3) and store status allows it (3.2), else 403 / 409
  → rate limit (per user)
  → handler                 every query uses res.locals.store.sellerId
     → write transaction    lock store FOR SHARE, member FOR SHARE, re-check, then lock target rows
```

Routes that do not pass through `loadStoreContext` (only the application routes and invitation accept) are listed
by name, and a test (S1) walks the Express router and fails if any other `/seller` route lacks the guard.

### 5.3 Roles and permissions

| Permission | OWNER | MANAGER | STAFF |
|---|---|---|---|
| `store.read`: store, products, inventory, orders | ✓ | ✓ | ✓ |
| `store.profile.write` | ✓ | ✓ | |
| `members.manage`: invite, change role, remove | ✓ | | |
| `products.write`: create, edit, images, variants, submit, archive | ✓ | ✓ | |
| `prices.write` | ✓ | ✓ | |
| `inventory.adjust` | ✓ | ✓ | ✓ |
| `orders.fulfil`: ship, mark delivered | ✓ | ✓ | ✓ |
| `activity.read`: store audit log | ✓ | ✓ | |
| `application.write`, `store.close` | ✓ | | |

The table lives in one file (`seller/permissions.ts`). A test (S2) calls every route with every role and compares
the result with this table.

Rules for members:

- The owner cannot be removed or demoted.
- Only the owner manages members.
- Members cannot change their own role.
- Removing a member ends nothing else (their customer account and sessions stay).

**Locking for a role change or removal.** In this stage only the owner manages members, but the rule is written for
any caller:

1. Lock the store row `FOR SHARE` (global order position 6).
2. Lock **both** member rows, the caller's and the target's, `FOR UPDATE` in one statement ordered by `user_id`:
   `SELECT ... FROM seller_members WHERE seller_id = $store AND user_id IN ($caller, $target) ORDER BY user_id FOR UPDATE`.
   Both rows use the same mode, so the ascending order is the only order (no "caller first" step). `FOR UPDATE`
   on the caller's own row is stronger than other writes need; it is used here because member changes are rare
   and it makes the order unambiguous.
3. After the locks, re-check: the caller's row still exists with a role that allows `members.manage`, the target
   row still exists in this store, the target is not the owner, and the store status allows member changes.
   Any failure: refuse (403, 404 or 422) without writing.
4. Change or delete the target row, write the audit row, commit. The deferred owner check runs at commit.

If the caller and target are the same user (changing your own role), the request is refused before step 1 (422).

### 5.3a Exactly one owner: what guarantees it

| Guarantee | By |
|---|---|
| At most one OWNER member per store | Partial unique index (database) |
| At least one OWNER member, and it is `sellers.user_id` | Deferred constraint trigger `seller_owner_check`, checked at commit (database). Fires on every store insert and every change of `sellers.user_id`, and on every insert, update and delete of a member (4.1) |
| Operations never try to break it | Service rules below; the database refuses the commit if one does |

How each operation keeps it:

| Operation | Effect on the owner |
|---|---|
| Application (creates store) | Inserts the store with `user_id` = applicant, then the OWNER member, in one transaction; the deferred check passes at commit |
| Migration backfill | Creates the OWNER member from `sellers.user_id` for every store before the trigger exists; the migration then checks every store once and stops if any fails |
| Invitation accept | Role comes from the invitation, which can never be OWNER (CHECK) |
| Change role | Refused to or from OWNER (service, 422); index and trigger as backstop |
| Remove member | Refused for the owner (service, 422); trigger as backstop |
| Store close, suspend, reject | Membership unchanged |
| Owner transfer | Not offered in this stage. When built, it changes `sellers.user_id` and both member rows in one transaction, which the deferred check allows |

Required tests: each operation above. Direct database attempts, each refused at commit: insert a store with no
owner member; insert a store whose only OWNER member is a different user; delete the owner member; add a second
OWNER; change `sellers.user_id` alone. One that must pass: insert the store, then its owner member, in the same
transaction, and commit. Inserting the member before its store is refused at once by the ordinary foreign key;
that order is not supported and not needed (the application and the migration always insert the store first).

Member UPDATE cases, each a direct database test:

| Change | Expected |
|---|---|
| Promote a second member to OWNER | Refused at once by the partial unique index (indexes are not deferrable) |
| Demote the owner to MANAGER, nothing else | Refused at commit: the store has no owner |
| Move the owner's membership row to another store (`seller_id` changed) | Refused at commit: the old store has no owner, and the new store has an OWNER member that is not its `sellers.user_id` (or two owners, refused at once) |
| Change a MANAGER to STAFF or back | Commits; the owner check passes |
| Owner transfer from A to B in one transaction: demote A to MANAGER, then promote B to OWNER, then set `sellers.user_id` to B | Commits. The order matters: B is promoted only after A is demoted, because the partial unique index is checked per statement; the deferred trigger only checks the end state |
| The same transfer without changing `sellers.user_id` | Refused at commit: the OWNER member is not `sellers.user_id` |

Owner transfer stays out of the API in this stage; the test only proves the database permits a correct
transfer and refuses incorrect ones.

### 5.4 Application routes

Applying works before any store exists, so these routes use `requireAuth` plus `requireVerifiedEmail` and check
two things themselves, in this order: the account is not ADMIN (403 `ADMIN_ACCOUNT_NOT_ALLOWED`, D8), and it has no
membership (a user who is already a member of any store gets 409 `ALREADY_IN_STORE`). Applications must also be
open (section 6.1a).

### 5.5 What a store can see

| Data | Visible to the store |
|---|---|
| Own products in every status, own variants, stock, units held, available | yes |
| Own store orders: items in that store order, its totals, its commission rate | yes |
| Buyer's delivery name, phone and address | by the D7 rule below |
| Buyer's email, user id, other stores' items or totals, order-level totals, coupon code, self-purchase flag | never |
| Other stores' anything | never (404) |
| Own audit log | owner and manager |

**Delivery details rule (D7, as recommended).** Redaction happens **when the API reads**, from the store order's
status and `seller_orders.delivered_at`; stored data is never changed by this rule (deleting stored addresses is a
separate data-retention question, not part of this stage).

| Store order status | What the store sees |
|---|---|
| `AWAITING_PAYMENT` | Name and city only (not yet paid: nothing to ship) |
| `TO_FULFIL`, `SHIPPED` | Full delivery name, phone and address |
| `DELIVERED`, and the read happens **before** `delivered_at + 30 days` (strictly earlier: at exactly 30 days the details are already hidden) | Full delivery name, phone and address |
| `DELIVERED`, at or after `delivered_at + 30 days` | Name and city only |
| `CANCELLED` | Name and city only, whatever happened before |

Time is the database's `clock_timestamp()` at the read, compared with `delivered_at` (both `timestamptz`). A
`DELIVERED` store order always has `delivered_at` (set in the same transaction as the status, section 6.5).
