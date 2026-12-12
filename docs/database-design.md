# KOVA database design

PostgreSQL 16, schema in `backend/src/db/schema.ts` (Drizzle). Money is **kobo** (integer). The API
converts to naira.

```mermaid
erDiagram
  users ||--o| sellers : "owns store"
  users ||--o{ sessions : "signed in on"
  sessions ||--o{ auth_tokens : "refresh tokens"
  users ||--o{ audit_events : "security log"
  users ||--o{ idempotency_keys : has
  users ||--o{ addresses : has
  users ||--o| carts : has
  users ||--o{ wishlist_items : saves
  users ||--o{ orders : places
  users ||--o{ reviews : writes
  sellers ||--o{ products : lists
  categories ||--o{ products : groups
  products ||--o{ product_colors : has
  products ||--o{ product_sizes : has
  products ||--o{ product_variants : "sold as"
  products ||--o{ product_images : shows
  product_colors ||--o{ product_images : "colourway photo"
  product_colors ||--o{ product_variants : ""
  product_sizes ||--o{ product_variants : ""
  carts ||--o{ cart_items : contains
  product_variants ||--o{ cart_items : ""
  orders ||--o{ seller_orders : "split per store"
  sellers ||--o{ seller_orders : fulfils
  seller_orders ||--o{ order_items : contains
  orders ||--o{ order_events : timeline
  orders ||--o{ payments : "paid by"
  coupons ||--o{ coupon_redemptions : used
```

## Why each table exists

| Table | Why |
|---|---|
| users | One login for buyers, sellers and admins. `role` = CUSTOMER or ADMIN; selling is a separate store record, so a seller can also buy. |
| sessions | One row per signed-in device: expiry, persistent flag, last used, revoked time + reason. Checked on every request so revocation is immediate. |
| auth_tokens | Refresh, password-reset and email-verify tokens in one table, stored as SHA-256 hashes. Refresh tokens belong to a session and are single-use. |
| audit_events | Security log: sign-ins, failures, session ends, password changes, attack signals. |
| idempotency_keys | Replay protection for checkout and payment start: (user, scope, key) unique, request hash, saved response. |
| addresses | Address book; a partial unique index allows only one default per user. |
| sellers | Store profile, approval status, commission. |
| categories | Shop sections (Modular Carry, Technical Apparel, Desk Instruments, Travel Systems). |
| products | Listing content and status (DRAFT, PENDING_REVIEW, ACTIVE, REJECTED, ARCHIVED). Archived, never deleted. `min_price_kobo` cached for price filters. |
| product_colors / product_sizes | Options a buyer picks. |
| product_variants | What is actually bought: colour + size, unique SKU, price, stock. Stock cannot go negative (CHECK). |
| product_images | Photos; `color_id` marks a colourway photo for swatches. |
| reviews | One review per buyer per product, rating 1-5. |
| carts / cart_items | Server-side bag, one per account. |
| wishlist_items | Saved products (composite key user + product). |
| coupons | Percent or fixed discounts with total and per-customer limits and dates. |
| coupon_redemptions | One row per order using a coupon: reserved at checkout, confirmed on payment, released on cancel/expiry. |
| shipping_rates | Delivery options by zone, editable from admin. |
| orders | Buyer order with snapshots of address and totals. CHECK: total = subtotal - discount + shipping + VAT. `(user_id, idempotency_key)` unique stops duplicate orders. |
| seller_orders | Per-store part of an order, with commission and tracking. |
| order_items | Snapshot of name, SKU, price at purchase. Survives product/variant deletion. |
| order_events | Status history for tracking timelines and audit. |
| payments | Payment attempts: unique (provider, reference); partial unique index allows one open attempt per order. Paid only after server-side verification. |
| webhook_events | Every provider webhook once: unique (provider, event_id) makes replays harmless. |
| newsletter_subscribers | Email signups. |

**Not created:** separate `roles`, `inventory` and `wishlists` tables (two roles, stock on variants, one wishlist
per user). Seller payout and admin MFA tables arrive in their phases.

Migrations: `0000_init` (catalogue, shopping, orders), `0001_security_sessions` (sessions, audit, idempotency,
coupon redemptions, payments, webhook events), `0002_catalogue` (product model code `products.sku`, category
`eyebrow`, admin merchandising flags `is_trending` / `is_best_seller`, index on `products.created_at`), `0003_bag` (`cart_items.price_seen_kobo` and `updated_at`, quantity 1 to 10 check;
`coupons.funded_by` (PLATFORM, SELLER, SHARED), `seller_id`, `platform_share_bps` with consistency checks). See
[bag-and-wishlist.md](bag-and-wishlist.md).

**Catalogue visibility rule** (enforced in one place, `catalogue.service.ts`): a product is public only when its
status is ACTIVE, its seller is APPROVED and it has at least one active variant. Public stock is capped at 10 so
exact inventory is not exposed.
