# Checkout and orders (Phase 2): approved design

**Status: APPROVED DESIGN (revision 7), approved by the owner on 2026-12-12 after independent review. Amendment 7.1 proposed, awaiting approval (below).**

Design approval is not implementation approval, and it does not mean Phase 2 is built, complete or production-ready.

**Implementation status (2026-12-17).** This status block records progress only; it does not change the approval
status of revision 7 or of amendment 7.1.

| Step | What | Status |
|---|---|---|
| 1 | Migration `0004_money_bigint` (gate G6) | Implemented, reviewed, applied on the owner's machine (`9054fc8`) |
| 2 | Migration `0005_checkout` (database part of this design) | Implemented, reviewed, applied (`5e441cd`) |
| 3 | Checkout service and orders API (gates G2, G5) | Implemented, reviewed, applied (`6be1376`) |
| 4 | Outbox worker, `/health/ops`, outbox scripts (gates G3, G4) | Implemented, reviewed and approved (revision 11, 2026-12-17); applied on the owner's machine (`6cfcbcc`) |
| | Payment confirmation and its race test (gate G1) | Not started; comes with payments, last |

The SQL checks in section 18 were run on throwaway databases. Each step must still pass these mandatory gates:

| # | Gate | Must pass before |
|---|---|---|
| G1 | Payment confirmation (`confirmOrderPaid`) racing checkout on the same variants: no deadlock under the global lock order, no oversell, consistent stock and holds | Any payment functionality is introduced |
| G2 | Service-level concurrency tests through the real services: checkout races (last unit, coupon last use, same idempotency key), moves between orders, cancel versus expiry | Phase 2 is marked complete |
| G3 | HTTP and SMTP cancellation: the send timeout really aborts the request and closes the connection in the actual provider adapters; the retry reuses the idempotency key | The outbox sends real email |
| G4 | Outbox pause/resume and lease expiry against the actual worker: paused worker can't record a result, reclaimed event resent with the same idempotency key, attempt limit reached after repeated crashes | The outbox sends real email |
| G5 | Full checkout integration suite (section 15), plus all existing tests still passing | Phase 2 is marked complete |
| G6 | BIGINT migration and money conversion: every money column converted, constraints intact, ORM mapping in number mode, `koboFromDb` guard, serialization of large values, an order above ₦21.4 million round-trips exactly | Phase 2 is marked complete |

Phase 2 is complete only when G2, G5 and G6 pass (and G1, G3, G4 before the features they guard are switched on).
Production readiness also needs the section 17 checklist.

## Proposed amendment 7.1 (2026-12-12): awaiting approval

**Status: PROPOSED.** Not approved. Until it is, the approved revision 7 text below stands. Raised by the step 4 code
review. Amendments A1 and A2 correct the design text; A3 and A4 specify behaviour the design left open, and their code is in the approved step 4
code (revision 11, approved 2026-12-17); this amendment itself is still not approved. A1's code change is held until this amendment is approved.

**A1. Retry schedule (corrects section 2a step 3b and "Duplicate risks" item 2).** Revision 7 lists five waits
(1 min, 5 min, 30 min, 2 h, 6 h) with `OUTBOX_MAX_ATTEMPTS = 8`, and says retries finish "within about 9 hours". Eight
attempts need seven waits, and the five listed waits add up to 8 h 36 min, which only matches six attempts. The text
is inconsistent, so it is replaced with:

| Attempt | Wait after the previous attempt fails | Starts, counted from the moment attempt 1 fails |
|---|---|---|
| 1 | none (first try) | |
| 2 | 1 min | 1 min |
| 3 | 5 min | 6 min |
| 4 | 15 min | 21 min |
| 5 | 30 min | 51 min |
| 6 | 1 h | 1 h 51 min |
| 7 | 2 h | 3 h 51 min |
| 8 | 5 h | 8 h 51 min |

If attempt 8 fails, the event becomes `FAILED` and is not tried again. Times ignore how long each send takes (at most
the 30 s send timeout each).

Eight attempts are kept. The whole sequence takes about 8 h 51 min (plus send times), so "about 9 hours" stays true.
The 24-hour figure in "Duplicate risks" item 2 is an assumption about providers, not a guarantee: the chosen
provider's real idempotency window must be checked and recorded before launch, and only then relied on.
The approved step 4 code still uses the interim schedule (1 min, 5 min, 30 min, 2 h, then 6 h for attempts 5 to
7, about 20 h 36 min). On approval of A1, the worker, its tests, the README and PROJECT.md change together.

**A2. Duplicate delivery (corrects section 2a "Provider idempotency keys" and "Duplicate risks" item 3).** Delivery is
**at least once**. The sentence "The shared `Message-ID` lets most mail clients show them as one" is withdrawn: a
shared `Message-ID` is not a deduplication guarantee, and mail servers and clients may deliver and show both copies.
Duplicate suppression depends only on the provider honouring the idempotency key (the outbox event id); SMTP has no
such mechanism. What the design does guarantee is unchanged: claims are exclusive (`SKIP LOCKED`), and only the
current lease owner can record a result (fenced writes), so a late worker can never overwrite another worker's result.

**A3. Shutdown upper bound (specifies what section 2a left open).** Proposed, like the rest of 7.1. The approved step 4
code implements this behaviour (listed at the end of A3); approving that code did not approve A3.

*Outbox worker.* `stop()` is bounded: no new claims; up to 5 s for the batch in flight; then every event still in
progress is aborted (an event not yet sent is released with its attempt returned; a send in progress is recorded as a
failed attempt, reason `shutdown`); then at most 2 s more for those writes, after which it returns anyway and logs
`outbox.stop_timeout` with the event ids (those events stay `SENDING` until their lease expires and are reclaimed,
the crash-recovery path). The helper that bounds each step removes its abort listener and timer as soon as it
settles, whichever of result, error, timeout or abort comes first.

*Rendering an email* is one read in a short read-only transaction with `statement_timeout`, on its own pool
connection. When the worker gives up (shutdown or the send timeout) it stops waiting at once and sends PostgreSQL a
cancel request for the running query. The connection goes back to the pool **only after a clean finish**: the query
ended and `COMMIT` or `ROLLBACK` succeeded, each within a 1 s cleanup limit. If the cancel fails, the query does not
end in time, or the rollback does not complete in time, the connection is **destroyed** (removed from the pool, never
reused). PostgreSQL may then keep the server-side query waiting until it can run or `statement_timeout` ends it.

*API process.* On SIGTERM or SIGINT the HTTP server stops accepting connections at once and closes idle keep-alive
connections. In parallel: running requests drain for up to 6 s (connections still open are then cut, and up to 1 s
more is given for their handlers to finish, because cutting a connection does not stop a handler that is still using
the database), and background work stops (expiry job, outbox worker and owner-alert check, up to 7 s). Database and
Redis close only after both, with their own 2 s limit. The process exits within about 9 s even when requests or the
database are stuck, with a forced exit at 10 s as a last resort.

*Implemented by (approved step 4 code; A3 itself still proposed):* `src/modules/outbox/worker.ts` (`stop`, `bounded`, per-event abort),
`src/modules/outbox/messages.ts` (`readOrder`, `renderEvent`), `src/modules/outbox/index.ts` (`stopOutbox`),
`src/modules/outbox/ops.ts` (`createOwnerAlertScheduler.stop`), `src/shared/shutdown.ts` (`trackRequests`,
`createShutdown`), `src/server.ts`.

**A4. Daily owner alert (specifies section 2a "When an event fails for good").** The "sent today" marker is written
only after the provider accepts the alert. A short reservation (send timeout + 30 s) stops two instances sending at
once; it is removed after every attempt and expires by itself if the process dies. A failed alert therefore never
suppresses the next attempt (every 10 minutes).

Revision history: revision 7 added the two-session test of opposite-direction moves between orders that the review
of revision 6 asked for (section 18), and updated section 7a and the test plan with what it showed. No design change was needed in revision 7: the prescribed lock order held, and the deliberately wrong order deadlocked
safely.

Revision 6 corrected three blocking findings from the review of
revision 5, each reproduced on PostgreSQL 16 before fixing and re-tested after (section 18):

1. **Stale prices and status:** checkout now identifies rows from the bag, locks the delivery rate, stores, products
   and variants, and only then builds the final bag from current values (section 2). Store and product status are
   protected with `FOR SHARE` locks. A global lock order covers checkout, payment confirmation, cancellation and admin
   edits.
2. **Write skew in the totals check:** the trigger dispatcher locks the affected order rows (`FOR NO KEY UPDATE`,
   lowest id first) before checking, so concurrent edits to one order's store orders are checked one after another
   (section 7a).
3. **Expiry clock:** `now()` is the transaction start time, so a checkout that waited on a lock could count a hold that
   had already expired. Expiry is now compared with a `clock_timestamp()` cutoff read after the last lock (sections
   2, 4, 5).

Revision 5 corrected the review of revision 4: lock clauses written
in the manual's order (`LIMIT` before `FOR UPDATE SKIP LOCKED`; PostgreSQL 16 accepts both, see section 18), outbox
guarantees stated honestly (claims are exclusive, sends are at least once; real request cancellation; provider
idempotency keys required), overdue monitoring that ignores scheduled retries, and the full trigger dispatcher and
`CREATE CONSTRAINT TRIGGER` statements. Running the revision 4 SQL on PostgreSQL 16 also found a bug in
`check_order_money` (a row compared with a multi-column subquery); it is fixed and every SQL example in this
document has now been executed (section 18).

Revision 4 corrected the review of revision 3: outbox batch size and
concurrency bounded so leases can't run out mid-batch, events abandoned by crashing workers reach `FAILED` at the
attempt limit, a stricter lease constraint, stalled hold cleanup raises the external alert, and the deferred
totals trigger is fully specified (section 7a).

Revision 3 corrected four findings from the review of 2.1:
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

## Amendment 7.2 (2026-12-18): step 4 follow-up fixes, APPROVED 2026-12-19

**Status: APPROVED** by the reviewer on 2026-12-19 (three fix commits, after two review rounds). Raised by a Claude
Code review of the approved step 4 code (commit `6cfcbcc`); the owner asked for the four findings to be fixed as a
separate reviewed patch. Where the revision 7 text above and below differs, this amendment describes the current
behaviour.

**B1. Second lease check, right before the provider call (section 2a "Concurrency model" and "Paused worker").**
The worker checked the lease (at least send timeout + 10 s left) only before rendering. Rendering can itself take up
to the send timeout, so an event could pass the check, spend most of its lease rendering, and still be sending when
the lease ran out, letting another worker reclaim and send it too. Now the same check runs twice: before rendering,
and again after rendering, immediately before the provider call. Either failing releases the event unsent with its
attempt given back (or, if the lease is already gone, logs `outbox.lease_lost` with step `pre_send_check` and does
nothing). The remaining window is a pause between the second check and the provider call or during the call, which
the guarantee table already lists; delivery stays at least once.

**B2. A send cut short by shutdown never ends the event FAILED (A3 "Outbox worker").** A send interrupted by
`stop()` was recorded as a failed attempt; on the final attempt that made the event `FAILED`, with an audit row, a
`/health/ops` alert and an owner email, because of a routine restart. Now an interrupted send on the final attempt
gives the attempt back (`attempts - 1`, `PENDING`, due at once, `last_error = 'shutdown'`). Before the final attempt it
is recorded as before (a failed attempt with back-off). Provider failures and timeouts on the final attempt still end
`FAILED`.

**B3. Shutdown waits for background work before closing the database (A3 "API process").** `stopExpiryJob` only
cleared its timer, and nothing waited for tracked background writes (`audit`, `touchSession`), so `pool.end()` could
cut off a sweep transaction or an audit insert. Now:
- the expiry sweep checks a stop flag before each order, so a sweep in progress finishes the order it is on (one
  short transaction) and stops; `stopExpiryJob(5 s)` waits for that and reports if the limit passes; sweeps no longer
  overlap inside one process;
- before closing database and Redis, shutdown waits up to 1 s for tracked background writes
  (`closeAfterBackgroundWrites`), logs how many were still running if the limit passes, and closes anyway.
The overall bounds are unchanged (background stop within 7 s, close within 2 s, forced exit at 10 s).

**B4. No stale `order.created` email (section 2a, emails).** Emails are built from the order as it is at send time,
and events for one order are not delivered in order, so a delayed or retried `order.created` ("awaiting payment, we
hold your items for 30 minutes") could arrive after the order expired or was cancelled, even after the
`order.expired` email. Now `order.created` is sent only while the order is still awaiting payment: status
`PENDING_PAYMENT` and its hold not yet passed (the same rule the order pages use). Otherwise nothing is sent and the
event is recorded with a new terminal status **`SKIPPED`** (migration `0007_outbox_skipped`), with `skipped_at` and
`skipped_reason = 'order no longer awaiting payment'`, log `outbox.not_sent`. `sent_at` stays NULL: `SENT` always
means the provider accepted the email (revised at review: the first version recorded `SENT` with a note, which the
reviewer rejected). A CHECK keeps `SKIPPED` consistent (time and reason set exactly when `SKIPPED`, never `sent_at`).
The check runs twice: when the email is built, and again immediately before the last lease check and the provider
call (`stillWanted`, which reads the same order as rendering: the event's `aggregate_id`), because the order can be
cancelled or expire while the email is built. A change after that last
read is not caught; nothing can make an external send atomic with a database read. `outbox:list --status SKIPPED`
shows them with the reason; `outbox:retry` never resets them (only `FAILED`); `/health/ops` does not count them as
problems. The seller design's invitation email does not need `SKIPPED` and still uses its no-link notice.

*Implemented by (approved fix patch):* `drizzle/0007_outbox_skipped.sql`, `src/modules/outbox/worker.ts`
(`leaseCheck`, `recordFailure`, `recordSkipped`, hook `beforeProviderCall`), `src/modules/outbox/messages.ts`
(`renderEvent`, `stillWanted`, `readOrder`), `src/modules/outbox/ops.ts` (`listEvents`),
`src/modules/orders/expiry.service.ts` (`sweepExpiredOrders`, `startExpiryJob`, `stopExpiryJob`), `src/shared/shutdown.ts`
(`closeAfterBackgroundWrites`), `src/server.ts`. Tests: `tests/outbox.test.ts` (12 new, 2 changed),
`tests/shutdown-background.test.ts` (6).

## 1. Checkout at a glance

```
Customer bag (Phase 1, preview)
      │  POST /api/v1/checkout   Idempotency-Key: <uuid>   { addressId, expectedTotal }
      ▼
ONE database transaction
  CHECK PHASE (identify, lock, then decide; nothing written except the idempotency claim)
   1. idempotency key: claim it, or return the original order
   2. lock the customer's bag row; read only its line ids, coupon code, delivery choice
   3. lock coupon row (if any)
   4. lock the chosen delivery rate (share)
   5. lock stores (share) → products (share) → variants (update), each by id
      read cutoff = clock_timestamp()  (after the last lock)
   6. build the FINAL bag from the locked rows: prices, status, stock, coupon, delivery, VAT,
      totals; refuse if anything needs attention or the total differs from what the customer saw
  WRITE PHASE (every check passed; parents before children)
   7. insert order → store orders → order items → first timeline event
   8. insert stock reservations      (order_id now exists; expire at cutoff + 30 min)
   9. insert coupon redemption       (order_id now exists; same expiry)
  10. optional address-book save; remove ordered lines from the bag
  11. insert outbox event "order.created" (the email request, not the email)
  12. link the idempotency row to the order
COMMIT
      │
      ▼
outbox worker (claim, commit, send outside any transaction, record result): "order received, awaiting payment" email
```

Locks are taken before any decision, so every check reads values that can't change before commit. Rows are written
only in the write phase, parents first, so every foreign key points at a row that already exists in the same
transaction. If any step fails, the whole transaction rolls back: no order, no stock held, no coupon use, no outbox
event, bag unchanged. Database work is all-or-nothing; work outside the database (email) is driven from the committed outbox
row, never done inside the transaction (section 2a).

## 2. Transaction flow in detail

Isolation level: **READ COMMITTED** with explicit row locks. Every value a checkout depends on (bag lines, coupon
uses, store and product status, prices, stock, delivery rate) is read **after** the row it lives in is locked, so
no other transaction can change it before commit. Serializable isolation was considered and not chosen: it would
turn ordinary contention into serialization failures and retries without protecting anything the locks don't.

Settings inside the transaction: `SET LOCAL lock_timeout = '5s'`, `SET LOCAL statement_timeout = '15s'`.

**Expiry clock.** PostgreSQL's `now()` is the time the **transaction started** and doesn't move. A checkout that
waits 4 seconds for a lock would still see a hold that expired during the wait as active (reproduced in section 18).
So no expiry comparison uses `now()`. After the last lock is acquired, the checkout reads the wall clock once:

```sql
SELECT clock_timestamp() AS cutoff;   -- taken after every lock in step 5 is held
```

Every expiry test in this checkout (stock holds, coupon reservations) compares against that `cutoff`, and the new
hold and coupon reservation expire at `cutoff + 30 minutes`. Why a single cutoff after the locks is safe:

- **Nothing new can appear:** a hold on a variant can only be created by a transaction holding that variant's lock,
  and this checkout holds it; a coupon reservation needs the coupon row lock, also held.
- **Holds expiring after the cutoff** (during the milliseconds before commit) are still counted. That errs towards
  refusing a sale, never overselling.
- Read-only paths (catalogue, `GET /bag`) take no locks and run as short single statements; they use
  `statement_timestamp()`, which is the start of that statement.

### Global lock order

Every transaction that locks more than one of these takes them in this order, and within a table by ascending id.
That is what rules out deadlocks between checkouts, payment confirmation, cancellation, expiry and admin edits:

| # | Rows | Checkout | `confirmOrderPaid` | Cancel / expire | Admin and seller edits |
|---|---|---|---|---|---|
| 1 | `orders` (existing) | none (it creates a new order nobody else can see) | `FOR UPDATE` | `FOR UPDATE` | order money edits: `FOR UPDATE` first |
| 2 | `idempotency_keys` | claim (unique insert) | | | |
| 3 | `carts` | `FOR UPDATE` | | | |
| 4 | `coupons` | `FOR UPDATE` | `FOR UPDATE` (confirm use) | | `FOR UPDATE` |
| 5 | `shipping_rates` | `FOR SHARE` (chosen rate) | | | `FOR UPDATE` |
| 6 | `sellers` | `FOR SHARE` | | | suspend: `FOR UPDATE` |
| 7 | `products` | `FOR SHARE` | `FOR UPDATE` (`sales_count`) | | status, content: `FOR UPDATE` |
| 8 | `product_variants` | `FOR UPDATE` | `FOR UPDATE` (stock) | | price, stock: `FOR UPDATE` |

`FOR SHARE` lets any number of checkouts hold the same store and product at once (verified: a second checkout got
its share lock immediately), while a suspension, unpublish or price change waits for those checkouts to commit
(verified: an archive request waited 1.9 s until the checkout committed). The rare deadlock that ad-hoc code could
still cause by breaking this order is detected by PostgreSQL, rolled back and retried; it can't leave bad data.

| Step | What happens | Refuses with |
|---|---|---|
| 0. Request checks | Body strict (Zod). `Idempotency-Key` header is a UUID. Either `addressId` (must belong to the customer, 404 otherwise) or an inline `address` validated by the same schema as the address book | 422, 404 |
| **Check phase: identify, lock, then decide** | | |
| 1. Idempotency | `INSERT ... ON CONFLICT DO NOTHING` (section 6). On conflict: return the original order, or refuse a different body | original order (200), 422 `IDEMPOTENCY_KEY_REUSED` |
| 2. Lock bag, identify rows | `SELECT ... FROM carts WHERE user_id = $1 FOR UPDATE`, then read the bag's line list (variant ids, quantities), coupon code, delivery method and destination. **Only ids are used from this read; no price, status or total.** Every bag write also locks this row, so the line list can't change until commit | 422 `BAG_EMPTY` |
| 3. Lock coupon | If a coupon is applied: `SELECT ... FROM coupons WHERE code = $1 FOR UPDATE` | |
| 4. Lock delivery rate | `SELECT ... FROM shipping_rates WHERE code = $1 FOR SHARE` | |
| 5. Lock catalogue rows | Stores of the bag's products `FOR SHARE` (by id), then the products `FOR SHARE` (by id), then the variants `FOR UPDATE` (by id) | |
| 5b. Cutoff | `clock_timestamp()` read once (above) | |
| 6. Final bag | Rebuild the whole bag **now**, from the locked rows, with the Phase 1 bag function and the cutoff: current prices, product and store status, variant availability, store groups, discount shares, delivery, VAT, coupon validity and live-use count. This is the only bag the order is built from; the step 2 read is not reused | |
| 6a. Lines | Every line must be `ok` (no sold-out, unavailable, short stock or unacknowledged price change); delivery method valid for the address (zone, and states for same-day Lagos); address country matches the bag destination | 409 `BAG_NEEDS_ATTENTION` (with the fresh bag), 409 `OUT_OF_STOCK`, 409 `DESTINATION_CHANGED`, 422 `DELIVERY_METHOD_UNAVAILABLE` |
| 6b. Coupon | Still active and in date, minimum spend met, live uses (counted with the cutoff) below both limits | 409 `COUPON_EXHAUSTED`, `COUPON_ALREADY_USED`, other coupon codes |
| 6c. Total guard | The final bag's total must equal `expectedTotal` (the amount the customer saw). A price edited between the customer's last view and the locks shows up here. `expectedTotal` is only compared, never used | 409 `TOTAL_CHANGED` (with the full updated breakdown) |
| **Write phase** | | |
| 7. Order | Insert `orders` (gets its id; `reserved_until = cutoff + 30 min`), then `seller_orders`, then `order_items`, then the first `order_events` row, all from the step 6 bag | constraint errors = 500 (bug, logged) |
| 8. Stock holds | Insert `stock_reservations` rows referencing the new order, `expires_at = cutoff + 30 min` | |
| 9. Coupon use | Insert the `RESERVED` `coupon_redemptions` row referencing the new order, same `expires_at` | |
| 10. Bag and address | Only if the customer ticked "save this address": insert it into `addresses`. Delete the ordered lines and clear the bag's coupon | |
| 11. Outbox | Insert `outbox_events` row `order.created` with the order id | |
| 12. Link key | Set `idempotency_keys.order_id` and `response_status = 201` | |

Why the write phase can't fail on price, status or availability: every row those values come from is locked from step
2 to 5 and stays locked until commit; the decision is made in step 6, after all the locks. Rows are written only
afterwards, parents first, so every foreign key points at a row that already exists in the same transaction.

**Retries.** Deadlock (`40P01`), serialization failure (`40001`) or lock timeout (`55P03`) roll the transaction back.
These can also come from **COMMIT** itself, because the section 7a checks run at commit and take order locks; the
retry wrapper covers the commit too. The server retries the whole transaction up to 3 times with 50 to 200 ms random
waits, then answers 503 `CHECKOUT_BUSY` with `Retry-After: 2`. Retrying is safe because nothing from a rolled-back
attempt survives.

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

Settings (environment, with these defaults):

| Setting | Default | Meaning |
|---|---|---|
| `OUTBOX_BATCH_SIZE` | 5 | Events claimed per run |
| `OUTBOX_SEND_TIMEOUT_MS` | 30,000 | Hard timeout per provider call |
| `OUTBOX_LEASE_SECONDS` | 120 | Lease given at claim |
| `OUTBOX_MAX_ATTEMPTS` | 8 | Attempts (sends or abandoned leases) before `FAILED` |

**Concurrency model.** All events of a claimed batch are sent **at the same time** (`Promise.allSettled`), each with
its own timeout. One worker loop per process runs **one batch at a time**: it claims the next batch only after every
event of the current batch has been recorded. So:

- the longest a batch can take is one send timeout (30 s) plus the result writes, however many events it holds,
  because no send waits behind another;
- startup refuses settings where `OUTBOX_LEASE_SECONDS < 2 × send timeout in seconds + 30`, so the lease always
  covers the slowest possible send with room to record the result (defaults: 120 s lease, 30 s send);
- just before each send the worker checks the lease has at least `send timeout + 10 s` left; if not (process paused,
  clock jump), it doesn't send, and releases the event back to `PENDING` with the claim's attempt given back. This
  **reduces** the chance of a send outliving its lease; it can't rule it out (see "What the lease guarantees");
- a batch of 5 keeps parallel calls to the provider low; several API instances each run their own loop, so total
  parallelism is `instances × 5`.

| Step | Transaction | What happens |
|---|---|---|
| 1a. Abandoned at the limit | short transaction A | Expired `SENDING` events that already used every attempt become `FAILED` (SQL below), each logged and audited |
| 1b. Claim | same transaction A, then **commit** | Pick due events and lease them to this worker. `attempts` goes up at claim time |
| 2. Send | **none** | All events of the batch in parallel, each with the hard timeout. No database connection is held during the calls |
| 3a. Success | short transaction per event | `UPDATE ... SET status = 'SENT', sent_at = now(), lease_owner = NULL, lease_until = NULL WHERE id = $id AND lease_owner = $me AND status = 'SENDING'` |
| 3b. Failure | short transaction per event | Same guard; `status = 'PENDING'` with `next_attempt_at` backed off (1 min, 5 min, 30 min, 2 h, 6 h), or `FAILED` when `attempts >= OUTBOX_MAX_ATTEMPTS`; `last_error` stored; lease cleared |

```sql
-- transaction A
-- 1a. events abandoned by crashed workers that have no attempts left: fail them, never claim them again
UPDATE outbox_events
SET status = 'FAILED', lease_owner = NULL, lease_until = NULL,
    last_error = 'Abandoned: worker lease expired on the final attempt'
WHERE status = 'SENDING' AND lease_until < now() AND attempts >= $max
RETURNING id, type, aggregate_id;            -- each one is logged (outbox.failed) and written to audit_events

-- 1b. claim
UPDATE outbox_events
SET status = 'SENDING', lease_owner = $me, lease_until = now() + make_interval(secs => $lease), attempts = attempts + 1
WHERE id IN (
  SELECT id FROM outbox_events
  WHERE (status = 'PENDING' AND next_attempt_at <= now())
     OR (status = 'SENDING' AND lease_until < now() AND attempts < $max)   -- recovery, only with attempts left
  ORDER BY next_attempt_at
  LIMIT $batch
  FOR UPDATE SKIP LOCKED
)
RETURNING *;
COMMIT;
```

The claim transaction uses `now()`. It never waits for a lock (`SKIP LOCKED`), so `now()` is effectively the
current time; if it were slightly old, a lease would be reclaimed slightly **later**, never earlier.

Why crashes can't get past the limit: every claim adds 1 to `attempts`, whether the send then succeeds, fails, or
the worker dies. A `PENDING` event can't have `attempts >= max` (step 3b turns it `FAILED` at that point), and an
expired `SENDING` event at the limit is failed by 1a and excluded from 1b. So an event abandoned eight times by
crashing workers is `FAILED` on the next run, with the same logging, audit and `/health/ops` reporting as eight
provider failures.

- **Crashed worker with attempts left:** its events stay `SENDING` until `lease_until` passes, then the next claim
  picks them up. Nothing needs to notice the crash.
- **Fencing:** step 3 only updates the row if this worker still owns the lease (`lease_owner = $me AND status =
  'SENDING'`). If a worker lost its lease anyway, its update matches no row, is logged as `outbox.lease_lost`, and
  changes nothing.
- `$me` is a random id created when the process starts.
- Several API instances can run the worker at once: `SKIP LOCKED` in the claim stops two of them claiming the same
  event, and the lease stops anyone re-claiming it while the lease is live. No advisory lock is needed. This
  protects ownership in the database; it does not prevent two sends of one event (next paragraph).

**When an event fails for good (alert, inspect, retry):**

| Need | Phase 2 (before the admin screens exist) | Admin phase |
|---|---|---|
| Alert | **Primary: an external uptime monitor** polls `GET /health/ops` and alerts through its own channel (section 17). Also: the worker logs `outbox.failed` at error level with event id, type and order number, and writes an `audit_events` row. Secondary only: a daily email to `OWNER_ALERT_EMAIL` while any events are `FAILED` (it may fail for the same reason) | Dashboard badge with the failed count |
| Inspect | `npm run outbox:list -- --status FAILED` prints id, type, order number, attempts, last error, created time | Admin list with filters and the full payload |
| Retry | `npm run outbox:retry -- <eventId>` or `-- --all-failed` resets `FAILED` rows to `PENDING`, `attempts = 0`, due now, lease cleared; the action is written to `audit_events` | Retry button per event and in bulk |
| Discard | Not offered: failed events are kept as a record | Admin can mark one "resolved manually" with a note |

If mail delivery itself is down, the daily alert email may fail too. That's why the external monitor is the primary
alert: it runs outside KOVA and doesn't use KOVA's email.

**What the lease guarantees, and what it doesn't.** The lease decides which worker **owns** an event in the
database. It cannot control the outside world:

| Guaranteed | Not guaranteed |
|---|---|
| Two workers never **claim** the same event at the same time (`SKIP LOCKED`, verified in section 18) | That two workers never **send** the same event. A process can pass its pre-send lease check, then be paused (garbage collection, container freeze, laptop sleep in development) until after its lease expires. Another worker reclaims the event and sends it; the first resumes and sends too. Two overlapping sends of one event are possible |
| Only the current lease owner can record `SENT` or a failure (fencing, verified in section 18) | Fencing does not stop a send. It only stops a stale worker from writing a result to the database |
| An event is retried until it's `SENT` or `FAILED` | That it's sent exactly once. Delivery is **at least once** |

**Lease renewal (heartbeat): not used.** With every send capped at 30 seconds and leases at 120 seconds, a healthy
worker never needs one. A heartbeat would not close the pause window either: a paused process also stops
heartbeating, and when it resumes it may already be inside its send call. It would add moving parts without
changing the guarantee, so the design relies on the timeout below and the provider's idempotency key instead.

**The send timeout really stops the request.** Each provider call gets an `AbortController` whose `abort()` fires
after `OUTBOX_SEND_TIMEOUT_MS`:

- HTTP provider APIs: the controller's signal is passed to `fetch`, which closes the connection on abort. The
  request either never reached the provider, or reached it and its outcome is unknown.
- SMTP (development, Mailpit): the transport's connection, greeting and socket timeouts are all set below the send
  timeout, and on abort the worker destroys the transport's socket.
- An aborted call is recorded as a failure (`last_error = 'timeout'`) and retried after back-off. Because the
  outcome is unknown, **the retry uses the same idempotency key**, so if the first request did reach the provider,
  the provider drops the repeat.

**When a worker finds out it lost its lease** (its step 3 update matches no row): it logs `outbox.lease_lost` with
the event id at warning level and does nothing else. It doesn't retry, re-claim or "fix" the row; the current owner
is responsible for the event.

**Paused worker that resumes after its lease expired:**

- Paused **before** the pre-send check: on resume the check sees too little lease time left, releases the event (its
  attempt given back, using the same fencing guard), and doesn't send.
- Paused **between** the check and the provider call, or **during** the call: the send goes out. If another worker
  reclaimed the event in the meantime, both send. The provider's idempotency key is what suppresses the second.
- Either way, the stale worker can't record a result (fencing).

**Provider idempotency keys are a launch requirement.** Every send passes the outbox event id as the provider's
idempotency key (for providers with an idempotency header on their send API), and as the `Message-ID` header.
Choosing a provider without idempotency keys is allowed only as an explicit owner decision recorded in PROJECT.md,
accepting the duplicate risks below. Development uses Mailpit, which has no idempotency, so duplicates can be
observed in tests.

**Duplicate risks that remain even with all of the above:**

1. **No provider idempotency** (if the owner accepts such a provider): any crash or pause after the provider accepted
   a message produces a duplicate.
2. **Idempotency window ends:** providers remember keys for a limited time (commonly about 24 hours). Retries for one
   event finish within about 9 hours of back-off, so this only matters if an admin manually retries a long-`FAILED`
   event after the window. That retry can send again; the admin screen will warn about it.
3. **Beyond the provider:** the provider hands the message to the recipient's mail server; duplicates in that hop
   (rare) are outside KOVA's control. The shared `Message-ID` lets most mail clients show them as one.

None of these is a lost email. That is the accepted trade-off: an occasional duplicate "order received" email
rather than a missing one.

The same outbox carries later side effects (seller "new order" notices, payment confirmations), so none of them is
ever sent from inside a transaction.

## 3. Rules the bag already enforces, reused at checkout

The Phase 1 bag function becomes the single source of truth for prices, statuses, groups, discount shares,
delivery and VAT. Checkout calls it once, inside the transaction, **after** all the locks in section 2 are held,
and copies its numbers into the order. It takes the expiry cutoff as a parameter instead of reading the clock
itself. A bag line counts only if its status is `ok`; checkout never "fixes" a bag silently.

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

**Available to sell at time `t`** = `stock − sum(quantity of ACTIVE reservations with expires_at > t)`.

```sql
CREATE FUNCTION variant_available(p_variant uuid, p_at timestamptz) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT v.stock - coalesce((SELECT sum(r.quantity) FROM stock_reservations r
                             WHERE r.variant_id = v.id AND r.status = 'ACTIVE' AND r.expires_at > p_at), 0)
  FROM product_variants v WHERE v.id = p_variant
$$;
```

`t` is always passed in: the checkout's cutoff (section 2), or `statement_timestamp()` on read-only paths. It is
never `now()`, which is the transaction's start time and would count holds that expired while a checkout waited for
a lock (reproduced in section 18). An expired hold stops counting at its expiry time, whether or not the cleanup job
has run (the owner's requirement). Cleanup only tidies statuses.

### Why a reservation table instead of subtracting stock at checkout

Subtracting stock at checkout and adding it back on expiry means expired holds keep stock hidden until a job runs.
With the table, expiry is a condition in every query, so there is nothing to undo. It also records which order holds
which units, which cancellation and the admin need.

### Concurrency: two customers, one unit left

Both checkouts lock the variant row with `SELECT ... FOR UPDATE`. The second waits for the first to commit.

```
T1  lock variant X                    T2  lock variant X  (waits)
T1  cutoff = clock_timestamp()
T1  available(X, cutoff) = 1 − 0 = 1 ✓
T1  insert order, then reservation (1 unit)
T1  COMMIT                            T2  (lock acquired) cutoff = clock_timestamp()
                                      T2  available(X, cutoff) = 1 − 1 = 0 ✗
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

`confirmOrderPaid(orderId)` in one transaction, following the global lock order: lock the order, then its coupon
(if any), then its products (`sales_count`) and variants, each by id; then for each
reservation set `stock = stock − quantity` (the `stock >= 0` check is the backstop), mark the reservation
`CONSUMED`, confirm the coupon redemption, and move the order to `PAID` and store orders to `TO_FULFIL`.
If a hold had already expired and the units were sold to someone else, the function reports it; the payments phase
decides between re-holding and refunding (see open question Q5).

## 5. Coupon reservation

`coupon_redemptions` already exists (`RESERVED`, `CONFIRMED`, `RELEASED`; one per order). Changes: add
`expires_at` (= the order's hold expiry) and widen `discount_kobo` to `BIGINT`.

**Live uses at time `t`** = `CONFIRMED` + (`RESERVED` where `expires_at > t`), with `t` = the checkout's cutoff, read
after the coupon row lock and the other locks are held (never `now()`, for the reason in section 2; reproduced in
section 18).

At checkout, with the coupon row locked (`SELECT ... FROM coupons WHERE id = $1 FOR UPDATE`):

1. Recheck active, dates, minimum spend, store scope (as the bag does), in the final bag of step 6.
2. Count live uses at the cutoff, overall (against `max_uses`) and for this customer (against `max_uses_per_user`).
3. In the write phase, after the order row exists: insert a `RESERVED` redemption with the discount amount and
   `expires_at`. The coupon row stays locked until commit, so the count from step 2 still holds.

Two customers racing for the last use of a coupon queue on the coupon row lock; the second recounts after the first
commits and gets `COUPON_EXHAUSTED`. One customer using a once-per-customer code in two checkouts at once is caught
the same way. The lock is held for milliseconds, so a busy coupon slows checkouts slightly; it never double-counts.

The bag preview (Phase 1) switches to the same live-use count, at `statement_timestamp()`, so the preview and
checkout agree.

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

### 7a. Deferred consistency check (full specification)

One function checks one order completely. Constraint triggers on the three money tables call it at commit for every
order touched in the transaction. Row CHECK constraints cover each row on its own (section 11); this covers the
relationships between rows.

```sql
CREATE FUNCTION check_order_money(p_order uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE o orders%ROWTYPE; bad uuid;
        s_sub numeric; s_disc numeric; s_ship numeric; s_vat numeric; s_total numeric;
BEGIN
  SELECT * INTO o FROM orders WHERE id = p_order;
  IF NOT FOUND THEN RETURN; END IF;                 -- order deleted in this transaction: its children went with it

  -- 1. every order has at least one store order
  IF NOT EXISTS (SELECT 1 FROM seller_orders WHERE order_id = p_order) THEN
    RAISE EXCEPTION 'order % has no store orders', p_order USING ERRCODE = '23514';
  END IF;

  -- 2. order totals = sums of its store orders
  --    (sums read into variables first: Postgres can't compare a row with a multi-column subquery)
  SELECT sum(subtotal_kobo), sum(discount_kobo), sum(shipping_kobo), sum(vat_kobo), sum(total_kobo)
    INTO s_sub, s_disc, s_ship, s_vat, s_total
    FROM seller_orders WHERE order_id = p_order;
  IF (o.subtotal_kobo, o.discount_kobo, o.shipping_kobo, o.vat_kobo, o.total_kobo)
     IS DISTINCT FROM (s_sub, s_disc, s_ship, s_vat, s_total) THEN
    RAISE EXCEPTION 'order % totals differ from its store orders', p_order USING ERRCODE = '23514';
  END IF;

  -- 3. each store order's subtotal = sum of its items (a store order without items fails: the sum is NULL)
  SELECT so.id INTO bad FROM seller_orders so
   WHERE so.order_id = p_order
     AND so.subtotal_kobo IS DISTINCT FROM
         (SELECT sum(oi.line_total_kobo) FROM order_items oi WHERE oi.seller_order_id = so.id)
   LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'store order % subtotal differs from its items', bad USING ERRCODE = '23514';
  END IF;

  -- 4. items and their store order belong to the same order
  IF EXISTS (SELECT 1 FROM order_items oi JOIN seller_orders so ON so.id = oi.seller_order_id
              WHERE (oi.order_id = p_order OR so.order_id = p_order) AND oi.order_id <> so.order_id) THEN
    RAISE EXCEPTION 'order % has items filed under another order', p_order USING ERRCODE = '23514';
  END IF;
END $$;
```

`sum()` over `bigint` returns `numeric`; comparing it with `bigint` columns is exact in Postgres, and `IS DISTINCT
FROM` treats "no rows" (a NULL sum) as a mismatch.

`check_order_money` returns `void`, so it can't be a trigger function itself. A dispatcher returning `trigger`
works out which order(s) a row change affects and calls the checker:

```sql
CREATE FUNCTION trg_check_order_money() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_new uuid; v_old uuid;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN
    -- fired on INSERT and on UPDATE of money columns only (see CREATE statements)
    IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := NEW.id; END IF;
  ELSE
    -- seller_orders and order_items both carry order_id
    IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := NEW.order_id; END IF;
    IF TG_OP IN ('UPDATE', 'DELETE') THEN v_old := OLD.order_id; END IF;
  END IF;

  -- Serialize checks per order: lock every affected order, lowest id first, before reading anything.
  -- A second transaction touching the same order waits here until the first commits, then its checks
  -- (each statement takes a fresh snapshot under READ COMMITTED) see the first one's committed rows.
  PERFORM 1 FROM orders WHERE id IN (v_new, v_old) ORDER BY id FOR NO KEY UPDATE;

  IF v_new IS NOT NULL THEN PERFORM check_order_money(v_new); END IF;
  -- a row moved to another order: the order it left is checked too
  IF v_old IS NOT NULL AND v_old IS DISTINCT FROM v_new THEN PERFORM check_order_money(v_old); END IF;

  RETURN NULL;                                       -- AFTER trigger: return value ignored
END $$;

CREATE CONSTRAINT TRIGGER orders_money_check
  AFTER INSERT OR UPDATE OF subtotal_kobo, discount_kobo, shipping_kobo, vat_kobo, total_kobo
  ON orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_check_order_money();

CREATE CONSTRAINT TRIGGER seller_orders_money_check
  AFTER INSERT OR DELETE OR UPDATE OF order_id, subtotal_kobo, discount_kobo, shipping_kobo, vat_kobo, total_kobo
  ON seller_orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_check_order_money();

CREATE CONSTRAINT TRIGGER order_items_money_check
  AFTER INSERT OR DELETE OR UPDATE OF order_id, seller_order_id, unit_price_kobo, quantity, line_total_kobo
  ON order_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_check_order_money();
```

**Why the lock is needed (write skew).** Without it, two transactions could each remove a different store order from
the same order, each run its commit-time check while the other's change is still uncommitted, each see one store
order left, and both commit, leaving an order with none. This was reproduced on PostgreSQL 16 with revision 5's
dispatcher, and fixed by the lock above (section 18). Row locks on the changed children don't help, because the two
transactions change **different** rows; only a lock on the shared parent order puts them in sequence.

**Lock choice and ordering.**

- `FOR NO KEY UPDATE` on the order: two checks of one order conflict with each other, but child inserts are not
  blocked (their foreign-key check takes `FOR KEY SHARE`, which doesn't conflict with it). Status updates
  (`FOR UPDATE` by cancel and expiry) do wait for it, and it for them, which is correct.
- A moved row locks its old and new orders **in one statement, lowest id first**, so two transactions moving rows
  between the same two orders in opposite directions take the locks in the same order and don't deadlock. Verified
  with two sessions (section 18, revision 7 run): lowest-id-first committed both moves 4 times out of 4 with no
  error; the reverse order (old order first) deadlocked, and PostgreSQL rolled one transaction back with the data
  still consistent.
- Across several row events in one transaction, the per-event order isn't enough on its own. So the rule (global lock
  order, section 2) is: code that changes money on existing orders locks all of them first, by id, before any change.
  Verified (revision 7 run): two sessions moving money between two orders in opposite directions deadlocked without
  the rule (one rolled back, data consistent) and completed one after the other with it.
  The trigger's locks are then already held and cost nothing. Checkout's own trigger locks only its new order, which
  no other transaction can see. If ad-hoc SQL breaks the rule, the worst case is a deadlock error and a rollback,
  never inconsistent data.
- The order lock is taken at commit (the triggers are deferred), after the transaction's other locks. That fits the
  global lock order because the only transactions that lock existing orders take that lock first (rule above).

How each operation is handled:

| Operation | Order(s) checked at commit |
|---|---|
| Order inserted | that order (its store orders and items, inserted in the same transaction, are seen at commit) |
| Order money changed | that order |
| Order deleted | no trigger on `orders`; its store orders and items are deleted by cascade, their `DELETE` triggers fire, and `check_order_money` returns early because the order no longer exists |
| Store order or item inserted | its order |
| Store order or item deleted | the order it belonged to (`OLD.order_id`) |
| Store order or item money changed | its order |
| Store order or item moved (`order_id` changed) | **both** the old and the new order (verified in section 18) |
| Item moved to another store order (`seller_order_id` changed) | its order; rule 3 recomputes every store-order subtotal in the order, and rule 4 rejects a store order that belongs to a different order |
| Status, cancel reason, tracking changes | nothing (not in any `UPDATE OF` list) |

An order may be checked several times in one commit (once per changed row). Each run is a few indexed queries on that
order's rows; for a checkout of 2 store orders and 5 items that is 8 runs.

**What fires the check** (summary of the CREATE statements above):

| Table | Events | Order(s) checked |
|---|---|---|
| `orders` | `INSERT`; `UPDATE OF subtotal_kobo, discount_kobo, shipping_kobo, vat_kobo, total_kobo` | `NEW.id` |
| `seller_orders` | `INSERT`; `DELETE`; `UPDATE OF order_id, subtotal_kobo, discount_kobo, shipping_kobo, vat_kobo, total_kobo` | `NEW.order_id`, and `OLD.order_id` when different |
| `order_items` | `INSERT`; `DELETE`; `UPDATE OF order_id, seller_order_id, unit_price_kobo, quantity, line_total_kobo` | `NEW.order_id`, and `OLD.order_id` when different |

Status changes (`status`, `cancel_reason`, tracking fields) don't fire it, so cancellation, expiry and fulfilment
updates cost nothing extra. Any later code that edits money on an order, store order or item, adds or removes an
item, or moves rows between orders is checked automatically; nothing has to remember to call it. A checkout of one
order with 2 store orders and 5 items runs the check 8 times on a handful of rows, well under a millisecond each.

Not covered by triggers, handled by permissions instead: `TRUNCATE` (no row triggers; the production application
role is not granted it on these tables; the test suite's reset uses it on purpose) and `ALTER TABLE ... DISABLE
TRIGGER` (needs table ownership, which the production application role doesn't have). Both are on the section 17
checklist.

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
  LIMIT 1
  FOR UPDATE SKIP LOCKED;
  ```

  `now()` is safe here: this transaction never waits for a lock (`SKIP LOCKED`), so its start time is the current
  time, and a late `now()` would only delay a tidy-up, never resurrect a hold. Two instances running at the same
  moment each get a different order (or none); neither waits on the other, and no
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
  CONSTRAINT outbox_lease_consistent CHECK (
    (status = 'SENDING'  AND lease_owner IS NOT NULL AND lease_until IS NOT NULL)
 OR (status <> 'SENDING' AND lease_owner IS NULL     AND lease_until IS NULL)
  ),
  CONSTRAINT outbox_attempts_nonneg CHECK (attempts >= 0)
);
CREATE INDEX outbox_events_due_idx ON outbox_events (next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX outbox_events_lease_idx ON outbox_events (lease_until) WHERE status = 'SENDING';

-- hard ceiling backstop for the configurable unit-price cap (section 12)
ALTER TABLE product_variants ADD CONSTRAINT product_variants_price_ceiling CHECK (price_kobo <= 100000000000);

-- deferred constraint triggers that keep order, store-order and item money consistent: full SQL in section 7a
```

Plus the SQL function `variant_available(variant_id, at)` (section 4) used by the catalogue, bag and checkout, and
the section 7a function, dispatcher and three constraint triggers.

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
| Worker crashes while sending (event `SENDING`) | Lease runs out after 2 minutes; another claim picks it up and sends with the same idempotency key. With provider idempotency the repeat is dropped; without it the email can arrive twice (at-least-once, accepted) |
| Worker paused past its lease, then resumes mid-send | Possible overlapping send with the worker that reclaimed the event; both carry the same idempotency key and `Message-ID`. The paused worker can't record a result (fencing) and logs `outbox.lease_lost` |
| Provider call hangs | Aborted at 30 s (`AbortController`, connection closed); recorded as a failure with unknown outcome; retried with the same idempotency key |
| Email provider slow or hanging | 30-second timeout; no database transaction or lock is open meanwhile; counts as a failed attempt |
| Workers keep crashing on the same event | Each claim uses an attempt; at the limit the next run marks it `FAILED` (logged, audited, `/health/ops` 503) and never claims it again |
| Provider slow for a whole batch | Batch sent in parallel, so it ends within one send timeout; leases (120 s) outlast it |
| Cleanup job stopped | Holds still stop counting at expiry; `/health/ops` answers 503 once an unpaid order is 10 minutes past expiry and untidied |
| Slow worker finishes after losing its lease | Its result update matches no row (fencing); logged as `outbox.lease_lost` |
| Events stuck (worker not running at all) | `/health/ops` reports `outboxMaxOverdueMinutes` (from each event's due time or lease expiry, never creation time); external monitor alerts past 15 minutes. Events waiting for a scheduled retry don't count |
| Cleanup job crashes mid-run | Each expired order committed on its own; the rest picked up next run. Correctness unaffected |
| Write-phase insert fails (bug) | Whole transaction rolls back, including the order row; nothing partial survives |
| Store suspended between bag and checkout | Suspension committed before checkout's locks: line `unavailable`, checkout refuses with the fresh bag. Suspension requested after the locks: it waits until the checkout commits (the order was placed while the store was approved) |
| Admin changes a price between the customer's last view and checkout | The final bag (built after the locks) uses the new price; the total no longer matches `expectedTotal`: 409 `TOTAL_CHANGED` with the new breakdown. A price change requested after the locks waits until the checkout commits |
| Checkout waits on a lock past another order's hold expiry | The hold doesn't count: expiry is compared with the cutoff read after the locks, not the transaction start time |
| Two transactions edit different store orders of one order at once | The commit-time checks run one after the other (order row lock); the second sees the first's result and is rejected if the combination is invalid |
| Deadlock or lock timeout raised at COMMIT (deferred checks) | Rolled back like any other; the retry wrapper includes the commit |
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

**Locks before decisions (stale data):** an admin price change committed between the bag's first read and the
locks makes checkout use the new price and refuse with `TOTAL_CHANGED`; a price change, product unpublish or store
suspension started after checkout's locks waits until checkout commits; a store suspension committed before the
locks makes the line `unavailable`; two checkouts of the same product don't wait on each other's share locks; a
delivery-rate price change is handled like a product price change; payment confirmation and checkout on the same
variants in parallel finish without deadlock (global lock order).

**Expiry clock (two sessions):** a checkout transaction starts, waits on a variant lock held by another session until
after a third order's hold has expired, then counts availability: the expired hold is **not** counted. Same for a
coupon: a reservation that expired during the wait doesn't count as a live use, so the last use of a `max_uses = 1`
coupon can be taken. Control case: the same scenario evaluated with `now()` does count them (documents why it isn't
used).

**Totals-check concurrency (two sessions):** two transactions each delete a different store order of one order
(each valid alone, invalid together): the second is rejected and one store order remains. Two transactions move the
last store orders between two orders in opposite directions, through the real move service and with commit-time
checks: no deadlock, and the final state passes the check or the second is rejected (the SQL-level version of this
was run for revision 7, section 18; the service-level test is still outstanding). A transaction that changes money on two existing orders after locking both by id commits
without deadlock.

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

**Outbox batches and slow providers** (timings scaled down in tests: send timeout 200 ms, lease 1 s): a batch of 5
where every provider call takes just under the timeout finishes before any lease expires, and a second worker
claiming at the same time gets none of them; a call that hits the timeout counts as a failure and is retried later;
an event whose lease has less than `timeout + margin` left is released without sending and without using up an
attempt; startup refuses a lease shorter than the safety rule; the loop never claims a new batch while one is in
flight.

**Outbox crashes and the attempt limit:** eight consecutive simulated worker crashes (claim, then never record; lease
moved into the past) with no provider response at all: after the eighth, the next run marks the event `FAILED`,
logs `outbox.failed`, writes an audit event, does not claim it, and `/health/ops` answers 503. Mixed case: five
provider failures then three crashes also ends `FAILED`. A crash with attempts left is reclaimed normally.

**Outbox sending and duplicates:** a provider stub that never answers is aborted at the timeout and the stub sees its
connection closed; the failure is recorded and the retry carries the **same** idempotency key; every send carries the
event id as idempotency key and `Message-ID`; a worker paused (test hook) between its lease check and the send, while
a second worker reclaims the event, results in two sends with the same idempotency key, the paused worker's result
update changing nothing and `outbox.lease_lost` logged; a worker paused before its lease check releases the event
without sending and without using an attempt.

**Outbox constraint:** the database rejects `SENDING` without a lease owner, `SENDING` without a lease time, and any
other status with a lease owner or a lease time set.

**Outbox:** an event exists only when the order committed (rolled-back checkout leaves none); the claim commits
before sending (a test provider that waits checks that no transaction is open and the row is not locked during the
call); failed sends back off and retry; 8 failures mark `FAILED`, write an audit event and show in `/health/ops`;
a `SENDING` event whose lease ran out is claimed again (simulated crash); a worker that lost its lease can't mark the
event `SENT` (fencing); the same event sent twice after a crash carries the same `Message-ID`; two workers claiming
at once never get the same event; the retry script resets a failed event and it sends; cancel and expiry write
their events.

**Monitoring endpoint:** `/health/ops` returns 503 when failed events exist, when an event is more than 15 minutes
overdue, or when an unpaid order is more than 10 minutes past its hold expiry and still not tidied (cleanup stalled);
200 otherwise. Overdue cases: a `PENDING` event due 16 minutes ago alerts, one due 14 minutes ago doesn't; a
`PENDING` event scheduled 6 hours ahead (created days ago) doesn't; a `SENDING` event whose lease expired 16 minutes
ago alerts, one with a live lease doesn't. An order 9 minutes past expiry does not trigger the cleanup signal; it refuses requests without the monitor token; `/health/ready` is unaffected (the load
balancer must not pull an instance because email is down).

**Consistency triggers (section 7a):** each of these, done directly in SQL after a valid checkout, fails at commit:
changing an order total, a store-order discount, an item quantity or line total; deleting an item; deleting a store
order; moving an item to another order's store order; changing an item's order without its store order; an order
with no store orders; a store order moved with only the new order corrected (old order named in the error); a store
order moved with only the old order corrected (new order named). A move with both orders corrected commits; deleting
a whole order commits. Changing an order's status
does not fire the check. A valid multi-row edit that keeps everything consistent within one transaction commits.

**Money:** store orders sum to the order; discount split and VAT
per store match the bag; an order above ₦21.4 million stores and reads back exactly; `koboFromDb` rejects an unsafe
value; `expectedTotal` mismatch refused.

**Rules:** bag issues block checkout; same-day delivery outside Lagos refused; address of another customer 404;
self-purchase flagged and skipped by `confirmOrderPaid` sales counting; snapshots survive product edits and
deletion; ordered lines leave the bag, others stay.

**Access:** every order endpoint requires sign-in; another customer's order 404 on read, cancel and reorder; no
store ids, commission or other customers' data in responses.

**Regression:** all 140 existing tests keep passing; bag and catalogue tests gain held-stock cases.

## 16. Owner decisions (approved with the design, revision 7, 2026-12-12)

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
| What `/health/ops` reports | `outboxFailed`: count of `FAILED` events. `outboxMaxOverdueMinutes`: how late the most overdue event is (definition and SQL below). `expiredHoldsWaiting`: unpaid orders more than `OPS_EXPIRY_GRACE_MINUTES` (default **10**) past `reserved_until` and still `PENDING_PAYMENT`. Answers **503** when any of: `outboxFailed > 0`, `outboxMaxOverdueMinutes > 15` (`OPS_OUTBOX_STALE_MINUTES`), or `expiredHoldsWaiting > 0`. Else 200. The cleanup job runs every minute, so an order still waiting 10 minutes after expiry means the job has stopped; customers aren't affected (expired holds don't count), but abandoned orders and their emails pile up, so it alerts |
| Who can call it | Requires header `X-Monitor-Token` matching `MONITOR_TOKEN` (counts are operational data, not public). Rate-limited by the `GLOBAL` policy |
| Database role | Production application role: no `TRUNCATE` on order tables, not the table owner (so it can't disable the section 7a triggers). Migrations run as a separate owner role |
| Separate from readiness | `/health/ready` stays as is for the load balancer (database and Redis only). Email trouble must not take instances out of service |
| Secondary signals | Error-level logs (`outbox.failed`, `outbox.lease_lost`), `audit_events` rows, the daily owner email. None of these is relied on to report an email outage |
| Email provider | **Must** accept a per-request idempotency key (the outbox event id is passed) and support request cancellation/timeouts. A provider without idempotency keys needs an explicit, recorded owner decision accepting duplicate sends (section 2a) |

**Overdue, precisely.** An event is overdue only when a worker should already have taken it:

| Event state | Counts as overdue when | Overdue by |
|---|---|---|
| `PENDING` | `next_attempt_at <= now()` | `now() − next_attempt_at` |
| `SENDING` | `lease_until < now()` (its worker died or stalled) | `now() − lease_until` |
| `PENDING` with `next_attempt_at` in the future (a scheduled retry, up to 6 hours away) | never | |
| `SENT`, `FAILED` | never (`FAILED` has its own signal) | |

The event's creation time is never used, so an event on its fourth retry that is due right now counts from its due
time, not from when the order was placed.

```sql
-- outboxMaxOverdueMinutes (0 when nothing is overdue)
SELECT coalesce(max(extract(epoch FROM now() -
         CASE WHEN status = 'PENDING' THEN next_attempt_at ELSE lease_until END)) / 60, 0)
FROM outbox_events
WHERE (status = 'PENDING' AND next_attempt_at <= now())
   OR (status = 'SENDING' AND lease_until < now());

-- expiredHoldsWaiting
SELECT count(*) FROM orders
WHERE status = 'PENDING_PAYMENT' AND reserved_until < now() - make_interval(mins => $grace);
```

Both run as single statements in their own short transaction, so `now()` there is the time of the monitor's request
(unlike inside a checkout that may wait for locks, section 2).

Both use the partial indexes on `outbox_events` (`next_attempt_at` where `PENDING`, `lease_until` where `SENDING`) and
`orders (status, reserved_until)`.

## 18. Design verification run (2026-12-12)

The SQL in this document was executed on **PostgreSQL 16.15** in a throwaway database built from the real migrations
`0000` to `0003`, plus the section 11 additions used below. The database was deleted afterwards. No application code,
migration file or test file was written; this is a check that the documented SQL runs and behaves as described,
not a substitute for the section 15 test suite.

| Check | Result |
|---|---|
| `ORDER BY ... FOR UPDATE SKIP LOCKED LIMIT n` (revision 4's order) | Runs: PostgreSQL 16 accepts the locking clause before or after `LIMIT`. Not a syntax error; changed anyway to the manual's order (`LIMIT` first) for readability |
| `check_order_money` from revision 4 | **Failed**: "subquery must return only one column" (row compared with a multi-column subquery). Fixed by reading the sums into variables first; the fixed version is the one in section 7a |
| Dispatcher and the three `CREATE CONSTRAINT TRIGGER` statements | Created without error |
| Valid two-store order (2 store orders, 2 items) | Committed |
| Order total changed; store-order discount changed; item quantity and line total changed; item deleted; store order deleted; order with no store orders; item moved to another order's store order; item `order_id` changed without its store order | Each **rejected** with a check-violation error |
| Store order moved; new order corrected, old order not | Rejected, naming the **old** order |
| Store order moved; old order corrected, new order not | Rejected, naming the **new** order |
| Store order moved with both orders corrected | Accepted |
| Status-only change; consistent multi-row edit in one transaction; whole order deleted (cascade) | Accepted |
| Bad edit with a plain `COMMIT` (no forced check) | Rejected at commit and rolled back; stored value unchanged |
| `outbox_lease_consistent`: `SENDING` without owner; `SENDING` without lease time; `PENDING` with owner; `FAILED` with lease time | All four rejected |
| Claim (1a + 1b) on six events: due now; due 16 min ago; retry in 6 h; live lease of another worker; expired lease with attempts left; expired lease at 8 attempts | Claimed the two due events and the expired lease with attempts left (attempts incremented); failed the one at 8 attempts; left the 6-hour retry and the live lease alone |
| Fencing: result update by a worker that doesn't hold the lease | Updated 0 rows |
| Two sessions claiming 5 each from 10 due events at the same moment | 5 and 5, **no overlap** |
| Overdue query before the worker ran | 20.0 minutes (the expired lease at the limit); the 6-hour scheduled retry was not counted |
| Overdue query after the worker ran | 0.0; `outboxFailed` = 1 |
| Cleanup claim query (section 10) | Runs |

**Revision 6 run (2026-12-12, PostgreSQL 16.15, new throwaway database, deleted afterwards):** each finding was
reproduced first, then the fix tested.

| Check | Result |
|---|---|
| Expiry with `now()`: transaction starts 22:13:16.129; a hold expires 22:13:17.601; the transaction waits on a variant lock until 22:13:19.636 | Available stock computed with `now()` = **0** (expired hold still counted). **Reproduces finding 3** |
| Same, with `cutoff = clock_timestamp()` read after the lock | Available = **1** (correct) |
| Coupon with `max_uses = 1`, one reservation expiring during the wait | Live uses with `now()` = **1** (wrong); with the cutoff = **0** (correct) |
| Write skew, revision 5 dispatcher: session A deletes store order 1, session B deletes store order 2 of the same order; both checks forced to run before either commits | Both passed and committed: order left with **0** store orders. **Reproduces finding 2** |
| Same, revision 6 dispatcher (order lock first) | B's check waited for A's commit, then failed "has no store orders"; B rolled back; **1** store order remains |
| Stale price: checkout reads the bag (₦200,000), admin commits ₦250,000, checkout takes its locks and reads again | Final read after the locks = **₦250,000** (the total guard then refuses). **Confirms the finding 1 fix** |
| Store/product status during checkout: checkout holds `FOR SHARE` on the product; admin archives it | Archive requested 22:14:08.601, completed 22:14:10.542, at the checkout's commit (waited) |
| Second checkout takes `FOR SHARE` on the same product while the first holds it | Acquired immediately (no waiting between checkouts) |

The write-skew test widens the race window by running each session's deferred checks early
(`SET CONSTRAINTS ALL IMMEDIATE`) before the other commits; in production the same interleaving can happen with
plain commits, just less often.

**Revision 7 run (2026-12-12, PostgreSQL 16.15, new throwaway database, deleted afterwards): opposite-direction moves.**

Setup: real migrations `0000` to `0003`, the section 7a checker and constraint triggers, and the revision 6
dispatcher with two **test-only** additions: a session setting that inserts a 1-second pause between taking the
first and second order lock (so the two sessions are guaranteed to interleave), and a session setting that switches
to the wrong lock order for a control run. Two valid orders: KV-1 = store A ₦100,000 + store B ₦0; KV-2 = store C
₦50,000 + store D ₦0. Both sessions start at the same moment and commit plainly, so the deferred checks run at
COMMIT.

| Scenario | Lock order | Result |
|---|---|---|
| 1. Session A moves store B (₦0) KV-1 → KV-2; session B moves store D (₦0) KV-2 → KV-1. Each valid alone; only the commit-time trigger locks the orders | **Control: old order first** | `deadlock detected`; PostgreSQL rolled back session B; A committed. Final: KV-1 [A], KV-2 [B, C, D], all totals consistent |
| 1. Same | **Prescribed: lowest id first** | No error. A committed at +4.0 s; B waited for A's order locks and committed at +8.0 s. Final: KV-1 [A, D], KV-2 [B, C], consistent. **Repeated 3 more times: same outcome, 0 errors** |
| 2. Session A moves store A (₦100,000) KV-1 → KV-2 and adjusts both order totals (KV-1 first); session B moves store C (₦50,000) KV-2 → KV-1 and adjusts both (KV-2 first) | **Without** the lock-orders-first rule | `deadlock detected` on the sessions' own `UPDATE orders` statements; one rolled back. Final: the other move applied, consistent |
| 2. Same | **With** the rule (`SELECT ... FROM orders WHERE id IN (...) ORDER BY id FOR UPDATE` first) | No error. B waited about 1 s for A, then both applied. Final: KV-1 ₦50,000 [B, C], KV-2 ₦100,000 [A, D], consistent |

After every run each order was re-checked with `check_order_money`: no inconsistent state committed in any run,
including the control runs.

What this shows: the dispatcher's lowest-id-first locking prevents the deadlock in scenario 1, the lock-orders-first
rule prevents it in scenario 2, and when the order is broken PostgreSQL's deadlock detection rolls one transaction
back without letting bad data through. What it doesn't show: the production dispatcher takes both locks in one
statement with no pause; the pause was only added to force the interleaving.

**Still outstanding (not verified by any run; needs the real implementation and the section 15 suite):** payment
confirmation racing checkout on the same variants, the service-level move and checkout tests, abort behaviour of the HTTP and SMTP clients,
pause/resume timing, the full checkout transaction, BIGINT conversion of every column.
