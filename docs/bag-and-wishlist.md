# Bag and wishlist (Phase 1)

Status: Phase 1 approved 2026-12-11 with multi-seller requirements. Revised after review (price acknowledgement,
quantity limit, self-purchases, discount funding). Migration `0003_bag` approved and applied; store owners buying
their own products: **allow and flag** (owner decision). Implemented in `backend/src/modules/bag/`, covered by
`tests/bag.test.ts` and `tests/pricing.test.ts`. Checkout is Phase 2 and is **not** part of this work.

## What the bag is

The bag is a **preview of a possible purchase**. It never reserves stock, never redeems a coupon, and never stores
prices as the truth. Every read rebuilds it from the database: current prices, current stock, current product and
store status. Checkout (Phase 2) repeats every check inside a transaction before it reserves anything.

## Existing design checked

| Requirement | Already in the schema | Change needed |
|---|---|---|
| Every variant keeps its store | `product_variants.product_id` → `products.seller_id` (NOT NULL, `ON DELETE RESTRICT`) | None. The store is always one join away and can't be orphaned |
| One bag per customer, mixed stores | `carts.user_id` unique; `cart_items (cart_id, variant_id)` unique; no store column on the bag | None |
| Split into store groups at checkout | `seller_orders` (one per store per order, unique `(order_id, seller_id)`), `order_items.seller_order_id` | Phase 2 adds `shipping_kobo`, `discount_kobo`, `vat_kobo` to `seller_orders` (see below). Not migrated now |
| Price-change detection | Nothing records the price the customer saw | **Add `cart_items.price_seen_kobo`** |
| Quantity limit | `quantity > 0` | **Add `quantity <= 10`**, the same limit the code enforces |
| Line edits over time | `created_at` only | **Add `cart_items.updated_at`** |
| No duplicate wishlist entries | Primary key `(user_id, product_id)` | None |
| Coupon preview without redemption | `carts.coupon_code` (text only); redemptions live in `coupon_redemptions` | None. Preview never writes to `coupon_redemptions` or `coupons.used_count` |
| Who pays for a discount | Not recorded | **Add `coupons.funded_by`, `seller_id`, `platform_share_bps`** |

### Migration `0003_bag` (approved and applied)

`price_seen_kobo` is `integer`, the same type as the authoritative `product_variants.price_kobo` (checked before
applying).

```sql
CREATE TYPE coupon_funding AS ENUM ('PLATFORM', 'SELLER', 'SHARED');

ALTER TABLE cart_items ADD COLUMN price_seen_kobo integer;
ALTER TABLE cart_items ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE cart_items ADD CONSTRAINT cart_items_qty_max CHECK (quantity <= 10);

ALTER TABLE coupons ADD COLUMN funded_by coupon_funding NOT NULL DEFAULT 'PLATFORM';
ALTER TABLE coupons ADD COLUMN seller_id uuid REFERENCES sellers(id) ON DELETE RESTRICT;
ALTER TABLE coupons ADD COLUMN platform_share_bps integer;
ALTER TABLE coupons ADD CONSTRAINT coupons_funding_scope
  CHECK (funded_by = 'PLATFORM' OR seller_id IS NOT NULL);
ALTER TABLE coupons ADD CONSTRAINT coupons_shared_split
  CHECK ((funded_by = 'SHARED') = (platform_share_bps IS NOT NULL));
ALTER TABLE coupons ADD CONSTRAINT coupons_shared_range
  CHECK (platform_share_bps IS NULL OR platform_share_bps BETWEEN 1 AND 9999);
```

Every statement is additive. Existing coupons (KOVA10, STUDIO15) become `PLATFORM`-funded and site-wide, which is
what they are today. `price_seen_kobo` is nullable so no existing row can block the migration; null means "no
notice". No bag rows exist yet, because no endpoint has written them.

## Review decisions

### 1. When `price_seen_kobo` changes

| Event | `price_seen_kobo` |
|---|---|
| A new line is created | Set to the current database price |
| `GET /bag` | **Never written.** Compared against the current price only |
| Adding more of a variant already in the bag | **Not changed.** A pending change stays visible |
| Changing the quantity | Not changed |
| `POST /bag/acknowledge-prices` | Updated, line by line, as below |

Acknowledgement body: `{ items: [{ itemId, unitPrice }] }`, the prices the customer was shown. A line is updated
only when the submitted `unitPrice` equals the **current** database price. If the price changed again after the
customer looked, that line stays flagged and the response shows the newest price. The submitted price is only
compared, never stored or charged. Checkout is blocked while any line is `price_changed`.

### 2. Quantity limit

One limit: 10 units per line, enforced by Zod, by the service and by the database check. `STORE.maxQtyPerLine`
and the check must change together, through a new migration.

### 3. Store owners buying their own products

The original proposal blocked this. That was an anti-fraud shortcut, not a business rule, so it is **withdrawn**.
Store owners can add their own products to their bag. Phase 2 will record a self-purchase flag on the store's part
of the order (`seller_orders`, via `orders.user_id = sellers.user_id`) and use it to:

- leave the sale out of `sales_count`, best-seller rankings and any promotion based on sales;
- charge no commission benefit and earn no seller rewards from it;
- list the order in the admin fraud review.

The bag marks such lines with `ownStore: true` (visible only to that owner) so the frontend can say so.
**Owner decision (2026-12-11): allow and flag.**

### 4. Who pays for a discount

`coupons.funded_by` records the source; `coupons.seller_id` limits a coupon to one store's items:

| `funded_by` | `seller_id` | Discounts | Paid by |
|---|---|---|---|
| `PLATFORM` | empty | Every store's items | KOVA |
| `PLATFORM` | set | That store's items only | KOVA |
| `SELLER` | required | That store's items only | The store |
| `SHARED` | required | That store's items only | KOVA `platform_share_bps`, the store the rest |

Phase 1 uses `seller_id` to decide which items a coupon applies to, and splits a site-wide discount across store
groups in proportion to their subtotals. The customer sees each store's discount share; the funding source stays
internal (it is not in the bag response). Phase 1 does **not** compute commissions, earnings or payouts; those are
built in the payments phase from the recorded `funded_by`, `seller_id` and `platform_share_bps`.

### 5. VAT and delivery settings

- VAT rate: `VAT_RATE_BPS` environment variable, default `750` (7.5%). VAT on delivery: `VAT_ON_DELIVERY`, default
  `false`. Neither is a final tax determination; **both must be reviewed against current Nigerian tax rules
  before launch.**
- Delivery prices and the ₦350,000 free-delivery amount live in the `shipping_rates` table (`price_kobo`,
  `free_over_kobo`), not in code. The admin phase adds screens to edit them. The storefront's hardcoded ₦350,000
  is replaced by the API value during frontend integration.

## Store groups

Lines are grouped by store. Each group has its own subtotal, discount share, delivery fee, VAT and total. The bag
total is the sum of the groups, so it always equals what the store-level orders will add up to in Phase 2.

```
Bag
├── Group: KOVA Studio      2 lines   subtotal ₦530,000   delivery ₦0 (over ₦350,000)   VAT ...
└── Group: Ikoyi Leather    1 line    subtotal ₦85,000    delivery ₦5,000               VAT ...
```

The response shows each store's name and slug only. Store ids, commission rates, contact details and exact stock
are never returned.

## Calculation (all integer kobo, rounded to the nearest kobo)

For each store group `g`:

| Step | Formula |
|---|---|
| Line total | `unit price (from the database) × quantity` |
| Group subtotal | sum of line totals for lines that can be bought (sold-out and unavailable lines are excluded) |
| Discount share | site-wide coupon: split across groups in proportion to group subtotal (leftover kobo go to the largest groups first, so shares add up exactly). Store coupon: applies to that store's group only |
| Delivery | the chosen delivery method's price, **once per store** (each store ships its own parcel); `0` if the group subtotal **before discount** reaches the method's free-delivery amount (same as the current storefront) |
| VAT | `round((group subtotal − discount share) × VAT_RATE_BPS / 10,000)` for Nigerian addresses (plus delivery if `VAT_ON_DELIVERY=true`); `0` for international (exports are zero-rated) |
| Group total | `subtotal − discount + delivery + VAT` |

Bag totals are the sums of the group values.

**VAT base.** VAT is charged on goods after discount at `VAT_RATE_BPS` (default 7.5%). Delivery is not taxed by
default, matching the current storefront. Both are settings, to be confirmed with an accountant before launch.

**Why per-store delivery:** each store dispatches its own parcel, so each parcel costs a delivery. Charging once for
the whole bag would make KOVA or one store pay for another's shipment. Free delivery is earned per store for the
same reason. Store-specific rates (a store setting its own prices) arrive with the seller portal; the calculation
already works per group, so only the rate lookup will change.

**Same-day Lagos** is offered for Nigerian destinations; Lagos-only eligibility is checked against the delivery
address at checkout, because the bag does not know the address yet.

## Coupons in the bag (preview only)

`PUT /bag/coupon` checks the code and stores it on the bag. Every bag read checks it again. Checks: exists, active,
inside its dates, minimum subtotal met, total uses not exhausted, this customer's uses not exhausted (counting
reserved and confirmed redemptions). A coupon that stops being valid is dropped from the totals with a notice.

Preview writes nothing to `coupon_redemptions` and does not change `coupons.used_count`. Phase 2 reserves the
redemption inside the checkout transaction.

Funding source is recorded on the coupon (review decision 4); payout accounting is built in the payments phase.

## Stock rules

- Adding to the bag does **not** reserve stock.
- A line's quantity can never exceed what is available. Adding more than is available returns `409 INSUFFICIENT_STOCK`.
- Most units per line: 10. Most lines per bag: 50.
- On every read each line gets a status:

| Status | Meaning | Counts in totals | Blocks checkout |
|---|---|---|---|
| `ok` | Can be bought as it is | Yes | No |
| `price_changed` | Price differs from what the customer last saw | Yes, at the new price | Until the customer acknowledges it |
| `insufficient_stock` | Fewer units left than the quantity in the bag | Yes | Yes, until the quantity is lowered |
| `sold_out` | No units left | No | Yes, until removed |
| `unavailable` | Product, variant or store no longer on sale | No | Yes, until removed |

Available quantity is shown capped at 10, the same cap as the public catalogue, so the bag can't be used to
read a store's exact stock.

## Who can do what

- Every bag and wishlist endpoint needs a signed-in account. Queries are scoped by the signed-in user; another
  customer's line id returns 404.
- A store owner can add their own products; the line is marked `ownStore: true` and Phase 2 flags the sale (see review decision 3).
- No bag endpoint returns data about other customers or other stores' inventory.

## Wishlist

- One entry per customer per product (database primary key). Adding twice keeps one entry and returns 200.
- Products are returned with their current card when on sale. A product that is unpublished, archived, or whose store
  is suspended stays in the list as `available: false` with its name and photo, so the customer can see what
  changed and remove it. Products a store deletes outright disappear from wishlists.

## Endpoints

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/bag` | | Full bag with groups, statuses, totals, delivery options |
| POST | `/bag/items` | `{ variantId, quantity }` | Adds to an existing line if the variant is already in the bag |
| PATCH | `/bag/items/:id` | `{ quantity }` | Sets the quantity |
| DELETE | `/bag/items/:id` | | |
| DELETE | `/bag` | | Empties the bag |
| PUT | `/bag/delivery` | `{ country?, method? }` | Destination country and delivery method |
| PUT | `/bag/coupon` | `{ code }` | Preview only |
| DELETE | `/bag/coupon` | | |
| POST | `/bag/acknowledge-prices` | `{ items: [{ itemId, unitPrice }] }` | Accepts prices the customer was shown, only where they still match |
| GET | `/wishlist` | | |
| POST | `/wishlist` | `{ productId }` | Idempotent |
| DELETE | `/wishlist/:productId` | | |

Writes use the `CART` rate limit (60 a minute per account); applying a coupon also uses `COUPON_APPLY` (10 per
10 minutes per account) so codes can't be guessed. Bodies are strict; a `price`, `total` or `discount`
field is rejected, not ignored.

## Error codes

| Code | Status | When |
|---|---|---|
| `ITEM_NOT_AVAILABLE` | 404 / 409 | Variant unknown, inactive, unpublished or its store not approved |
| `SOLD_OUT` | 409 | No units left |
| `INSUFFICIENT_STOCK` | 409 | More than available (message says how many are left, at most 10) |
| `QUANTITY_LIMIT` | 422 | Over 10 units in one line |
| `BAG_FULL` | 422 | Over 50 different items |
| `BAG_ITEM_NOT_FOUND` | 404 | Line not in your bag (includes other customers' lines) |
| `DELIVERY_METHOD_UNAVAILABLE` | 422 | Method inactive or wrong zone for the destination |
| `COUPON_NOT_FOUND`, `COUPON_INACTIVE`, `COUPON_NOT_STARTED`, `COUPON_EXPIRED`, `COUPON_MIN_SUBTOTAL`, `COUPON_EXHAUSTED`, `COUPON_ALREADY_USED`, `COUPON_NOT_APPLICABLE` | 422 | Coupon checks |
| `RATE_LIMITED` | 429 | `CART` (60/min) or `COUPON_APPLY` (10 per 10 min) exceeded |

## Phase 2 notes (not built now)

- Add `seller_orders.shipping_kobo`, `discount_kobo`, `vat_kobo` and a per-group total check, filled from the same
  group calculation used here.
- Record self-purchases on `seller_orders` and exclude them from `sales_count`, rankings, rewards; list them for admin review.
- Money columns are `integer` kobo (max about ₦21.4 million per value). Before checkout, decide whether order-level
  totals move to `bigint` so very large orders can't overflow.
- Checkout reruns every bag check in one transaction, reserves stock with conditional updates, reserves the coupon
  redemption, and uses an idempotency key.
