/**
 * KOVA marketplace database (PostgreSQL), defined with Drizzle ORM.
 * Money is stored in kobo (integer, N1 = 100 kobo) to avoid rounding errors.
 * Reasoning for each table: docs/database-design.md
 */
import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const roleEnum = pgEnum('role', ['CUSTOMER', 'ADMIN']);
export const userStatusEnum = pgEnum('user_status', ['ACTIVE', 'SUSPENDED']);
export const authTokenTypeEnum = pgEnum('auth_token_type', ['REFRESH', 'PASSWORD_RESET', 'EMAIL_VERIFY']);
export const sellerStatusEnum = pgEnum('seller_status', ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED', 'CLOSED']);
/** Seller portal (docs/seller-portal.md, migration 0006) */
export const businessTypeEnum = pgEnum('business_type', ['INDIVIDUAL', 'REGISTERED_BUSINESS']);
export const sellerMemberRoleEnum = pgEnum('seller_member_role', ['OWNER', 'MANAGER', 'STAFF']);
export const invitationRevokeReasonEnum = pgEnum('invitation_revoke_reason', ['REVOKED', 'EXPIRED', 'REPLACED', 'KEY_REVOKED']);
export const inventoryReasonEnum = pgEnum('inventory_reason', ['OPENING', 'RESTOCK', 'CORRECTION', 'DAMAGED', 'RETURNED', 'SALE']);
export const productStatusEnum = pgEnum('product_status', ['DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'ARCHIVED']);
export const couponTypeEnum = pgEnum('coupon_type', ['PERCENT', 'FIXED']);
/** Who pays for a discount. Recorded now; payout maths is built in the payments phase. */
export const couponFundingEnum = pgEnum('coupon_funding', ['PLATFORM', 'SELLER', 'SHARED']);
export const stockReservationStatusEnum = pgEnum('stock_reservation_status', ['ACTIVE', 'CONSUMED', 'RELEASED']);
/** SKIPPED: deliberately not sent because the email no longer applies (e.g. order.created after the order expired) */
export const outboxStatusEnum = pgEnum('outbox_status', ['PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED']);
export const shippingZoneEnum = pgEnum('shipping_zone', ['DOMESTIC', 'INTERNATIONAL']);
export const orderStatusEnum = pgEnum('order_status', [
  'PENDING_PAYMENT', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED',
]);
export const couponRedemptionStatusEnum = pgEnum('coupon_redemption_status', ['RESERVED', 'CONFIRMED', 'RELEASED']);
export const paymentStatusEnum = pgEnum('payment_status', ['INITIALIZED', 'PENDING', 'SUCCEEDED', 'FAILED', 'ABANDONED', 'REFUNDED']);
export const sellerOrderStatusEnum = pgEnum('seller_order_status', [
  'AWAITING_PAYMENT', 'TO_FULFIL', 'SHIPPED', 'DELIVERED', 'CANCELLED',
]);

// ---------------------------------------------------------------------------
// People & access
// ---------------------------------------------------------------------------

/** Everyone who logs in. Buying needs an account. A user can also own a store (sellers). */
export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  phone: text('phone'),
  role: roleEnum('role').notNull().default('CUSTOMER'),
  status: userStatusEnum('status').notNull().default('ACTIVE'),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  marketingOptIn: boolean('marketing_opt_in').notNull().default(false),
  orderUpdatesEmail: boolean('order_updates_email').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * A signed-in device. One row per sign-in; refresh tokens rotate inside it.
 * Ending a session (logout, "sign out other devices", theft detection, password change)
 * sets revokedAt; every authenticated request checks it, so revocation is immediate.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** true = "remember me" (persistent cookie); false = browser-session cookie */
    persistent: boolean('persistent').notNull().default(false),
    userAgent: text('user_agent'),
    ip: text('ip'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason'),
    /** Last password re-entry in this session (seller portal D10, recent sign-in check) */
    reauthenticatedAt: timestamp('reauthenticated_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_active_idx').on(t.userId, t.revokedAt)],
);

/**
 * Refresh, password-reset and email-verify tokens. Only a SHA-256 hash is stored.
 * Refresh tokens belong to a session; each works once (rotation).
 */
export const authTokens = pgTable(
  'auth_tokens',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
    type: authTokenTypeEnum('type').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('auth_tokens_user_type_idx').on(t.userId, t.type), index('auth_tokens_session_idx').on(t.sessionId)],
);

/** Security-relevant actions: sign-ins, failures, session ends, password changes, admin actions. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Store the event belongs to, for the store activity view (seller portal) */
    sellerId: uuid('seller_id').references((): AnyPgColumn => sellers.id, { onDelete: 'set null' }),
    type: text('type').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_events_user_created_idx').on(t.userId, t.createdAt),
    index('audit_events_type_created_idx').on(t.type, t.createdAt),
    index('audit_events_seller_created_idx').on(t.sellerId, t.createdAt),
  ],
);

/**
 * Replay protection for operations that must not run twice (checkout, payment start).
 * Same key + same request = stored response returned; same key + different request = rejected.
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    /** Null for checkout keys: they are kept permanently (docs/checkout-and-orders.md section 6) */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    /** The order a checkout key created; a retry with the same key returns this order */
    orderId: uuid('order_id').references((): AnyPgColumn => orders.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('idempotency_keys_user_scope_key_idx').on(t.userId, t.scope, t.key),
    check('idempotency_keys_checkout_permanent', sql`${t.scope} <> 'checkout' OR ${t.expiresAt} IS NULL`),
  ],
);

export const addresses = pgTable(
  'addresses',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull().default('Delivery address'),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    phone: text('phone').notNull(),
    addressLine1: text('address_line1').notNull(),
    addressLine2: text('address_line2'),
    city: text('city').notNull(),
    state: text('state').notNull(),
    postalCode: text('postal_code'),
    country: text('country').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('addresses_user_idx').on(t.userId),
    // at most one default address per user
    uniqueIndex('addresses_one_default_idx').on(t.userId).where(sql`${t.isDefault} = true`),
  ],
);

// ---------------------------------------------------------------------------
// Sellers (seller portal)
// ---------------------------------------------------------------------------

/** A store on the marketplace. Admin approves a store before it can sell. */
export const sellers = pgTable(
  'sellers',
  {
    id: id(),
    userId: uuid('user_id').notNull().unique().references(() => users.id, { onDelete: 'restrict' }),
    storeName: text('store_name').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description'),
    logoUrl: text('logo_url'),
    contactEmail: text('contact_email').notNull(),
    contactPhone: text('contact_phone').notNull(),
    businessCity: text('business_city').notNull(),
    businessState: text('business_state').notNull(),
    /** Marketplace commission in basis points (1000 = 10%) */
    commissionBps: integer('commission_bps').notNull().default(1000),
    status: sellerStatusEnum('status').notNull().default('PENDING'),
    reviewNote: text('review_note'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    /** Start of every SKU in this store, e.g. KV (seller portal section 7.4) */
    skuPrefix: text('sku_prefix').notNull().unique(),
    businessType: businessTypeEnum('business_type'),
    businessRegNumber: text('business_reg_number'),
    termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    /** Reason for the latest reject, suspend or close */
    statusReason: text('status_reason'),
    resubmissions: integer('resubmissions').notNull().default(0),
    /** A variant with this many units available, or fewer, is low on stock (step 4, Q1) */
    lowStockThreshold: integer('low_stock_threshold').notNull().default(3),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('sellers_status_idx').on(t.status),
    check('sellers_commission_range', sql`${t.commissionBps} BETWEEN 0 AND 10000`),
    check('sellers_sku_prefix_format', sql`${t.skuPrefix} ~ '^[A-Z0-9]{2,6}$'`),
    check('sellers_resubmissions_range', sql`${t.resubmissions} BETWEEN 0 AND 3`),
    check('sellers_low_stock_threshold_range', sql`${t.lowStockThreshold} BETWEEN 0 AND 1000`),
  ],
);

/**
 * Who works for a store. A user belongs to at most one store. Exactly one OWNER per store, and it is
 * sellers.user_id (partial unique index here, deferred trigger seller_owner_check in migration 0006).
 * D8: ADMIN accounts can never be members (triggers in migration 0006).
 */
export const sellerMembers = pgTable(
  'seller_members',
  {
    sellerId: uuid('seller_id').notNull().references(() => sellers.id, { onDelete: 'restrict' }),
    userId: uuid('user_id').notNull().unique().references(() => users.id, { onDelete: 'restrict' }),
    role: sellerMemberRoleEnum('role').notNull(),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.sellerId, t.userId] }),
    uniqueIndex('seller_members_one_owner_idx').on(t.sellerId).where(sql`${t.role} = 'OWNER'`),
  ],
);

/** One row per store, only ever locked (FOR UPDATE) to serialize quota checks; never updated. */
export const sellerQuotaGuards = pgTable('seller_quota_guards', {
  sellerId: uuid('seller_id').primaryKey().references(() => sellers.id, { onDelete: 'cascade' }),
});

/** Invitation token keys withdrawn after a suspected leak (seller portal 6.2c). */
export const invitationKeyRevocations = pgTable(
  'invitation_key_revocations',
  {
    keyId: text('key_id').primaryKey(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    reason: text('reason').notNull(),
    operator: text('operator').notNull(),
    invitationsRevoked: integer('invitations_revoked').notNull().default(0),
  },
  (t) => [check('invitation_key_revocations_count_nonneg', sql`${t.invitationsRevoked} >= 0`)],
);

/** Store invitations. Only the SHA-256 of the emailed token is stored; the token is derived again when sending. */
export const sellerInvitations = pgTable(
  'seller_invitations',
  {
    id: id(),
    sellerId: uuid('seller_id').notNull().references(() => sellers.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: sellerMemberRoleEnum('role').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    tokenKeyId: text('token_key_id').notNull(),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedBy: uuid('accepted_by').references(() => users.id, { onDelete: 'set null' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokeReason: invitationRevokeReasonEnum('revoke_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    check('seller_invitations_not_owner', sql`${t.role} <> 'OWNER'`),
    check('seller_invitations_email_lower', sql`${t.email} = lower(${t.email})`),
    check('seller_invitations_revoke_pair', sql`(${t.revokedAt} IS NULL) = (${t.revokeReason} IS NULL)`),
    check('seller_invitations_accept_or_revoke', sql`NOT (${t.acceptedAt} IS NOT NULL AND ${t.revokedAt} IS NOT NULL)`),
    uniqueIndex('seller_invitations_one_open_idx').on(t.sellerId, t.email)
      .where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
  ],
);

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

export const categories = pgTable('categories', {
  id: id(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  /** Short label shown above the category name, e.g. "Daily Transit" */
  eyebrow: text('eyebrow'),
  description: text('description'),
  imageUrl: text('image_url'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Sellers create products; admin approves them (PENDING_REVIEW -> ACTIVE) before buyers see them.
 * Products are archived, never hard-deleted, so past orders keep their history.
 */
export const products = pgTable(
  'products',
  {
    id: id(),
    sellerId: uuid('seller_id').notNull().references(() => sellers.id, { onDelete: 'restrict' }),
    categoryId: uuid('category_id').notNull().references(() => categories.id, { onDelete: 'restrict' }),
    slug: text('slug').notNull().unique(),
    /** Model code shared by all variants, e.g. KV-CR-01. Variant SKUs extend it. */
    sku: text('sku').unique(),
    name: text('name').notNull(),
    subtitle: text('subtitle').notNull(),
    description: text('description').notNull(),
    editorialNote: text('editorial_note'),
    badge: text('badge'),
    materials: text('materials').array().notNull().default(sql`'{}'::text[]`),
    careInstructions: text('care_instructions').array().notNull().default(sql`'{}'::text[]`),
    specifications: jsonb('specifications').$type<{ label: string; value: string }[]>().notNull().default([]),
    status: productStatusEnum('status').notNull().default('DRAFT'),
    reviewNote: text('review_note'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    isFeatured: boolean('is_featured').notNull().default(false),
    /** Merchandising flags set by admins. Best sellers switch to real sales data once orders exist. */
    isTrending: boolean('is_trending').notNull().default(false),
    isBestSeller: boolean('is_best_seller').notNull().default(false),
    ratingAvg: real('rating_avg').notNull().default(0),
    reviewCount: integer('review_count').notNull().default(0),
    salesCount: integer('sales_count').notNull().default(0),
    /** Lowest active variant price, kept in sync for fast filtering and sorting */
    minPriceKobo: bigint('min_price_kobo', { mode: 'number' }).notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('products_status_category_idx').on(t.status, t.categoryId),
    index('products_seller_status_idx').on(t.sellerId, t.status),
    index('products_min_price_idx').on(t.minPriceKobo),
    index('products_created_idx').on(t.createdAt),
  ],
);

export const productColors = pgTable(
  'product_colors',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    hex: text('hex').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    uniqueIndex('product_colors_product_code_idx').on(t.productId, t.code),
    // target of the composite keys that tie variants and images to their own product's colours
    unique('product_colors_product_id_uq').on(t.productId, t.id),
  ],
);

export const productSizes = pgTable(
  'product_sizes',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    label: text('label').notNull(),
    detail: text('detail'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    uniqueIndex('product_sizes_product_code_idx').on(t.productId, t.code),
    unique('product_sizes_product_id_uq').on(t.productId, t.id),
  ],
);

/** What a buyer actually purchases: one colour + size, with its own SKU, price and stock. */
export const productVariants = pgTable(
  'product_variants',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    /**
     * Composite keys (product_id, color_id) and (product_id, size_id) to the same product's colours and sizes,
     * ON DELETE SET NULL (color_id) / (size_id). Hand-written in migration 0006: Drizzle can't express the column list.
     */
    colorId: uuid('color_id'),
    sizeId: uuid('size_id'),
    sku: text('sku').notNull().unique(),
    priceKobo: bigint('price_kobo', { mode: 'number' }).notNull(),
    compareAtKobo: bigint('compare_at_kobo', { mode: 'number' }),
    /** Units available to sell. Checkout decrements it inside a transaction. */
    stock: integer('stock').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('product_variants_product_idx').on(t.productId),
    // NULLS NOT DISTINCT: a product without sizes still can't have two variants of one colour
    unique('product_variants_combo_uq').on(t.productId, t.colorId, t.sizeId).nullsNotDistinct(),
    check('product_variants_stock_nonneg', sql`${t.stock} >= 0`),
    check('product_variants_price_pos', sql`${t.priceKobo} > 0`),
    // Backstop for the configurable MAX_UNIT_PRICE_KOBO setting (₦1 billion per unit)
    check('product_variants_price_ceiling', sql`${t.priceKobo} <= 100000000000`),
  ],
);

/** colorId set = photo of that colourway (drives the swatch preview). */
export const productImages = pgTable(
  'product_images',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    /** Composite key (product_id, color_id) to the same product's colour, ON DELETE SET NULL (color_id); migration 0006 */
    colorId: uuid('color_id'),
    url: text('url').notNull(),
    alt: text('alt').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [index('product_images_product_idx').on(t.productId)],
);

/**
 * Stock ledger: one row per stock change, never updated or deleted (append-only and TRUNCATE triggers in
 * migration 0006). Every foreign key is RESTRICT. The store must be the variant's product's store (trigger).
 */
export const inventoryMovements = pgTable(
  'inventory_movements',
  {
    id: id(),
    variantId: uuid('variant_id').notNull().references(() => productVariants.id, { onDelete: 'restrict' }),
    sellerId: uuid('seller_id').notNull().references(() => sellers.id, { onDelete: 'restrict' }),
    delta: integer('delta').notNull(),
    stockAfter: integer('stock_after').notNull(),
    reason: inventoryReasonEnum('reason').notNull(),
    note: text('note'),
    /** Null for system writes (OPENING backfill, SALE) */
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'restrict' }),
    /** SALE rows only */
    orderId: uuid('order_id').references((): AnyPgColumn => orders.id, { onDelete: 'restrict' }),
    /** 1, 2, 3 for each variant: the order of the ledger. Always set by a trigger (migration 0008); a sent value is replaced. */
    movementNo: integer('movement_no').notNull().default(1),
    /** The Idempotency-Key of a stock adjustment, kept for ever. Null for system rows. */
    requestId: uuid('request_id'),
    /** For people to read. Never used for ordering. */
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('inventory_movements_variant_no_idx').on(t.variantId, t.movementNo),
    uniqueIndex('inventory_movements_seller_request_idx').on(t.sellerId, t.requestId),
    index('inventory_movements_variant_created_idx').on(t.variantId, t.createdAt),
    index('inventory_movements_seller_created_idx').on(t.sellerId, t.createdAt),
    check('inventory_movements_delta_nonzero', sql`${t.delta} <> 0`),
    check('inventory_movements_stock_after_nonneg', sql`${t.stockAfter} >= 0`),
    check('inventory_movements_note_length', sql`char_length(${t.note}) <= 200`),
    check('inventory_movements_direction', sql`(${t.reason} IN ('OPENING', 'RESTOCK', 'RETURNED') AND ${t.delta} > 0)
      OR (${t.reason} IN ('DAMAGED', 'SALE') AND ${t.delta} < 0)
      OR (${t.reason} = 'CORRECTION')`),
    check('inventory_movements_sale_order', sql`(${t.reason} = 'SALE') = (${t.orderId} IS NOT NULL)`),
  ],
);

export const reviews = pgTable(
  'reviews',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    rating: integer('rating').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    isVerified: boolean('is_verified').notNull().default(false),
    isHidden: boolean('is_hidden').notNull().default(false),
    helpfulCount: integer('helpful_count').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('reviews_product_user_idx').on(t.productId, t.userId),
    check('reviews_rating_range', sql`${t.rating} BETWEEN 1 AND 5`),
  ],
);

// ---------------------------------------------------------------------------
// Shopping
// ---------------------------------------------------------------------------

/** One bag per account (buying needs an account). Destination drives delivery options and VAT. */
export const carts = pgTable('carts', {
  id: id(),
  userId: uuid('user_id').notNull().unique().references(() => users.id, { onDelete: 'cascade' }),
  destinationCountry: text('destination_country').notNull().default('Nigeria'),
  shippingRateCode: text('shipping_rate_code').notNull().default('standard'),
  couponCode: text('coupon_code'),
  updatedAt: updatedAt(),
});

export const cartItems = pgTable(
  'cart_items',
  {
    id: id(),
    cartId: uuid('cart_id').notNull().references(() => carts.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id').notNull().references(() => productVariants.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull(),
    /**
     * Unit price the customer last accepted. Written ONLY when the line is created and when the customer
     * acknowledges a change. Reads and quantity edits never touch it, so a change can't disappear unseen.
     */
    priceSeenKobo: bigint('price_seen_kobo', { mode: 'number' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('cart_items_cart_variant_idx').on(t.cartId, t.variantId),
    // Same limit as STORE.maxQtyPerLine. Changing the business rule means a new migration.
    check('cart_items_qty_pos', sql`${t.quantity} > 0`),
    check('cart_items_qty_max', sql`${t.quantity} <= 10`),
  ],
);

export const wishlistItems = pgTable(
  'wishlist_items',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.productId] })],
);

export const coupons = pgTable('coupons', {
  id: id(),
  code: text('code').notNull().unique(),
  description: text('description').notNull(),
  type: couponTypeEnum('type').notNull(),
  /** PERCENT: whole percent (10 = 10%). FIXED: kobo. */
  value: bigint('value', { mode: 'number' }).notNull(),
  minSubtotalKobo: bigint('min_subtotal_kobo', { mode: 'number' }),
  maxUses: integer('max_uses'),
  /** Per-customer limit (null = unlimited) */
  maxUsesPerUser: integer('max_uses_per_user').default(1),
  usedCount: integer('used_count').notNull().default(0),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  isActive: boolean('is_active').notNull().default(true),
  /** Who absorbs the discount. Existing coupons are KOVA-funded. */
  fundedBy: couponFundingEnum('funded_by').notNull().default('PLATFORM'),
  /** Set = the coupon only discounts this store's items. Required for SELLER and SHARED funding. */
  sellerId: uuid('seller_id').references(() => sellers.id, { onDelete: 'restrict' }),
  /** SHARED only: KOVA's part of the discount in basis points (5000 = half). The store pays the rest. */
  platformShareBps: integer('platform_share_bps'),
  createdAt: createdAt(),
}, (t) => [
  check('coupons_funding_scope', sql`${t.fundedBy} = 'PLATFORM' OR ${t.sellerId} IS NOT NULL`),
  check('coupons_shared_split', sql`(${t.fundedBy} = 'SHARED') = (${t.platformShareBps} IS NOT NULL)`),
  check('coupons_shared_range', sql`${t.platformShareBps} IS NULL OR ${t.platformShareBps} BETWEEN 1 AND 9999`),
]);

/** Coupon use per order. Reserved at checkout, confirmed on payment, released if the order is cancelled or expires. */
export const couponRedemptions = pgTable(
  'coupon_redemptions',
  {
    id: id(),
    couponId: uuid('coupon_id').notNull().references(() => coupons.id, { onDelete: 'restrict' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id').notNull().unique().references((): AnyPgColumn => orders.id, { onDelete: 'restrict' }),
    status: couponRedemptionStatusEnum('status').notNull().default('RESERVED'),
    discountKobo: bigint('discount_kobo', { mode: 'number' }).notNull(),
    /** A RESERVED use stops counting at this time (the order's hold expiry), even before cleanup runs */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('coupon_redemptions_coupon_user_idx').on(t.couponId, t.userId, t.status)],
);

/** Delivery options, editable from admin without code changes. */
export const shippingRates = pgTable('shipping_rates', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  carrierLabel: text('carrier_label').notNull(),
  etaLabel: text('eta_label').notNull(),
  zone: shippingZoneEnum('zone').notNull(),
  priceKobo: bigint('price_kobo', { mode: 'number' }).notNull(),
  freeOverKobo: bigint('free_over_kobo', { mode: 'number' }),
  /** Null = everywhere in the zone. Same-day Lagos = {'Lagos'} */
  allowedStates: text('allowed_states').array(),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
});

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

/** The buyer's order. Prices, address and names are copied in, so later edits never change history. */
export const orders = pgTable(
  'orders',
  {
    id: id(),
    orderNumber: text('order_number').notNull().unique(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    status: orderStatusEnum('status').notNull().default('PENDING_PAYMENT'),
    /** Client-generated key: retrying the same checkout returns the same order */
    idempotencyKey: text('idempotency_key').notNull(),
    currency: text('currency').notNull().default('NGN'),
    shipFirstName: text('ship_first_name').notNull(),
    shipLastName: text('ship_last_name').notNull(),
    shipPhone: text('ship_phone').notNull(),
    shipEmail: text('ship_email').notNull(),
    shipAddressLine1: text('ship_address_line1').notNull(),
    shipAddressLine2: text('ship_address_line2'),
    shipCity: text('ship_city').notNull(),
    shipState: text('ship_state').notNull(),
    shipPostalCode: text('ship_postal_code'),
    shipCountry: text('ship_country').notNull(),
    shippingRateCode: text('shipping_rate_code').notNull(),
    shippingRateName: text('shipping_rate_name').notNull(),
    couponCode: text('coupon_code'),
    vatRateBps: integer('vat_rate_bps').notNull(),
    subtotalKobo: bigint('subtotal_kobo', { mode: 'number' }).notNull(),
    discountKobo: bigint('discount_kobo', { mode: 'number' }).notNull().default(0),
    shippingKobo: bigint('shipping_kobo', { mode: 'number' }).notNull(),
    vatKobo: bigint('vat_kobo', { mode: 'number' }).notNull(),
    totalKobo: bigint('total_kobo', { mode: 'number' }).notNull(),
    /** Snapshots so later setting or coupon edits can't rewrite this order's history */
    vatOnDelivery: boolean('vat_on_delivery').notNull().default(false),
    couponFundedBy: couponFundingEnum('coupon_funded_by'),
    couponPlatformShareBps: integer('coupon_platform_share_bps'),
    /** customer | payment_timeout | admin */
    cancelReason: text('cancel_reason'),
    /** Stock is held until this time; unpaid orders after it are cancelled and stock released */
    reservedUntil: timestamp('reserved_until', { withTimezone: true }).notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('orders_user_idempotency_idx').on(t.userId, t.idempotencyKey),
    index('orders_user_created_idx').on(t.userId, t.createdAt),
    index('orders_status_reserved_idx').on(t.status, t.reservedUntil),
    check(
      'orders_total_consistent',
      sql`${t.totalKobo} = ${t.subtotalKobo} - ${t.discountKobo} + ${t.shippingKobo} + ${t.vatKobo}`,
    ),
  ],
);

/** Each order is split per seller (as on Jumia/Konga): every store sees and ships only its own items. */
export const sellerOrders = pgTable(
  'seller_orders',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
    sellerId: uuid('seller_id').notNull().references(() => sellers.id, { onDelete: 'restrict' }),
    status: sellerOrderStatusEnum('status').notNull().default('AWAITING_PAYMENT'),
    subtotalKobo: bigint('subtotal_kobo', { mode: 'number' }).notNull(),
    discountKobo: bigint('discount_kobo', { mode: 'number' }).notNull().default(0),
    shippingKobo: bigint('shipping_kobo', { mode: 'number' }).notNull().default(0),
    vatKobo: bigint('vat_kobo', { mode: 'number' }).notNull().default(0),
    totalKobo: bigint('total_kobo', { mode: 'number' }).notNull().default(0),
    /** Store's commission rate at the time of sale */
    commissionBps: integer('commission_bps').notNull().default(0),
    /** Computed in the payments phase from the approved commission model; empty until then */
    commissionKobo: bigint('commission_kobo', { mode: 'number' }),
    /** Buyer is the store's owner: excluded from sales counts, rankings and rewards; listed for admin review */
    isSelfPurchase: boolean('is_self_purchase').notNull().default(false),
    trackingNumber: text('tracking_number'),
    carrier: text('carrier'),
    shippedAt: timestamp('shipped_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('seller_orders_order_seller_idx').on(t.orderId, t.sellerId),
    index('seller_orders_seller_status_idx').on(t.sellerId, t.status),
    index('seller_orders_self_purchase_idx').on(t.createdAt).where(sql`${t.isSelfPurchase}`),
    check('seller_orders_total_consistent', sql`${t.totalKobo} = ${t.subtotalKobo} - ${t.discountKobo} + ${t.shippingKobo} + ${t.vatKobo}`),
    check('seller_orders_amounts_valid', sql`${t.subtotalKobo} >= 0 AND ${t.discountKobo} BETWEEN 0 AND ${t.subtotalKobo} AND ${t.shippingKobo} >= 0 AND ${t.vatKobo} >= 0`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
    sellerOrderId: uuid('seller_order_id').notNull().references(() => sellerOrders.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id').references(() => productVariants.id, { onDelete: 'set null' }),
    productId: uuid('product_id').notNull(),
    productSlug: text('product_slug').notNull(),
    productName: text('product_name').notNull(),
    sku: text('sku').notNull(),
    colorName: text('color_name'),
    sizeLabel: text('size_label'),
    colorHex: text('color_hex'),
    imageUrl: text('image_url'),
    unitPriceKobo: bigint('unit_price_kobo', { mode: 'number' }).notNull(),
    quantity: integer('quantity').notNull(),
    lineTotalKobo: bigint('line_total_kobo', { mode: 'number' }).notNull(),
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
    check('order_items_line_total', sql`${t.lineTotalKobo} = ${t.unitPriceKobo} * ${t.quantity}`),
  ],
);

/** Status history: feeds the tracking timeline and is the audit trail. */
export const orderEvents = pgTable(
  'order_events',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
    sellerOrderId: uuid('seller_order_id'),
    status: text('status').notNull(),
    note: text('note'),
    actorUserId: uuid('actor_user_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('order_events_order_created_idx').on(t.orderId, t.createdAt),
    index('order_events_seller_order_created_idx').on(t.sellerOrderId, t.createdAt),
  ],
);

/** Payment attempts for an order (built in the payments phase). Paid only after server-side verification. */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    reference: text('reference').notNull(),
    amountKobo: bigint('amount_kobo', { mode: 'number' }).notNull(),
    currency: text('currency').notNull().default('NGN'),
    status: paymentStatusEnum('status').notNull().default('INITIALIZED'),
    providerPayload: jsonb('provider_payload'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('payments_provider_reference_idx').on(t.provider, t.reference),
    index('payments_order_idx').on(t.orderId),
    // at most one open attempt per order
    uniqueIndex('payments_one_open_per_order_idx').on(t.orderId).where(sql`${t.status} IN ('INITIALIZED', 'PENDING')`),
  ],
);

/** Every webhook received. Unique (provider, event id) makes replays harmless. */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: id(),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    signatureValid: boolean('signature_valid').notNull(),
    payloadHash: text('payload_hash').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
  },
  (t) => [uniqueIndex('webhook_events_provider_event_idx').on(t.provider, t.eventId)],
);

/** Stock held for an unpaid order. Available = stock − unexpired ACTIVE holds (see variant_available()). */
export const stockReservations = pgTable(
  'stock_reservations',
  {
    id: id(),
    variantId: uuid('variant_id').notNull().references(() => productVariants.id, { onDelete: 'restrict' }),
    orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull(),
    status: stockReservationStatusEnum('status').notNull().default('ACTIVE'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releaseReason: text('release_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('stock_reservations_order_variant_uq').on(t.orderId, t.variantId),
    index('stock_reservations_active_idx').on(t.variantId).where(sql`${t.status} = 'ACTIVE'`),
    check('stock_reservations_qty_range', sql`${t.quantity} BETWEEN 1 AND 10`),
  ],
);

/** Side effects (emails) written in the same transaction as the change; sent later by the outbox worker. */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: id(),
    type: text('type').notNull(),
    aggregateId: uuid('aggregate_id').notNull(),
    payload: jsonb('payload').notNull(),
    status: outboxStatusEnum('status').notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    leaseOwner: text('lease_owner'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: createdAt(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    /** Set only for SKIPPED: when and why the email was deliberately not sent (sent_at stays NULL) */
    skippedAt: timestamp('skipped_at', { withTimezone: true }),
    skippedReason: text('skipped_reason'),
  },
  (t) => [
    index('outbox_events_due_idx').on(t.nextAttemptAt).where(sql`${t.status} = 'PENDING'`),
    index('outbox_events_lease_idx').on(t.leaseUntil).where(sql`${t.status} = 'SENDING'`),
    check('outbox_lease_consistent', sql`(${t.status} = 'SENDING' AND ${t.leaseOwner} IS NOT NULL AND ${t.leaseUntil} IS NOT NULL) OR (${t.status} <> 'SENDING' AND ${t.leaseOwner} IS NULL AND ${t.leaseUntil} IS NULL)`),
    check('outbox_attempts_nonneg', sql`${t.attempts} >= 0`),
    // status::text, not the enum literal: the migration that adds SKIPPED cannot use the new value in the same transaction
    check('outbox_skipped_consistent', sql`(${t.status}::text = 'SKIPPED') = (${t.skippedAt} IS NOT NULL)
      AND (${t.status}::text = 'SKIPPED') = (${t.skippedReason} IS NOT NULL)
      AND (${t.status}::text <> 'SKIPPED' OR ${t.sentAt} IS NULL)`),
  ],
);

export const newsletterSubscribers = pgTable('newsletter_subscribers', {
  id: id(),
  email: text('email').notNull().unique(),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// Relations (for typed nested queries)
// ---------------------------------------------------------------------------

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  sessions: many(sessions),
  seller: one(sellers, { fields: [users.id], references: [sellers.userId] }),
  addresses: many(addresses),
  orders: many(orders),
  wishlistItems: many(wishlistItems),
}));

export const sellersRelations = relations(sellers, ({ one, many }) => ({
  user: one(users, { fields: [sellers.userId], references: [users.id] }),
  products: many(products),
  sellerOrders: many(sellerOrders),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  seller: one(sellers, { fields: [products.sellerId], references: [sellers.id] }),
  category: one(categories, { fields: [products.categoryId], references: [categories.id] }),
  colors: many(productColors),
  sizes: many(productSizes),
  variants: many(productVariants),
  images: many(productImages),
  reviews: many(reviews),
}));

export const categoriesRelations = relations(categories, ({ many }) => ({ products: many(products) }));

export const productColorsRelations = relations(productColors, ({ one }) => ({
  product: one(products, { fields: [productColors.productId], references: [products.id] }),
}));
export const productSizesRelations = relations(productSizes, ({ one }) => ({
  product: one(products, { fields: [productSizes.productId], references: [products.id] }),
}));
export const productVariantsRelations = relations(productVariants, ({ one }) => ({
  product: one(products, { fields: [productVariants.productId], references: [products.id] }),
  color: one(productColors, { fields: [productVariants.colorId], references: [productColors.id] }),
  size: one(productSizes, { fields: [productVariants.sizeId], references: [productSizes.id] }),
}));
export const productImagesRelations = relations(productImages, ({ one }) => ({
  product: one(products, { fields: [productImages.productId], references: [products.id] }),
}));
export const reviewsRelations = relations(reviews, ({ one }) => ({
  product: one(products, { fields: [reviews.productId], references: [products.id] }),
  user: one(users, { fields: [reviews.userId], references: [users.id] }),
}));

export const cartsRelations = relations(carts, ({ one, many }) => ({
  user: one(users, { fields: [carts.userId], references: [users.id] }),
  items: many(cartItems),
}));
export const cartItemsRelations = relations(cartItems, ({ one }) => ({
  cart: one(carts, { fields: [cartItems.cartId], references: [carts.id] }),
  variant: one(productVariants, { fields: [cartItems.variantId], references: [productVariants.id] }),
}));
export const wishlistItemsRelations = relations(wishlistItems, ({ one }) => ({
  user: one(users, { fields: [wishlistItems.userId], references: [users.id] }),
  product: one(products, { fields: [wishlistItems.productId], references: [products.id] }),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  user: one(users, { fields: [orders.userId], references: [users.id] }),
  sellerOrders: many(sellerOrders),
  items: many(orderItems),
  events: many(orderEvents),
}));
export const sellerOrdersRelations = relations(sellerOrders, ({ one, many }) => ({
  order: one(orders, { fields: [sellerOrders.orderId], references: [orders.id] }),
  seller: one(sellers, { fields: [sellerOrders.sellerId], references: [sellers.id] }),
  items: many(orderItems),
}));
export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, { fields: [orderItems.orderId], references: [orders.id] }),
  sellerOrder: one(sellerOrders, { fields: [orderItems.sellerOrderId], references: [sellerOrders.id] }),
}));
export const orderEventsRelations = relations(orderEvents, ({ one }) => ({
  order: one(orders, { fields: [orderEvents.orderId], references: [orders.id] }),
}));
