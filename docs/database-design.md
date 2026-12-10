# KOVA database design

PostgreSQL 16, schema in `backend/src/db/schema.ts` (Drizzle). Money is **kobo** (integer). The API
converts to naira.

```mermaid
erDiagram
  users ||--o| sellers : "owns store"
  users ||--o{ auth_tokens : has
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
```

## Why each table exists

| Table | Why |
|---|---|
| users | One login for buyers, sellers and admins. `role` = CUSTOMER or ADMIN; selling is a separate store record, so a seller can also buy. |
| auth_tokens | Refresh, password-reset and email-verify tokens in one table, stored as SHA-256 hashes. `family_id` enables refresh-token reuse detection. Separate tables would duplicate identical columns. |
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
| coupons | Percent or fixed discounts with limits and dates. |
| shipping_rates | Delivery options by zone, editable from admin. |
| orders | Buyer order with snapshots of address and totals. CHECK: total = subtotal - discount + shipping + VAT. `(user_id, idempotency_key)` unique stops duplicate orders. |
| seller_orders | Per-store part of an order, with commission and tracking. |
| order_items | Snapshot of name, SKU, price at purchase. Survives product/variant deletion. |
| order_events | Status history for tracking timelines and audit. |
| newsletter_subscribers | Email signups. |

**Not created (yet):** separate `roles`, `inventory` and `wishlists` tables (no need with two roles, stock on
variants, one wishlist per user). `payments` and seller payout tables arrive in the payments phase.
