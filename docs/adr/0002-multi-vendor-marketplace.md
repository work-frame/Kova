# ADR 0002: Multi-vendor marketplace with accounts required to buy

**Date:** 2026-12-10 · **Status:** Accepted (project owner: "the way Jumia, Temu and Konga work")

## Decision
- KOVA is a marketplace. Sellers apply for a store; **admin approves stores** before they can sell.
- Sellers create products as DRAFT and submit them; **admin approves products** (PENDING_REVIEW -> ACTIVE)
  before buyers see them.
- **Buying requires an account.** No guest checkout. One bag per account, stored on the server.
- Each buyer order is split into **seller orders**, one per store. Every store sees and ships only its
  own items. Commission is taken per seller order (`sellers.commission_bps`, default 10%).
- KOVA's own range is sold by a first-party store, **KOVA Studio** (0% commission).
- Three portals in one React app: buyer storefront, `/seller`, `/admin` (role-guarded).

## Consequences
- Order totals (delivery, VAT) live on the buyer order; seller payouts are computed per seller order.
- Seller payouts, KYC and bank details arrive with the payments phase (last).
