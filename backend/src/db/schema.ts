/**
 * KOVA marketplace database (PostgreSQL), defined with Drizzle ORM.
 * Money is stored in kobo (integer, N1 = 100 kobo) to avoid rounding errors.
 * Reasoning for each table: docs/database-design.md
 */
import { relations, sql } from 'drizzle-orm';
import {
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
export const sellerStatusEnum = pgEnum('seller_status', ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED']);
export const productStatusEnum = pgEnum('product_status', ['DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'ARCHIVED']);
export const couponTypeEnum = pgEnum('coupon_type', ['PERCENT', 'FIXED']);
export const shippingZoneEnum = pgEnum('shipping_zone', ['DOMESTIC', 'INTERNATIONAL']);
export const orderStatusEnum = pgEnum('order_status', [
  'PENDING_PAYMENT', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED',
]);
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
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * One table for every session or one-time token. Only a SHA-256 hash is stored.
 * Refresh tokens share a familyId: reuse of an already-rotated token revokes the family.
 */
export const authTokens = pgTable(
  'auth_tokens',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    type: authTokenTypeEnum('type').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    familyId: uuid('family_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    userAgent: text('user_agent'),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [index('auth_tokens_user_type_idx').on(t.userId, t.type), index('auth_tokens_family_idx').on(t.familyId)],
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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('sellers_status_idx').on(t.status),
    check('sellers_commission_range', sql`${t.commissionBps} BETWEEN 0 AND 10000`),
  ],
);

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

export const categories = pgTable('categories', {
  id: id(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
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
    isFeatured: boolean('is_featured').notNull().default(false),
    ratingAvg: real('rating_avg').notNull().default(0),
    reviewCount: integer('review_count').notNull().default(0),
    salesCount: integer('sales_count').notNull().default(0),
    /** Lowest active variant price, kept in sync for fast filtering and sorting */
    minPriceKobo: integer('min_price_kobo').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('products_status_category_idx').on(t.status, t.categoryId),
    index('products_seller_status_idx').on(t.sellerId, t.status),
    index('products_min_price_idx').on(t.minPriceKobo),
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
  (t) => [uniqueIndex('product_colors_product_code_idx').on(t.productId, t.code)],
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
  (t) => [uniqueIndex('product_sizes_product_code_idx').on(t.productId, t.code)],
);

/** What a buyer actually purchases: one colour + size, with its own SKU, price and stock. */
export const productVariants = pgTable(
  'product_variants',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    colorId: uuid('color_id').references(() => productColors.id, { onDelete: 'set null' }),
    sizeId: uuid('size_id').references(() => productSizes.id, { onDelete: 'set null' }),
    sku: text('sku').notNull().unique(),
    priceKobo: integer('price_kobo').notNull(),
    compareAtKobo: integer('compare_at_kobo'),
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
  ],
);

/** colorId set = photo of that colourway (drives the swatch preview). */
export const productImages = pgTable(
  'product_images',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    colorId: uuid('color_id').references(() => productColors.id, { onDelete: 'set null' }),
    url: text('url').notNull(),
    alt: text('alt').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [index('product_images_product_idx').on(t.productId)],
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
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('cart_items_cart_variant_idx').on(t.cartId, t.variantId),
    check('cart_items_qty_pos', sql`${t.quantity} > 0`),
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
  value: integer('value').notNull(),
  minSubtotalKobo: integer('min_subtotal_kobo'),
  maxUses: integer('max_uses'),
  usedCount: integer('used_count').notNull().default(0),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: createdAt(),
});

/** Delivery options, editable from admin without code changes. */
export const shippingRates = pgTable('shipping_rates', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  carrierLabel: text('carrier_label').notNull(),
  etaLabel: text('eta_label').notNull(),
  zone: shippingZoneEnum('zone').notNull(),
  priceKobo: integer('price_kobo').notNull(),
  freeOverKobo: integer('free_over_kobo'),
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
    subtotalKobo: integer('subtotal_kobo').notNull(),
    discountKobo: integer('discount_kobo').notNull().default(0),
    shippingKobo: integer('shipping_kobo').notNull(),
    vatKobo: integer('vat_kobo').notNull(),
    totalKobo: integer('total_kobo').notNull(),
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
    subtotalKobo: integer('subtotal_kobo').notNull(),
    commissionKobo: integer('commission_kobo').notNull(),
    trackingNumber: text('tracking_number'),
    shippedAt: timestamp('shipped_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('seller_orders_order_seller_idx').on(t.orderId, t.sellerId),
    index('seller_orders_seller_status_idx').on(t.sellerId, t.status),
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
    imageUrl: text('image_url'),
    unitPriceKobo: integer('unit_price_kobo').notNull(),
    quantity: integer('quantity').notNull(),
    lineTotalKobo: integer('line_total_kobo').notNull(),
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
  (t) => [index('order_events_order_created_idx').on(t.orderId, t.createdAt)],
);

export const newsletterSubscribers = pgTable('newsletter_subscribers', {
  id: id(),
  email: text('email').notNull().unique(),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// Relations (for typed nested queries)
// ---------------------------------------------------------------------------

export const usersRelations = relations(users, ({ one, many }) => ({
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
