# Checkout and orders (Phase 2): design proposal

**Status: proposal for review (revision 3).** Revision 3 corrects four findings from the review of 2.1:
idempotency keys kept permanently (section 6), outbox claim-and-lease with sending outside any transaction
(section 2a), external uptime monitoring required (section 17), and orders created before the rows that reference
them (sections 1 and 2).

Earlier status line: proposal for review (revision 2.1: failed-event alerting, inspection and retry; duplicate-email limits). No code written, no migration generated or applied.**
Prepared 2026-12-12 after Phase 1 acceptance (commit `7beee8e`, 140 tests). Revision 2 adds the owner's preliminary
answers (section 16), a transactional outbox for email (section 2a), transaction boundaries, cleanup-job
coordination across instances, and inline addresses with consent.

Settled by the project owner before this proposal:

| Decision | Outcome |
|---|---|
| Money column size | `BIGINT` for every money value in kobo across orders and payments (audit in section 11) |
| Stock hold | 30 minutes. Expiry is enforced inside every stock check, not only by a cleanup job |
| Store owners buying their own products | Allowed and flagged; excluded from qualifying sales, rankings, rewards and promotions |

Out of scope for Phase 2: taking payment, refunds, payouts, commission maths, seller fulfilment screens.
Orders created in Phase 2 stay **awaiting payment** until the payments phase confirms them. No payment is faked.

---

## 1. Checkout at a glance

```
Customer bag (Phase 1, preview)
      │  POST /api/v1/checkout   Idempotency-Key: <uuid>   { addressId, expectedTotal }
      ▼
ONE database transaction
  CHECK PHASE (locks taken, nothing written except the idempotency claim)
   1. idempotency key: claim it, or return the original order
   2. lock the customer's bag row
   3. rebuild the bag from live data; refuse if anything needs attention
   4. lock coupon row (if any); count live uses; refuse if none left
   5. lock variant rows (sorted by id); compute available; refuse if short
  WRITE PHASE (every check passed; parents before children)
   6. insert order → store orders → order items → first timeline event
   7. insert stock reservations      (order_id now exists)
   8. insert coupon redemption       (order_id now exists)
   9. optional address-book save; remove ordered lines from the bag
  10. insert outbox event "order.created" (the email request, not the email)
  11. link the idempotency row to the order
COMMIT
      │
      ▼
outbox worker (claim, commit, send outside any transaction, record result): "order received, awaiting payment" email
```

Locks are taken in the check phase, so every check reads values that can't change before commit. Rows are written
only in the write phase, parents first, so every foreign key points at a row that already exists in the same
transaction. If any step fails, the whole transaction rolls back: no order, no stock held, no coupon use, no outbox
event, bag unchanged. Database work is all-or-nothing; work outside the database (email) is driven from the committed outbox
row, never done inside the transaction (section 2a).

## 2. Transaction flow in detail

Isolation level: **READ COMMITTED** with explicit row locks (`SELECT ... FOR UPDATE`). Serializable isolation is
not needed because every contested value (bag, coupon uses, variant stock) is read under a lock.

Settings inside the transaction: `SET LOCAL lock_timeout = '5s'`, `SET LOCAL statement_timeout = '15s'`.

**Lock order (always the same, which prevents deadlocks between checkouts):**

1. `idempotency_keys` row (unique index insert)
2. `carts` row of this customer
3. `coupons` row, if a coupon is applied
4. `product_variants` rows, **sorted by variant id**

| Step | What happens | Refuses with |
|---|---|---|
| 0. Request checks | Body strict (Zod). `Idempotency-Key` header is a UUID. Either `addressId` (must belong to the customer, 404 otherwise) or an inline `address` validated by the same schema as the address book | 422, 404 |
| **Check phase** | | |
| 1. Idempotency | `INSERT ... ON CONFLICT DO NOTHING` (section 6). On conflict: return the original order, or refuse a different body | original order (200), 422 `IDEMPOTENCY_KEY_REUSED` |
| 2. Lock bag | `SELECT ... FROM carts WHERE user_id = $1 FOR UPDATE` | 422 `BAG_EMPTY` |
| 3. Revalidate | Same code as `GET /bag` (one function, so preview and checkout can't drift): every line must be `ok` (no sold-out, unavailable, short stock or unacknowledged price change); delivery method valid for the address (zone, and states for same-day Lagos); address country matches the bag destination | 409 `BAG_NEEDS_ATTENTION` (with the fresh bag), 409 `DESTINATION_CHANGED`, 422 `DELIVERY_METHOD_UNAVAILABLE` |
| 3b. Total guard | Server computes the total. If it differs from `expectedTotal` (the amount the customer saw), refuse. `expectedTotal` is only compared, never used | 409 `TOTAL_CHANGED` (with the full updated breakdown) |
| 4. Coupon check | Lock coupon row (`FOR UPDATE`), recount live uses (section 5). Nothing inserted yet | 409 `COUPON_EXHAUSTED`, `COUPON_ALREADY_USED`, other coupon codes |
| 5. Stock check | Lock variant rows in id order (`FOR UPDATE`), compute available for each line (section 4). Nothing inserted yet | 409 `OUT_OF_STOCK` (with the fresh bag) |
| **Write phase** | | |
| 6. Order | Insert `orders` (gets its id), then `seller_orders`, then `order_items`, then the first `order_events` row | constraint errors = 500 (bug, logged) |
| 7. Stock holds | Insert `stock_reservations` rows referencing the new order (FK satisfied) | |
| 8. Coupon use | Insert the `RESERVED` `coupon_redemptions` row referencing the new order (FK satisfied) | |
| 9. Bag and address | Only if the customer ticked "save this address": insert it into `addresses`. Delete the ordered lines and clear the bag's coupon | |
| 10. Outbox | Insert `outbox_events` row `order.created` with the order id | |
| 11. Link key | Set `idempotency_keys.order_id` and `response_status = 201` | |

Why the write phase can't fail on availability: the coupon row and every variant row are locked in steps 4 and 5
and stay locked until commit, so no other checkout can take the stock or the coupon use in between. The counts
computed in the check phase are still true when the rows are inserted.

**Retries.** Deadlock (`40P01`), serialization failure (`40001`) or lock timeout (`55P03`) roll the transaction back.
The server retries the whole transaction up to 3 times with 50 to 200 ms random waits, then answers
503 `CHECKOUT_BUSY` with `Retry-After: 2`. Retrying is safe because nothing from a rolled-back attempt survives.

## 2a. Transaction boundaries and post-commit work

| Inside the checkout transaction (all or nothing) | Outside it |
|---|---|
| Idempotency claim and link to the order | Rate-limit counter in Redis (checked before the transaction; not refunded on failure, by design) |
| Bag lock, revalidation, removal of ordered lines | Email delivery: claim, send and result are three separate steps (below) |
| Coupon redemption reservation | Logging |
| Stock reservations | |
| Order, store orders, items, timeline event | |
| Optional address-book save | |
| Outbox event row | |

**Transactional outbox.** A new table `outbox_events` (schema in section 11). Checkout, cancellation and hold expiry
each insert their event in the same transaction as the change it describes. So an email request exists **if and
only if** the order change committed: no email for a rolled-back order, no lost email for a committed one.

**Outbox worker: claim, lease, send, record.** No database transaction or row lock is ever held while talking to the
email provider.

| Step | Transaction | What happens |
|---|---|---|
| 1. Claim | short transaction A | Pick due events and lease them to this worker, then **commit** (SQL below). `attempts` goes up at claim time, so an event that crashes the worker every time still reaches `FAILED` instead of looping forever |
| 2. Send | **none** | Call the email provider with a 30-second timeout. No database connection is held during the call |
| 3a. Success | short transaction B | `UPDATE ... SET status = 'SENT', sent_at = now(), lease_owner = NULL, lease_until = NULL WHERE id = $id AND lease_owner = $me AND status = 'SENDING'` |
| 3b. Failure | short transaction B | Same guard; `status = 'PENDING'` with `next_attempt_at` backed off (1 min, 5 min, 30 min, 2 h, 6 h), or `FAILED` when `attempts >= 8`; `last_error` stored; lease cleared |

```sql
-- step 1: claim (transaction A, then COMMIT)
UPDATE outbox_events
SET status = 'SENDING', lease_owner = $me, lease_until = now() + interval '2 minutes', attempts = attempts + 1
WHERE id IN (
  SELECT id FROM outbox_events
  WHERE (status = 'PENDING' AND next_attempt_at <= now())
     OR (status = 'SENDING' AND lease_until < now())          -- recovery: lease of a crashed worker ran out
  ORDER BY next_attempt_at
  FOR UPDATE SKIP LOCKED
  LIMIT 20
)
RETURNING *;
```

- **Lease length (2 minutes) is longer than the send timeout (30 seconds) plus margin**, so a live worker always
  finishes before its lease can be taken over.
- **Crashed worker:** its events stay `SENDING` until `lease_until` passes, then the next claim picks them up.
  Nothing needs to notice the crash.
- **Fencing:** step 3 only updates the row if this worker still owns the lease (`lease_owner = $me AND status =
  'SENDING'`). If a very slow worker lost its lease and another worker took the event, the slow worker's update
  matches no row, is logged as `outbox.lease_lost`, and changes nothing.
- `$me` is a random id created when the process starts.
- Several API instances can run the worker at once: `SKIP LOCKED` in the claim stops two of them claiming the same
  event, and the lease stops anyone re-claiming it while it's being sent. No advisory lock is needed.

**When an event fails for good (alert, inspect, retry):**

| Need | Phase 2 (before the admin screens exist) | Admin phase |
|---|---|---|
| Alert | **Primary: an external uptime monitor** polls `GET /health/ops` and alerts through its own channel (section 17). Also: the worker logs `outbox.failed` at error level with event id, type and order number, and writes an `audit_events` row. Secondary only: a daily email to `OWNER_ALERT_EMAIL` while any events are `FAILED` (it may fail for the same reason) | Dashboard badge with the failed count |
| Inspect | `npm run outbox:list -- --status FAILED` prints id, type, order number, attempts, last error, created time | Admin list with filters and the full payload |
| Retry | `npm run outbox:retry -- <eventId>` or `-- --all-failed` resets `FAILED` rows to `PENDING`, `attempts = 0`, due now, lease cleared; the action is written to `audit_events` | Retry button per event and in bulk |
| Discard | Not offered: failed events are kept as a record | Admin can mark one "resolved manually" with a note |

If mail delivery itself is down, the daily alert email may fail too. That's why the external monitor is the primary
alert: it runs outside KOVA and doesn't use KOVA's email.

**Duplicate emails: what can and can't be prevented.**

- Two workers can never send the same event at the same time: the claim uses `SKIP LOCKED` and the lease keeps the
  event away from other workers while it's being sent.
- That does **not** close the crash window. The mail server can accept a message and the process can die before
  `SENT` is committed; when the lease runs out the event is claimed again and sent again. No database technique removes this
  window, because the mail server is outside the database.
- What reduces it: (1) the event id is sent as the message's `Message-ID` header; (2) if the production email
  provider supports idempotency keys (several transactional providers accept an idempotency header on their send
  API), the event id is passed as that key, and the provider drops the repeat. The provider is chosen in the
  deployment phase; this requirement goes on its checklist.
- Remaining risk without provider support: an occasional duplicate "order received" email after a crash. Accepted
  as the lesser harm than a missing order email.

The same outbox carries later side effects (seller "new order" notices, payment confirmations), so none of them is
ever sent from inside a transaction.

## 3. Rules the bag already enforces, reused at checkout

The Phase 1 bag function becomes the single source of truth for prices, statuses, groups, discount shares,
delivery and VAT. Checkout calls it inside the transaction (with the locks held) and copies its numbers into the
order. A bag line counts only if its status is `ok`; checkout never "fixes" a bag silently.

## 4. Stock reservations

### Model

`product_variants.stock` keeps meaning **units on hand, not yet sold**. Holds live in a new table:

```
stock_reservations
  id, variant_id → product_variants, order_id → orders, quantity (1..10),
  status  ACTIVE | CONSUMED | RELEASED,
  expires_at, created_at, released_at, release_reason
  partial index (variant_id) WHERE status = 'ACTIVE'
```

**Available to sell** = `stock − sum(quantity of ACTIVE reservations with expires_at > now())`.

The `expires_at > now()` condition is in the formula itself. An expired hold stops counting the moment it expires,
whether or not the cleanup job has run (the owner's requirement). Cleanup only tidies statuses.

### Why a reservation table instead of subtracting stock at checkout

Subtracting stock at checkout and adding it back on expiry means expired holds keep stock hidden until a job runs.
With the table, expiry is a condition in every query, so there is nothing to undo. It also records which order holds
which units, which cancellation and the admin need.

### Concurrency: two customers, one unit left

Both checkouts lock the variant row with `SELECT ... FOR UPDATE`. The second waits for the first to commit.

```
T1  lock variant X                    T2  lock variant X  (waits)
T1  available = 1 − 0 = 1 ✓
T1  insert order, then reservation (1 unit)
T1  COMMIT                            T2  (lock acquired) available = 1 − 1 = 0 ✗
                                      T2  ROLLBACK → 409 OUT_OF_STOCK
```

The available count is computed **after** the lock is taken, so it always includes the other checkout's committed
hold. Multi-store bags lock several variants; sorting by id means two checkouts never wait on each other in a
circle.

### What uses "available"

One SQL function shared by the catalogue (public stock, capped at 10), the bag (line statuses), and checkout. This
changes Phase 1 code in one place: the bag and catalogue read `available` instead of raw `stock`. Their tests stay
and gain cases for held stock.

### On payment (payments phase; built and tested now as a service function, not exposed)

`confirmOrderPaid(orderId)` in one transaction: lock the order and its variants in id order, then for each
reservation set `stock = stock − quantity` (the `stock >= 0` check is the backstop), mark the reservation
`CONSUMED`, confirm the coupon redemption, and move the order to `PAID` and store orders to `TO_FULFIL`.
If a hold had already expired and the units were sold to someone else, the function reports it; the payments phase
decides between re-holding and refunding (see open question Q5).

## 5. Coupon reservation

`coupon_redemptions` already exists (`RESERVED`, `CONFIRMED`, `RELEASED`; one per order). Changes: add
`expires_at` (= the order's hold expiry) and widen `discount_kobo` to `BIGINT`.

**Live uses** = `CONFIRMED` + (`RESERVED` where `expires_at > now()`). The same expiry rule as stock, for the same
reason.

At checkout, with the coupon row locked (`SELECT ... FROM coupons WHERE id = $1 FOR UPDATE`):

1. Recheck active, dates, minimum spend, store scope (as the bag does).
2. Count live uses overall (against `max_uses`) and for this customer (against `max_uses_per_user`).
3. In the write phase, after the order row exists: insert a `RESERVED` redemption with the discount amount and
   `expires_at`. The coupon row stays locked until commit, so the count from step 2 still holds.

Two customers racing for the last use of a coupon queue on the coupon row lock; the second recounts after the first
commits and gets `COUPON_EXHAUSTED`. One customer using a once-per-customer code in two checkouts at once is caught
the same way. The lock is held for milliseconds, so a busy coupon slows checkouts slightly; it never double-counts.

The bag preview (Phase 1) switches to the same live-use count so the preview and checkout agree.

`coupons.used_count` becomes a confirmed-uses counter, increased only by `confirmOrderPaid`. Limits are always
checked against the redemption rows, never the counter.

The order snapshots the coupon's `funded_by` and `platform_share_bps`, so editing a coupon later can't change the
history of past orders. Payout maths stays in the payments phase.

## 6. Idempotency and duplicate orders

The storefront creates one UUID when the customer reaches the review step and sends it as `Idempotency-Key` on
every attempt for that checkout (double clicks, network retries, refresh).

**Checkout keys are kept permanently.** They are never expired or deleted, so the key on an order and the key in
`idempotency_keys` agree forever, and a retry at any time returns the original order. One row per order is small.

Inside the checkout transaction:

```sql
INSERT INTO idempotency_keys (user_id, scope, key, request_hash)
VALUES ($user, 'checkout', $key, $hash)
ON CONFLICT (user_id, scope, key) DO NOTHING
RETURNING id;
```

| Situation | Result |
|---|---|
| New key | Row claimed, checkout runs, row linked to the new order (`order_id`) before commit. 201 with the order |
| Same key, earlier attempt committed | Insert does nothing; read `order_id` from the row and return **that order as it is now** (current status), 200. Works a minute or a year later |
| Same key, earlier attempt still running | Postgres makes the second insert wait on the unique index until the first finishes, then the row above applies |
| Same key, earlier attempt failed (rolled back) | The claim was rolled back too, so this attempt runs fresh. Right behaviour: stock may be available now |
| Same key, different request body (hash differs) | 422 `IDEMPOTENCY_KEY_REUSED` |

There is no expiry to clash with `orders (user_id, idempotency_key)`: both live as long as the order. Returning the
order's current state (not a stored copy of the first response) means a retry after a cancellation shows it as
cancelled, which is the truth. Other scopes added later (for example payment start) may expire their keys; the
schema allows `expires_at` to be empty for checkout and set for those.

Second guard: `orders` keeps its unique `(user_id, idempotency_key)`, also permanent.

Third guard: checkout removes the ordered lines from the bag. A second checkout with a **new** key (a bug in the
client) finds an empty bag and gets 422 `BAG_EMPTY` instead of creating a second order.

`request_hash` = SHA-256 of the canonical request body (address id or inline address, `saveAddress`, `expectedTotal`).

## 7. Customer order and store orders

```
orders (what the customer bought, one payment)
├── seller_orders (one per store: what that store ships)
│   └── order_items (price snapshots)
├── stock_reservations
├── coupon_redemptions
└── order_events (timeline)
```

Per store group the numbers come straight from the bag calculation (Phase 1 rules, unchanged):

| `seller_orders` column | Value |
|---|---|
| `subtotal_kobo` | sum of that store's line totals |
| `discount_kobo` | that store's discount share (proportional for site-wide coupons, all of it for a store coupon) |
| `shipping_kobo` | that store's delivery (once per store, free at the threshold) |
| `vat_kobo` | VAT on `subtotal − discount` (+ delivery if `VAT_ON_DELIVERY`) |
| `total_kobo` | `subtotal − discount + shipping + vat` (CHECK constraint) |
| `commission_bps` | store's rate at the time of sale (snapshot) |
| `commission_kobo` | **NULL until the payments phase** (not finalised now, as agreed) |
| `is_self_purchase` | section 8 |

`orders` carries the sums. Database rules that keep the money consistent:

- `order_items`: `line_total = unit_price × quantity` (exists).
- `seller_orders`: `total = subtotal − discount + shipping + vat`, all amounts ≥ 0, `discount ≤ subtotal` (new).
- `orders`: `total = subtotal − discount + shipping + vat` (exists).
- **New deferred constraint trigger** (checked at commit): each order's subtotal, discount, shipping, VAT and total
  equal the sums of its store orders, and each store order's subtotal equals the sum of its items. A bug that
  writes mismatched totals fails the whole checkout instead of storing it.

Snapshots kept on the order so later edits don't rewrite history: product name, slug, SKU, colour, size, image,
unit price (items); delivery method code and name; VAT rate and VAT-on-delivery setting; coupon code, funding
source and platform share; full delivery address and contact email.

Order number: `KV-YYMMDD-XXXXXX` (6 random characters, no look-alike letters), unique; on the rare collision the
insert is retried inside a savepoint.

## 8. Self-purchases

At order creation, `seller_orders.is_self_purchase = (orders.user_id = sellers.user_id)`, decided inside the
transaction from current data.

| Effect | Where |
|---|---|
| Not added to `products.sales_count` when paid | `confirmOrderPaid` skips flagged store orders |
| Not in best-seller rankings or any sales-based promotion | they read `sales_count` |
| No seller rewards or promotional benefits | payments phase reads the flag |
| Listed for admin fraud review | partial index on `is_self_purchase = true`; admin list in the admin phase |
| Order is otherwise normal | the owner gets their item; stock and coupons work the same |

## 9. Order history and cancellation

| Endpoint | Rule |
|---|---|
| `GET /orders` | Signed-in customer's orders only, newest first, paginated |
| `GET /orders/:orderNumber` | Own orders only (404 otherwise); items, store groups, totals, address, timeline |
| `POST /orders/:orderNumber/cancel` | Allowed while `PENDING_PAYMENT`. Idempotent (cancelling twice returns the cancelled order) |
| `POST /orders/:orderNumber/reorder` | Puts the items back in the bag at **current** prices, within stock and the 10-unit limit; reports anything that couldn't be added |

Cancelling an unpaid order, in one transaction, with the order row locked:

1. Order → `CANCELLED` (`cancel_reason = 'customer'`), store orders → `CANCELLED`.
2. Its `ACTIVE` reservations → `RELEASED` (stock becomes available immediately).
3. Its `RESERVED` coupon redemption → `RELEASED` (the use is returned).
4. Timeline event and outbox event `order.cancelled` added.

Paid orders can't be cancelled by the customer in Phase 2 (409 `ORDER_ALREADY_PAID`); refunds and post-payment
cancellation arrive with payments.

Race between cancel and payment confirmation: both lock the order row first, so one wins cleanly. If payment
confirms first, cancel answers `ORDER_ALREADY_PAID`; if cancel wins, the payments phase sees a cancelled order and
refunds.

Status shown to the storefront (the frontend `OrderStatus` type gains `awaiting_payment` during integration):

| Database | Storefront |
|---|---|
| `PENDING_PAYMENT` | `awaiting_payment` |
| `PAID`, `PROCESSING` | `confirmed`, `processing` |
| `SHIPPED`, `DELIVERED` | `shipped`, `delivered` |
| `CANCELLED` (any reason), `REFUNDED` | `cancelled` |

## 10. Releasing expired holds

Correctness never depends on this job (section 4): expired holds stop counting immediately. The job tidies up.

- Runs inside the API process every 60 seconds, alongside the outbox worker (section 2a). No new infrastructure.
- **Coordination across several API instances** is done per order, in the shared Postgres. Each order is expired in
  its own short transaction that claims it first:

  ```sql
  SELECT id FROM orders
  WHERE status = 'PENDING_PAYMENT' AND reserved_until < now()
  ORDER BY reserved_until
  FOR UPDATE SKIP LOCKED
  LIMIT 1;
  ```

  Two instances running at the same moment each get a different order (or none); neither waits on the other, and no
  order is expired twice. A customer cancelling the same order holds its row lock, so the job skips it and the
  customer's action wins. Revision 2 also proposed an advisory lock; it is dropped, because a transaction-scoped
  advisory lock would have to stay open across the whole run, and the row claim above already guarantees one
  worker per order.
- Expiring an order, in that transaction: order and store orders → `CANCELLED` with
  `cancel_reason = 'payment_timeout'`, reservations → `RELEASED`, coupon redemption → `RELEASED`, timeline event,
  outbox event `order.expired`.
- Up to 100 orders per run; a crash part-way loses nothing (each order committed on its own, the rest picked up next
  minute).
- Reading an expired order (`GET /orders/...`) expires it on the spot using the same function, so the customer
  never sees an expired order shown as awaiting payment.
- Checkout idempotency keys are **not** cleaned up (section 6).

## 11. Schema changes and migration plan

Two migrations, so each can be reviewed and reversed on its own.

### `0004_money_bigint`: type changes only

The audit found every money column is 32-bit `integer` (limit ₦21,474,836.47). All move to `BIGINT`:

| Table | Columns |
|---|---|
| `product_variants` | `price_kobo`, `compare_at_kobo` |
| `products` | `min_price_kobo` |
| `cart_items` | `price_seen_kobo` |
| `shipping_rates` | `price_kobo`, `free_over_kobo` |
| `coupons` | `value` (kobo for FIXED; a whole percent for PERCENT, stays in range), `min_subtotal_kobo` |
| `coupon_redemptions` | `discount_kobo` |
| `orders` | `subtotal_kobo`, `discount_kobo`, `shipping_kobo`, `vat_kobo`, `total_kobo` |
| `seller_orders` | `subtotal_kobo`, `commission_kobo` |
| `order_items` | `unit_price_kobo`, `line_total_kobo` |
| `payments` | `amount_kobo` |

**Deliberate exceptions (stay `integer`) and why they're safe:** `*_bps` columns (basis points, at most 10,000),
`coupons.max_uses`, `max_uses_per_user`, `used_count`, `quantity` columns (at most 10), `sort_order`, `stock`,
`sales_count`, `review_count`, `helpful_count`. None hold money.

Unit prices move too, although no product costs ₦21 million: one type for every kobo value means
`price × quantity` and every sum can never overflow a column, and nobody has to remember which column is narrow.

`ALTER COLUMN ... TYPE bigint` rewrites the table. With the current data (13 products, no orders) this takes
milliseconds. Existing CHECK constraints keep working unchanged.

### `0005_checkout`: new structures

```sql
CREATE TYPE stock_reservation_status AS ENUM ('ACTIVE', 'CONSUMED', 'RELEASED');
CREATE TABLE stock_reservations (
  id uuid PRIMARY KEY, variant_id uuid NOT NULL REFERENCES product_variants ON DELETE RESTRICT,
  order_id uuid NOT NULL REFERENCES orders ON DELETE CASCADE,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  status stock_reservation_status NOT NULL DEFAULT 'ACTIVE',
  expires_at timestamptz NOT NULL, released_at timestamptz, release_reason text, created_at timestamptz NOT NULL,
  UNIQUE (order_id, variant_id)
);
CREATE INDEX stock_reservations_active_idx ON stock_reservations (variant_id) WHERE status = 'ACTIVE';

ALTER TABLE coupon_redemptions ADD COLUMN expires_at timestamptz;
ALTER TABLE coupon_redemptions ADD CONSTRAINT coupon_redemptions_order_fk FOREIGN KEY (order_id) REFERENCES orders ON DELETE RESTRICT;
-- stock_reservations.order_id and coupon_redemptions.order_id are immediate (not deferred) foreign keys:
-- checkout inserts the order first in the same transaction (section 2, write phase), so they are always satisfied.

-- idempotency: checkout keys are permanent and point at their order
ALTER TABLE idempotency_keys ALTER COLUMN expires_at DROP NOT NULL,
  ADD COLUMN order_id uuid REFERENCES orders ON DELETE RESTRICT;
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_checkout_permanent
  CHECK (scope <> 'checkout' OR expires_at IS NULL);

ALTER TABLE seller_orders ADD COLUMN discount_kobo bigint NOT NULL DEFAULT 0,
  ADD COLUMN shipping_kobo bigint NOT NULL DEFAULT 0, ADD COLUMN vat_kobo bigint NOT NULL DEFAULT 0,
  ADD COLUMN total_kobo bigint NOT NULL DEFAULT 0, ADD COLUMN commission_bps integer NOT NULL DEFAULT 0,
  ADD COLUMN is_self_purchase boolean NOT NULL DEFAULT false,
  ALTER COLUMN commission_kobo DROP NOT NULL;
ALTER TABLE seller_orders ADD CONSTRAINT seller_orders_total_consistent
  CHECK (total_kobo = subtotal_kobo - discount_kobo + shipping_kobo + vat_kobo),
  ADD CONSTRAINT seller_orders_amounts_valid CHECK (subtotal_kobo >= 0 AND discount_kobo BETWEEN 0 AND subtotal_kobo
    AND shipping_kobo >= 0 AND vat_kobo >= 0);
CREATE INDEX seller_orders_self_purchase_idx ON seller_orders (created_at) WHERE is_self_purchase;

ALTER TABLE orders ADD COLUMN cancel_reason text, ADD COLUMN vat_on_delivery boolean NOT NULL DEFAULT false,
  ADD COLUMN coupon_funded_by coupon_funding, ADD COLUMN coupon_platform_share_bps integer;
ALTER TABLE order_items ADD COLUMN color_hex text;

ALTER TABLE shipping_rates ADD COLUMN allowed_states text[];   -- NULL = everywhere in the zone; same-day = {'Lagos'}

CREATE TYPE outbox_status AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED');
CREATE TABLE outbox_events (
  id uuid PRIMARY KEY, type text NOT NULL, aggregate_id uuid NOT NULL, payload jsonb NOT NULL,
  status outbox_status NOT NULL DEFAULT 'PENDING', attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_owner text, lease_until timestamptz,
  last_error text, created_at timestamptz NOT NULL, sent_at timestamptz,
  CONSTRAINT outbox_lease_consistent CHECK ((status = 'SENDING') = (lease_owner IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX outbox_events_due_idx ON outbox_events (next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX outbox_events_lease_idx ON outbox_events (lease_until) WHERE status = 'SENDING';

-- hard ceiling backstop for the configurable unit-price cap (section 12)
ALTER TABLE product_variants ADD CONSTRAINT product_variants_price_ceiling CHECK (price_kobo <= 100000000000);

-- deferred constraint trigger: order totals = sums of store orders; store subtotal = sum of items
CREATE FUNCTION check_order_totals() ...;  CREATE CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED ...;
```

Plus a SQL function `variant_available(variant_id)` used by the catalogue, bag and checkout.

The seed sets `allowed_states = {'Lagos'}` on same-day delivery. Both migrations only add or widen; nothing is
dropped. The written reverse SQL goes in the migration notes, though production has no data yet.

## 12. Large numbers in JavaScript

- Drizzle `bigint(..., { mode: 'number' })`: Postgres sends `int8` as text; Drizzle turns it into a JS number.
- JS numbers are exact for whole numbers up to 9,007,199,254,740,991 kobo (about ₦90 trillion).
- Largest possible order: 50 lines × 10 units × the unit-price cap. The cap is a platform setting,
  `MAX_UNIT_PRICE_KOBO`, initially **₦50 million**, enforced wherever prices are set. A database CHECK at a fixed
  ceiling of ₦1 billion per unit backstops it; raising the setting never needs a migration below that ceiling.
  At the ceiling the largest order is ₦500 billion = 5 × 10¹³ kobo, still 180 times below the safe limit; at the
  initial cap it is ₦25 billion, 3,600 times below. All arithmetic stays exact integers.
- `sum()` of `bigint` columns returns `numeric` (text). Every aggregate is cast in SQL (`::bigint`) and read through
  one helper, `koboFromDb()`, that throws if a value is not a safe integer.
- `toNaira(kobo)` (`kobo / 100`) is only used to build responses. Any naira value coming in (`expectedTotal`,
  acknowledged prices) goes through `toKobo()` (`Math.round(naira × 100)`), exact for every amount below the
  safe limit.
- Tests include an order above ₦21.4 million and a bag at the per-unit cap.

## 13. Failure handling

| Failure | Outcome |
|---|---|
| Bag problem, price change, total mismatch | Rollback. 409 with the fresh bag so the storefront can show what changed |
| Last unit taken by someone else | Rollback. 409 `OUT_OF_STOCK` with the fresh bag |
| Coupon used up meanwhile | Rollback. 409 `COUPON_EXHAUSTED`; the bag shows the coupon as invalid |
| Deadlock, serialization failure, lock timeout | Automatic retry up to 3 times, then 503 `CHECKOUT_BUSY` with `Retry-After` |
| Database connection drops mid-checkout | Postgres rolls back. Client retries with the same key and gets a fresh attempt |
| Commit succeeded but the response never reached the browser | Client retries with the same key (any time later) and gets the same order, as it is now |
| Two tabs submit at once (same key) | One creates the order; the other waits, then receives the same order |
| Two tabs submit at once (different keys) | One creates the order; the other finds the bag empty: 422 `BAG_EMPTY` |
| Email fails after commit | Outbox retries with back-off; after 8 attempts marked `FAILED`, logged, audited, and reported by `/health/ops` to the external monitor |
| Server crashes right after checkout commit | Order and its outbox event are committed; a worker claims the event on its next run |
| Worker crashes while sending (event `SENDING`) | Lease runs out after 2 minutes; another claim picks it up. If the first send had reached the provider, the email arrives twice (at-least-once, accepted) |
| Email provider slow or hanging | 30-second timeout; no database transaction or lock is open meanwhile; counts as a failed attempt |
| Slow worker finishes after losing its lease | Its result update matches no row (fencing); logged as `outbox.lease_lost` |
| Events stuck (worker not running at all) | `/health/ops` reports the oldest pending age; external monitor alerts past 15 minutes |
| Cleanup job crashes mid-run | Each expired order committed on its own; the rest picked up next run. Correctness unaffected |
| Write-phase insert fails (bug) | Whole transaction rolls back, including the order row; nothing partial survives |
| Store suspended between bag and checkout | Line becomes `unavailable`; checkout refuses with the fresh bag |
| Address outside Lagos with same-day delivery | 422 `DELIVERY_METHOD_UNAVAILABLE` |
| Totals mismatch bug | Deferred trigger fails the commit: 500, logged, nothing stored |

## 14. API

| Method | Path | Body | Success |
|---|---|---|---|
| POST | `/checkout` | header `Idempotency-Key`; `{ addressId, expectedTotal }` or `{ address, saveAddress, expectedTotal }` | 201 order (or the saved response for a repeated key) |
| GET | `/orders` | `?page&pageSize` | 200 list |
| GET | `/orders/:orderNumber` | | 200 order |
| POST | `/orders/:orderNumber/cancel` | | 200 cancelled order |
| POST | `/orders/:orderNumber/reorder` | | 200 bag plus `notAdded[]` |

Everything else (items, prices, coupon, delivery method, destination) comes from the bag. The storefront's current
`CheckoutSubmissionPayload` sends items and payment fields. The API rejects those fields (strict body) instead of
quietly ignoring them, and the storefront switches to this smaller body during integration.

New address at checkout (owner answer Q7): the customer is asked whether to save it. `saveAddress: true` adds it to
the address book inside the checkout transaction; `false` stores it only on the order. Both paths use the address
book's validation schema, so the rules live in one place. `saveAddress` has no default: the storefront must send
the customer's choice.

Rate limits: `CHECKOUT` (exists, 10 per 10 minutes per account) on `/checkout`; `ACCOUNT_WRITE` on cancel and reorder.

Error codes: `BAG_EMPTY`, `BAG_NEEDS_ATTENTION`, `TOTAL_CHANGED`, `DESTINATION_CHANGED`, `DELIVERY_METHOD_UNAVAILABLE`,
`OUT_OF_STOCK`, all `COUPON_*` codes, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_KEY_REQUIRED`, `CHECKOUT_BUSY`,
`ORDER_NOT_FOUND`, `ORDER_ALREADY_PAID`.

## 15. Test plan

**Concurrency (real parallel requests against Postgres):**
- 10 customers check out the last unit at once: exactly 1 order, 9 `OUT_OF_STOCK`, stock never negative.
- 5 units, 8 customers wanting 1 each: exactly 5 orders.
- Two multi-store bags locking the same variants in opposite bag order: both finish, no deadlock error.
- 5 checkouts race for a coupon with `max_uses = 1`: exactly 1 redemption.
- One customer, once-per-customer code, two parallel checkouts: one succeeds.
- Same idempotency key sent 5 times at once: 1 order; one 201 and four 200 responses, all for the same order.
- Cancel and `confirmOrderPaid` at the same time: exactly one wins, state consistent.

**Write order and constraints:** checkout writes the order before its reservations and redemption (immediate FKs
never fail); a forced failure after the order insert (for example in the reservation insert) rolls back the order
too, leaving no order, store order, item, hold, redemption or outbox row; inserting a reservation for a missing
order is rejected by the database.

**Idempotency retention:** a key used a long time ago (created with an old timestamp) still returns the original
order and never creates a second one; a retry after the order was cancelled returns it as cancelled; a checkout key
row with `expires_at` set is rejected by the database; nothing deletes checkout keys.

**Expiry:** hold expired but not cleaned up: stock available to the catalogue, bag and checkout immediately;
expired coupon reservation stops counting; the cleanup job releases and cancels; two cleanup runs at the same
moment expire each order exactly once; job run twice changes nothing; `SKIP LOCKED` doesn't block a customer
request; a customer cancel racing the job leaves one consistent result; reading an expired order expires it.

**Outbox:** an event exists only when the order committed (rolled-back checkout leaves none); the claim commits
before sending (a test provider that waits checks that no transaction is open and the row is not locked during the
call); failed sends back off and retry; 8 failures mark `FAILED`, write an audit event and show in `/health/ops`;
a `SENDING` event whose lease ran out is claimed again (simulated crash); a worker that lost its lease can't mark the
event `SENT` (fencing); the same event sent twice after a crash carries the same `Message-ID`; two workers claiming
at once never get the same event; the retry script resets a failed event and it sends; cancel and expiry write
their events; the database rejects a `SENDING` row without a lease.

**Monitoring endpoint:** `/health/ops` returns 503 when failed events exist or the oldest due event is older than the
threshold, 200 otherwise; it refuses requests without the monitor token; `/health/ready` is unaffected (the load
balancer must not pull an instance because email is down).

**Money:** store orders sum to the order (and the deferred trigger rejects a forced mismatch); discount split and VAT
per store match the bag; an order above ₦21.4 million stores and reads back exactly; `koboFromDb` rejects an unsafe
value; `expectedTotal` mismatch refused.

**Rules:** bag issues block checkout; same-day delivery outside Lagos refused; address of another customer 404;
self-purchase flagged and skipped by `confirmOrderPaid` sales counting; snapshots survive product edits and
deletion; ordered lines leave the bag, others stay.

**Access:** every order endpoint requires sign-in; another customer's order 404 on read, cancel and reorder; no
store ids, commission or other customers' data in responses.

**Regression:** all 140 existing tests keep passing; bag and catalogue tests gain held-stock cases.

## 16. Owner decisions (preliminary, 2026-12-12; final approval pending the reviewer's read of this document)

| # | Question | Decision |
|---|---|---|
| Q1 | Remove ordered lines from the bag at checkout? | **Yes, only after the order is created.** Removal is a step inside the checkout transaction, so a failed checkout leaves the bag untouched |
| Q2 | Require `expectedTotal`? | **Yes.** A changed total is refused with 409 `TOTAL_CHANGED` and the full updated breakdown (the fresh bag) |
| Q3 | Unit price cap | **₦50 million initially, configurable by the platform** (`MAX_UNIT_PRICE_KOBO`), with a ₦1 billion database ceiling as backstop |
| Q4 | `commission_kobo` | **Left empty.** No commission is calculated until the commission model is approved; only the store's rate is recorded |
| Q5 | Payment after the hold expired | **Deferred to the payments phase, and a required entry condition for it**: payment integration can't start until this is designed and approved |
| Q6 | Cleanup job inside the API | **Yes, initially**, with distributed coordination in the shared database: each expired order claimed with `SKIP LOCKED` in its own transaction (section 10); outbox events claimed with leases (section 2a). Revision 3 drops the advisory lock |
| Q7 | New address at checkout | **Save to the address book only with the customer's consent** (`saveAddress`, no default). Otherwise kept on the order only |

## 17. Operational requirements (deployment checklist)

These are required before Phase 2 code runs anywhere customers can reach it.

| Requirement | Detail |
|---|---|
| **External uptime monitor (mandatory)** | A hosted monitor outside KOVA's servers (any uptime service) polls `GET /api/v1/health/ops` every minute and alerts through a channel that does not use KOVA's email: SMS, phone push, or a chat app. Owner chooses the service at deployment |
| What `/health/ops` reports | `outboxFailed` (count of `FAILED` events), `outboxOldestDueMinutes` (oldest `PENDING` or lease-expired `SENDING` event), `expiredHoldsWaiting` (unpaid orders past `reserved_until` not yet tidied). Answers **503** when `outboxFailed > 0` or `outboxOldestDueMinutes > 15`, else 200. Thresholds are settings |
| Who can call it | Requires header `X-Monitor-Token` matching `MONITOR_TOKEN` (counts are operational data, not public). Rate-limited by the `GLOBAL` policy |
| Separate from readiness | `/health/ready` stays as is for the load balancer (database and Redis only). Email trouble must not take instances out of service |
| Secondary signals | Error-level logs (`outbox.failed`, `outbox.lease_lost`), `audit_events` rows, the daily owner email. None of these is relied on to report an email outage |
| Email provider | Must support a send timeout; preferably idempotency keys (the event id is passed) to suppress duplicate sends |
