# Seller portal design, part 01: Seller and product lifecycle

Part of the seller portal API design, **revision 13, APPROVED by the owner 2026-12-18 (design only; each build step needs its own approval)**. Section 3.
Section numbers are shared by all parts, so a reference such as "section 6.3a" means the same section in every
file. The index, status and change history are in [`docs/seller-portal.md`](../seller-portal.md).

---

## 3. Seller lifecycle

### 3.1 Store status

```
            apply                 approve
 (none) ───────────▶ PENDING ───────────────▶ APPROVED ◀──────────┐
                       │  ▲                     │    │             │ reinstate
                reject │  │ resubmit (max 3)    │    │ suspend     │
                       ▼  │                     │    ▼             │
                     REJECTED ◀─┐               │  SUSPENDED ──────┘
                       │        │ reopen (admin, after 3 resubmissions;
                       └────────┘  resets the count, stays REJECTED)
                                                │    │
                                    close (D3)  ▼    ▼ close (D3)
                                              CLOSED (read only)
```

| Transition | Who | Rules |
|---|---|---|
| apply | Customer with verified email, no store, not a member of a store, **not an ADMIN account** (D8, section 5.4) | Only while applications are open in this deployment, which needs the whole seller **and** product review lifecycle to be operational (section 6.1a). 3 applications a day per user (rate limit). Store name and slug unique. Reserved names refused (section 11) |
| approve | Admin (or the D13 operator command, if approved) | Only with the full review checklist of 3.3. Sets the commission rate `commission_bps` (default 1000 = 10%; rate only, see 6.6b), `approved_at`, `reviewed_by`. Email to owner |
| reject | Admin | Reason required (shown to the applicant). Email to owner |
| resubmit | Owner of a REJECTED store | Edits allowed while PENDING or REJECTED. At most 3 resubmissions (`resubmissions` counts them); after the third rejection only an admin reopen allows more |
| reopen | Admin (or the D13 operator command, if approved) | Only from REJECTED with `resubmissions = 3`. Reason required (shown to the owner). Status **stays REJECTED**; `resubmissions` is reset to 0, so the owner can edit the application and resubmit up to 3 more times. The owner must resubmit; reopen never moves the store to PENDING by itself. Locks the store row `FOR UPDATE`. Audit `seller_reopened`, email `seller.reopened` to the owner. Route in section 6.6 |
| suspend | Admin | Reason required. Products disappear from the catalogue, bag and checkout at once (existing rule). Store writes stop except fulfilment of existing paid orders (D2). Email to owner |
| reinstate | Admin | Back to APPROVED. Products reappear if still ACTIVE |
| close | Owner or admin (D3) | Only when no store order of this store is in `TO_FULFIL` or `SHIPPED`, **and** none is in `AWAITING_PAYMENT` with an unexpired hold. Checked inside the closing transaction after locking the store row `FOR UPDATE` (checkouts hold it `FOR SHARE`, so no new order can appear between the check and the commit). Read only afterwards. Proposed as a new enum value |

The `AWAITING_PAYMENT` part is stricter than revision 1. Without it, a buyer could pay for an order from a store
that had already closed, leaving a paid order that nobody can ship. Holds expire within 30 minutes, so the wait is
short.

### 3.2 What a store can do in each status

| Action | PENDING | REJECTED | APPROVED | SUSPENDED | CLOSED |
|---|---|---|---|---|---|
| Read own store, products, orders, activity | yes | yes | yes | yes | yes |
| Edit application details | yes | yes | no (locked fields) | no | no |
| Edit profile (description, logo, contact) | yes | yes | yes | no | no |
| Create and edit draft products (D1) | yes | yes | yes | no | no |
| Submit products for review | no | no | yes | no | no |
| Change prices, stock, variant on/off | drafts only | drafts only | yes | no | no |
| Ship and mark delivered | n/a | n/a | yes | yes (D2) | n/a |
| Manage members | yes | yes | yes | no | no |

"Drafts" in this table means products in DRAFT or REJECTED: the seller's own work, not for sale. An ARCHIVED product
is read only.

The status is read once by the request guard and again **under a lock inside every write transaction**
(section 8), so a suspension that commits while a request is in flight still stops the write.

### 3.3 Verification in this stage

Verification here means:

- a verified email;
- business details (name, type: individual or registered business, business registration (CAC) number if
  registered, city and state, contact phone);
- the seller terms accepted, with the time stored;
- a human review by an admin, against a minimum checklist so approval is not a matter of taste.

Minimum review checklist (the admin records each item as checked in the approval request; approval is refused
if any item is unchecked, and a rejection names the failed items):

| # | Check |
|---|---|
| 1 | Store name and slug are not misleading, do not imitate a brand, KOVA or another store, and are not on the reserved list (section 11) |
| 2 | Business type matches the details given. Registration number: if one is given, it must have the CAC form (`RC`, `BN` or `IT`, then 1 to 8 digits, any letter case, optional space; stored upper case without the space). Whether a **registered business with no number** passes depends on D5, decided before build step 2, and the approve route applies that one setting (`SELLER_REG_NUMBER_REQUIRED`, default `false` per the D5 recommendation): `false` means the item passes and the audit row records "registration number not provided"; `true` means the item fails. The admin never decides this case by judgement |
| 3 | Contact email and phone are present and plausible; the owner's account email is verified |
| 4 | City and state are in Nigeria (the current delivery model) |
| 5 | The description says what the store sells, and it fits KOVA's categories |
| 6 | The applicant's account is in good standing, by a fixed test the route checks itself (the admin only confirms): `users.status` is `ACTIVE` and the email is verified. No other history disqualifies in this stage, because no account-flagging tool exists yet; the admin portal stage may add flags with their own rules. If the admin sees something worrying that the test does not cover, they reject with a reason instead of passing item 6 |

The checklist is stored with the approval in the audit row (`seller_approved`, which items were checked). The
admin portal stage may add more checks; it may not remove these.

No identity documents, bank details or tax numbers are collected in this stage. They come with payouts in the
payments stage (ADR 0002). An approved store can list and sell, and receives no money until payouts exist. D5
asks whether the CAC number is required for registered businesses now.

### 3.4 Product status

```
 DRAFT ──submit──▶ PENDING_REVIEW ──approve──▶ ACTIVE ──archive (seller)──▶ ARCHIVED
   ▲                  │                          │  ▲                          │
   │   edit           │ reject (reason)          │  │ approve                  │ restore
   └──── REJECTED ◀───┘     take down (admin) ───┘  └──── PENDING_REVIEW ◀─────┘
```

| Rule | Detail |
|---|---|
| New draft | Needs a category and a name. Subtitle and description may be empty in DRAFT and REJECTED only (Q2) |
| Submit needs | Category, name, subtitle, description, at least 1 image, at least 1 active variant with price and SKU. Store APPROVED. Admin approve runs the same checks again under the locks and also needs the store APPROVED (Q9) |
| Edits while PENDING_REVIEW | Not allowed (withdraw to DRAFT first). The admin reviews what was submitted. Stock is the one exception (step 4, Q2-A): it can be adjusted in an APPROVED store, because it is not something the review looks at |
| Edits while ACTIVE | Price, compare-at price, stock and variant on/off apply at once. Content edits: D4. The product keeps at least 1 image and a non-empty subtitle and description, else 422 `ACTIVE_PRODUCT_INCOMPLETE` (Q17) |
| New variants, colours and sizes while ACTIVE | Allowed (amendment M1-B). A new variant always starts switched off; `isActive: true` is refused with 422 `VARIANT_STARTS_INACTIVE`. The seller then switches it on with `PATCH /seller/variants/:variantId` |
| SKUs | Model and variant SKUs can change in DRAFT and REJECTED only (Q7b-A) |
| Archive | From ACTIVE, and from DRAFT and REJECTED (amendment M2-A). Drafts can be archived in PENDING, REJECTED and APPROVED stores; a live product only in an APPROVED one |
| While ARCHIVED | Read only, except restore (Q4) |
| Take down | Admin moves ACTIVE to REJECTED with a reason. Bag lines become unavailable, checkout refuses (existing rules) |
| Restore | ARCHIVED goes back through review, never straight to ACTIVE. The submit checks do not stop it; the answer lists what fails (`failedChecks`), approve refuses it, and the seller can withdraw to DRAFT and fix it (Q15) |
| Delete | Never. Products and variants are archived, so past orders and holds keep their references |
