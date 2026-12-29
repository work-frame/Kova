# Seller portal design, part 05: Product and inventory ownership; concurrency

Part of the seller portal API design, **revision 13, APPROVED by the owner 2026-12-18 (design only; each build step needs its own approval)**. Sections 7 to 8.
Section numbers are shared by all parts, so a reference such as "section 6.3a" means the same section in every
file. The index, status and change history are in [`docs/seller-portal.md`](../seller-portal.md).

---

## 7. Product and inventory ownership

### 7.1 Ownership chain

```
sellers ──< products ──< product_variants ──< inventory_movements
                     ├──< product_colors  ─┐ (composite key: same product)
                     ├──< product_sizes   ─┤
                     └──< product_images  ─┘
sellers ──< seller_orders ──< order_items   (variant_id may be null after archive; snapshots stay)
```

A variant's store is always `products.seller_id` of its product. There is no `seller_id` on variants, so it cannot
disagree. A product never moves between stores: no route changes `products.seller_id`, and a trigger refuses any
update of it (backstop).

### 7.2 Prices

| Rule | Detail |
|---|---|
| Range | Above zero, at most the configured cap (Q3: ₦50 million, `MAX_UNIT_PRICE_KOBO`, added to `config/store.ts`). The ₦1 billion database ceiling stays as a backstop |
| Compare-at | Optional. Must be above the price, at most 10 times it, and at most ₦50 million (Q13). Checked on the result: new values together with the stored ones |
| Typo guard | On every variant of an ACTIVE product, on or off (Q16), a new price above 3 times or below a third of the current one needs `confirmLargeChange: true`, else 422 `LARGE_PRICE_CHANGE` |
| Effect on buyers | Immediate. The bag already flags a changed price until the buyer acknowledges it, and checkout refuses with `BAG_NEEDS_ATTENTION`; after the buyer acknowledges the price, an old expected total is refused with `TOTAL_CHANGED`. Orders already placed keep their snapshot prices |
| `min_price_kobo` | Recomputed in the same transaction from the product's active variants on every price change, variant on/off and variant creation. **No active variant:** the column stays `NOT NULL` (as today) and is set to `0`, a sentinel meaning "no price". That is safe because a product with no active variant is never visible: the existing catalogue rule requires an active variant, so `0` never reaches a price filter, a sort or a buyer. Checkout and the bag already refuse an inactive variant |
| Price 0 checked against the current code (inspected at `ef235a1`) | `products.min_price_kobo` is `bigint NOT NULL DEFAULT 0` with **no CHECK constraint** (migrations 0000 and 0004), so 0 is allowed; its index is a plain b-tree. In `catalogue.service.ts`, the price filters (`minPrice`, `maxPrice`), both price sorts and the filter-options price range all run in queries whose `WHERE` includes `visible()`, and `visible()` requires an active variant (`activeVariantExists()`). So a product priced 0 by this rule can never match a price filter, appear in a sorted list, or widen the price range. The bag and checkout never read `min_price_kobo`: they use each variant's own price, and refuse inactive variants. Re-enabling a variant recomputes the value in the same transaction. Build step 3 must keep this true: any new buyer-facing query that uses `min_price_kobo` must also use `visible()`, checked by an S4 test that runs every public catalogue endpoint with a no-active-variant product present |
| No active variant on an ACTIVE product | Allowed: a seller may switch off every variant (for example while out of season). The product keeps status `ACTIVE` but is hidden by the existing visibility rule, and reappears, with `min_price_kobo` recomputed, when a variant is switched back on. No new review is needed. The seller's product view flags it `notVisible: NO_ACTIVE_VARIANT` |
| Audit | Old and new price and compare-at price in the audit row (`variant_price_changed`) |

### 7.3 Inventory consistency

The stock rules exist because of how payment will work. Payment confirmation will subtract each held quantity from
`stock`, with `stock >= 0` as the backstop (design section 4). If a seller could lower stock below the units
already held for unpaid orders, a buyer who pays on time would hit that backstop and the paid order could not be
confirmed. So:

**Rule:** after any stock change, `stock >= units held by unexpired ACTIVE holds` and `0 <= stock <= 100,000`.

Adjustment transaction:

1. Lock the store `FOR SHARE`, the member row `FOR SHARE`, the product `FOR SHARE`, then the variant `FOR UPDATE`
   (global lock order, section 8).
   Then look for the request id (`Idempotency-Key`, amendment M3) in this store's ledger. Found with the same variant,
   change, reason, note and person: answer from that line and write nothing. Found with anything different: 422
   `IDEMPOTENCY_KEY_REUSED`. The same id on two variants at once shares no variant lock; there the unique index
   decides, and its error becomes the same 422 after the full rollback. A refused request keeps nothing.
2. If `expectedStock` was sent and differs from the locked `stock`, refuse with 409 `STOCK_CHANGED` and the
   current figures. It is optional. When it is sent, a change based on an old count is refused. It does not catch
   duplicates; the request id does that.
3. `held = sum of ACTIVE holds with expires_at > clock_timestamp()`, read **after** the variant lock. Every
   checkout also locks the variant, so this count includes every committed hold and no new one can appear until
   the adjustment commits.
4. `new_stock = stock + delta`. Refuse with 409 `STOCK_BELOW_HELD` (with `held`) if `new_stock < held`, or 422 if
   it falls outside 0 to 100,000. Held is never below 0, so a result below 0 is always the 409.
5. Update `stock`, insert the `inventory_movements` row with `stock_after = new_stock`, write the audit row, and
   commit.

The variant lock alone handles a checkout running at the same time. If the checkout locks first, the adjustment
waits and then sees its hold. If the adjustment locks first, the checkout waits and then sees the new stock.

### 7.3a Reasons and directions

| Reason | Delta | Who writes it | Note |
|---|---|---|---|
| `RESTOCK` | positive only | owner, manager, staff | New units received |
| `RETURNED` | positive only | owner, manager, staff | A unit came back and can be sold again |
| `DAMAGED` | negative only | owner, manager, staff | Note required |
| `CORRECTION` | either direction | owner, manager, staff | Note required. The only way to fix a wrong count |
| `OPENING` | positive only | system: variant creation and the migration backfill | Not accepted by the API |
| `SALE` | negative only, with `order_id` | system: payment confirmation (payments stage) | Not accepted by the API |

The service checks the reason and direction first (422 `ADJUSTMENT_DIRECTION_INVALID`, before any lock). The
database CHECK in section 4.1 is the backstop, so no other code path can write a misleading row either.

**Ledger invariant**, checked by a test after every inventory test: for each variant, the sum of `delta` across
its movements equals `stock`. This is kept by the service (every change to `stock` is written together with its
movement, in one transaction) and checked by tests; the database does not compare the sum with `stock` (section
4.1). Payment confirmation (payments stage) keeps it the same way, by the contract in 7.3b.

### 7.3b Payment confirmation contract (for the payments stage)

Nothing here is built in this stage. It extends the approved `confirmOrderPaid` design (checkout design section 4,
"On payment") with the ledger, so that the payments stage cannot break the stock rules above. The payments stage
must implement exactly this order, in **one transaction**, following the global lock order:

| Step | Action |
|---|---|
| 1 | Lock the order `FOR UPDATE` (position 1). Continue only if it is `PENDING_PAYMENT`; otherwise stop with no change (a repeated confirmation is harmless) |
| 2 | Lock its store orders `FOR UPDATE` (position 1b), then its coupon if any (position 4), then its products `FOR UPDATE` for `sales_count` (position 7) and its variants `FOR UPDATE` (position 8), each in ascending id order |
| 3 | Read the order's holds (`stock_reservations` with status `ACTIVE`). This read is stable for two reasons. This order's holds change only through cancel, expiry or another confirmation of **the same order**, and all of them lock the order first (step 1), so they wait. `stock` and other orders' new holds on these variants change only under the variant lock (checkout, stock adjustment, other confirmations), which step 2 holds. (Cancel and expiry of other orders release holds without the variant lock, per the approved checkout design; that only lowers the holds total, which can never break `stock >= holds`) |
| 4 | If any hold has expired (`expires_at <= clock_timestamp()`), stop: that is the late-payment case (open question Q5), decided by the payments design, not by this contract |
| 5 | For each hold, in variant id order, these three statements **in this order**: (a) mark the hold `CONSUMED`; (b) `stock = stock − quantity` (the `stock >= 0` CHECK is the backstop); (c) insert an `inventory_movements` row with reason `SALE`, `delta = −quantity`, `stock_after` = the new stock, `order_id` = this order, `actor_user_id` NULL. Consuming the hold first means that after every single statement, `stock` is still at least the active holds: after (a) the holds total fell by `quantity` while stock did not change yet; after (b) both fell by the same amount |
| 6 | Confirm the coupon redemption; add `sales_count`; set store orders to `TO_FULFIL` and the order to `PAID`; insert `order_events` and the outbox event; commit |

Why the numbers stay right: before step 5, `stock = S` and active holds on the variant total `H`, including this
order's `h`, with `S >= H` (the rule in 7.3). Step 5 lowers `stock` by `h` and removes `h` from the active holds at the
same time, inside one transaction, so afterwards `stock = S − h` and holds total `H − h`: available stock (`S − H`)
does not change, and `S − h >= H − h` still holds. Example: stock 10, holds 4 (of which this order holds 2) →
stock 8, holds 2, available 6 before and after. The `SALE` row's `delta` equals the change in `stock`, so the
ledger sum still equals `stock`.

**Where the invariant is checked.** There is no database trigger or CHECK that compares `stock` with held units
(checked at `ef235a1`: the only stock constraint is `product_variants_stock_nonneg`, `stock >= 0`; holds are counted
by the `variant_available()` function, which nothing calls as a constraint). So no statement inside the transaction
can fail because of a temporary state. The rule `stock >= active holds` is enforced in two places:

- **Stock adjustments** (7.3 step 4) refuse any change that would break it.
- **Payment confirmation**, after step 5 and before commit, runs one check per touched variant:
  `stock >= sum of its ACTIVE unexpired holds`. If it fails, that is a bug: the transaction raises and rolls back,
  so a broken state can never commit.

If a future migration ever adds a database-level check of this rule, it must be a deferred constraint trigger
(checked at commit), never an immediate one, so a correct multi-statement transaction like this one is not refused
halfway.

Concurrency: a stock adjustment, a checkout and another confirmation on the same variant all take the variant
`FOR UPDATE`, so they run one after the other and each sees the others' committed result; each confirmation
consumes only its own holds.

Required tests in the payments stage (part of gate G1): this sequence's result on the example above; confirmation
racing a stock adjustment on the same variant, in both orders; two confirmations of different orders on the same
variant at once; a repeated confirmation; ledger sum equals stock after each; no deadlock under the global lock
order. S3 in this stage keeps its simulated confirmation (stock − held) as a guard, but it does not replace these.

Turning a variant off, archiving a product or a take-down does not touch holds. Orders already placed keep their
stock, and payment confirmation will still consume their holds.

### 7.4 SKUs and slugs

- Product slugs are generated by the server from the name (unique across the marketplace, as today): lower case, at most
  60 characters, `product` if the name has no letters or digits. If taken: the lowest free `-2`, `-3` and so on, with the
  base shortened to fit. `filters` is reserved, because `GET /products/filters` exists. A slug taken by a parallel request
  before the commit runs the whole transaction again, at most 5 times, then 503 `BUSY`. A slug never changes (Q6).
- Model SKUs and variant SKUs are written by the seller but must start with the store's prefix and a hyphen
  (`KV-CR-01-OBS-20`).
- The marketplace-wide unique indexes stay, so one store cannot take SKUs inside another store's prefix. There are two
  separate rules: model SKUs among model SKUs, and variant SKUs among variant SKUs. The database decides: 409 `SKU_TAKEN`.
- The prefix is fixed after approval.

**How a prefix is chosen** (application, and the migration for stores with no SKUs, section 4.3):

| Case | Rule |
|---|---|
| Seller suggests one | Must match `^[A-Z0-9]{2,6}$` and not be reserved. If free, it is used. If taken or reserved: 409 `SKU_PREFIX_TAKEN` with up to 3 free suggestions made by the rule below; nothing is created, and the seller resubmits with one of them or none |
| No suggestion | Generated from the store slug: its letters and digits, upper case, first 4 (`lagos-leather-co` → `LAGO`). If taken or reserved, the first 3 plus a digit 2 to 9 (`LAG2` ... `LAG9`). If all are taken: 409 `SKU_PREFIX_TAKEN` asking the seller to suggest one |
| Race | Two applications choosing the same free prefix at once: the unique index on `sellers.sku_prefix` refuses the second insert. In PostgreSQL that error aborts the whole transaction, so the service does **not** continue in it: it rolls the application transaction back completely and runs it again from the start in a new transaction, recomputing the candidate list against the prefixes that now exist. At most 5 attempts in total; then 409 `SKU_PREFIX_TAKEN`. (No savepoints: a full retry is simpler to reason about, and the application transaction is small.) Only a unique violation on `sellers_sku_prefix` triggers a retry; any other error fails at once. For a seller-suggested prefix that was taken by a parallel request, there is no retry: 409 with suggestions, as above. Required tests (S4): two parallel applications for one free prefix (one gets it, the other gets the next candidate); and a test where every candidate is taken by parallel applications during the retries, which ends in 409 after 5 attempts with nothing left behind |
| Reserved | `KV` (KOVA Studio), `KOVA`, `ADMIN`, `ADM`, `TEST`, `SYS` and any prefix of fewer than 2 characters; the list lives in the settings file with the other reserved names (section 11) |

---

## 8. Concurrency with checkout and orders

Seller and admin writes take locks in the existing global order (design section 2), within a table by ascending id.
New rows in that order.

**A transaction that will update a row takes its exclusive lock first. It never upgrades from `FOR SHARE`**, and that
includes the weak lock a foreign key takes on the row it points to (2026-12-28, after the step 2 deadlock fix). So the
two store row edits, `PATCH /seller/store` and `PATCH /seller/application`, take `sellers` `FOR UPDATE`, not the
`FOR SHARE` of the first column.

The last three columns are the invitation and member operations of 6.2a, 6.2b and 5.3:

| # | Rows | Seller product, price, variant edits | Stock adjustment | Fulfilment | Admin suspend, approve, take-down | Invitation create, resend, revoke | Invitation accept | Member role change, removal |
|---|---|---|---|---|---|---|---|---|
| 0 | Invitation key (advisory lock, new; not a table row) | | | | | create and resend: shared, on the current key; revoke: none | shared, on the invitation's key | |
| 1 | `orders` | | | `FOR UPDATE` | | | | |
| 1b | `seller_orders` (new row in the table) | | | `FOR UPDATE` | | | | |
| 6 | `sellers` | `FOR SHARE` | `FOR SHARE` | `FOR SHARE` | `FOR UPDATE` | `FOR SHARE` | `FOR SHARE` | `FOR SHARE` |
| 6b | `seller_members` (new) | `FOR SHARE` (caller) | `FOR SHARE` (caller) | `FOR SHARE` (caller) | | `FOR SHARE` (caller) | none (caller not a member yet) | caller **and** target both `FOR UPDATE`, in one statement ordered by `user_id`, then re-check (section 5.3) |
| 6c | `seller_quota_guards` (new) | `FOR UPDATE` only for product create and restore | | | | `FOR UPDATE` | `FOR UPDATE` | |
| 6d | `seller_invitations` (new) | | | | | create: the `UPDATE` that closes expired open invitations for that email locks those rows; resend and revoke: the invitation `FOR UPDATE` | the invitation `FOR UPDATE` | |
| 7 | `products` | `FOR UPDATE` | `FOR SHARE` | | take-down, approve: `FOR UPDATE` | | | |
| 8 | `product_variants` | `FOR UPDATE` | `FOR UPDATE` | | | | | |
| last | `users` (one row, the new member's) | | | | | | `FOR UPDATE`, before any write (Q18, 6.2b); the D8 trigger asks for it again when the member row is inserted (5.1 rule 7) | |

"Last" in the `users` row is its place in the lock order: no operation takes another lock from this table after it. It
does not mean "at the end of the transaction". Invitation accept takes its other locks (0, 6, 6c, 6d), then the user row,
and only then writes anything (Q18).

Applications also take the `users` row lock last, through the same trigger, when they insert the owner member.
Promotions to ADMIN lock only that `users` row. The key revocation command (6.2c) takes the exclusive key lock
(position 0) first, then quota guards (6c) in ascending store id, then invitations (6d) in ascending id. The email
render takes only the shared key lock and reads rows without locking them. Every operation that takes a key lock
takes it before any row lock, so position 0 adds no deadlock.

Member removal does not lock the quota guard: it only frees a slot, so a parallel invitation can at worst see one
member too many and be refused, never exceed the limit.

What this gives, case by case (each one becomes a test in S3 or S4):

| Case | Outcome |
|---|---|
| Price change while a checkout holds the variant | The edit waits for the checkout to commit. The order keeps the old price. The next bag view shows the change |
| Checkout while a price change holds the variant | The checkout waits, rebuilds the bag from locked rows and refuses with `BAG_NEEDS_ATTENTION` (existing step 6) |
| Stock lowered while a checkout is placing a hold | Whichever locks the variant first wins. Stock never ends below the held units |
| Suspension while checkouts are running | Suspension (FOR UPDATE) waits for the checkouts' FOR SHARE locks. Checkouts after it refuse (existing rule) |
| Suspension while a seller write is running | Same wait. A write that starts after it sees SUSPENDED under its own lock and refuses with 409 `STORE_STATUS_NOT_ALLOWED` |
| Take-down while a checkout holds the product | Take-down waits. Orders already placed are unaffected |
| Two stores' fulfilment on the same order | Both lock `orders` first, so they run one after the other. The buyer order status is recomputed correctly by the second |
| Fulfilment and expiry or cancel | All lock `orders` first. Only `TO_FULFIL` store orders can ship, and expiry and cancel touch only unpaid orders |
| Two product creates at the store's product limit | Both lock the quota guard `FOR UPDATE`; the second waits, counts after the first commits and gets 409 `QUOTA_REACHED`. Checkouts in that store are not delayed (they do not touch the guard) |
| Resend, revoke and accept on one invitation | Serialized by the quota guard and the invitation row lock; the second sees the first's result (6.2b) |
| One person accepts invitations from two stores at once | Both lock the user row first (Q18), so the second sees the membership and gets 409 `ALREADY_IN_STORE` (6.2b) |
| Payment confirmation (payments stage) and a stock adjustment on one variant | Both lock the variant `FOR UPDATE`; one after the other; stock never below holds, ledger sum kept (7.3b) |
| Membership insert and promotion of the same user to ADMIN | Both need the user row lock; one waits for the other, and the second sees the first's committed change and refuses (5.1 rule 7) |
| Key revocation and an invitation create, resend or accept that uses the key, in any store (including one with no open invitation under the key) | Both take the key lock first. The command's exclusive lock waits for the request to finish, then finds and closes what it made; a request that starts later waits for the command, then sees the revocation and is refused. No invitation made with the key stays open after the command commits (6.2c) |
| Key revocation and an email render for an invitation made with the key | The render takes the shared key lock: it finishes before the command (link, refused at accept once the command commits) or runs after it (no-link notice). No token is derived after the revocation commits (6.2c) |
| Member role change and a write by that member | The change locks the member's row `FOR UPDATE`; the member's write holds it `FOR SHARE`; one waits for the other, and the write re-checks the role under its lock (5.1 rule 4) |

Retries: `withTxRetry` (`src/shared/txRetry.ts`), used by every seller and admin write. The same rules as checkout, which
keeps its own loop: `lock_timeout` 5 s, `statement_timeout` 15 s, a new transaction per attempt, repeats only a deadlock,
serialization failure or lock timeout, 3 tries, then 503 `BUSY` with `Retry-After: 2`. Never repeated: application errors,
unique and check violations, a statement timeout, a lost connection (the commit may have happened). The loops that pick
a new SKU prefix or slug go outside it.
