import { and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { STORE } from '../../config/store.js';
import { AppError } from '../../shared/errors.js';
import { toKobo, toNaira } from '../../shared/money.js';
import { allocate, couponDiscount, deliveryFor, isDomestic, vatFor, vatLabel } from './pricing.js';

/**
 * The bag is a preview of a possible purchase (docs/bag-and-wishlist.md):
 *  - it never reserves stock or redeems coupons;
 *  - every read is rebuilt from current prices, stock and store status;
 *  - lines are grouped by store; each group carries its own delivery, discount share and VAT.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Exec = typeof db | Tx;

/**
 * The database's idea of "now" for one read. Read paths use statement_timestamp(); checkout passes its own
 * clock_timestamp() cutoff taken after its locks (design section 2). Never the transaction-start now().
 */
export async function dbNow(exec: Exec, fn: 'statement_timestamp' | 'clock_timestamp' = 'statement_timestamp'): Promise<Date> {
  const { rows } = await exec.execute(fn === 'clock_timestamp' ? sql`SELECT clock_timestamp() AS t` : sql`SELECT statement_timestamp() AS t`);
  return new Date(rows[0].t as string | Date);
}

/** Units available to sell at `at`: stock minus unexpired active holds (SQL function from migration 0005). */
export const availableAt = (at: Date) => sql<number>`variant_available(${s.productVariants.id}, ${at.toISOString()}::timestamptz)`;

export type LineStatus = 'ok' | 'price_changed' | 'insufficient_stock' | 'sold_out' | 'unavailable';
const PURCHASABLE: LineStatus[] = ['ok', 'price_changed', 'insufficient_stock'];

const err = (status: number, code: string, message: string, field?: string) =>
  new AppError(status, code, message, field ? { [field]: message } : undefined);

// ---------------------------------------------------------------------------
// Cart row (one per customer). Writes lock it so concurrent requests from one
// customer run one after another.
// ---------------------------------------------------------------------------

async function cartFor(exec: Exec, userId: string, lock = false) {
  await exec.insert(s.carts).values({ userId }).onConflictDoNothing({ target: s.carts.userId });
  const q = exec.select().from(s.carts).where(eq(s.carts.userId, userId));
  const [cart] = lock ? await q.for('update') : await q;
  return cart;
}

/** Variant with everything needed to decide whether it can be bought. */
async function variantInfo(exec: Exec, variantId: string, at: Date) {
  const [v] = await exec
    .select({
      id: s.productVariants.id, priceKobo: s.productVariants.priceKobo, available: availableAt(at),
      isActive: s.productVariants.isActive, productStatus: s.products.status, sellerStatus: s.sellers.status,
    })
    .from(s.productVariants)
    .innerJoin(s.products, eq(s.products.id, s.productVariants.productId))
    .innerJoin(s.sellers, eq(s.sellers.id, s.products.sellerId))
    .where(eq(s.productVariants.id, variantId));
  return v;
}

const onSale = (v: { isActive: boolean; productStatus: string; sellerStatus: string }) =>
  v.isActive && v.productStatus === 'ACTIVE' && v.sellerStatus === 'APPROVED';

// ---------------------------------------------------------------------------
// Reading the bag
// ---------------------------------------------------------------------------

export async function loadLines(exec: Exec, cartId: string, at: Date) {
  const rows = await exec
    .select({
      itemId: s.cartItems.id, quantity: s.cartItems.quantity, priceSeenKobo: s.cartItems.priceSeenKobo,
      variantId: s.productVariants.id, sku: s.productVariants.sku, priceKobo: s.productVariants.priceKobo,
      compareAtKobo: s.productVariants.compareAtKobo, available: availableAt(at), variantActive: s.productVariants.isActive,
      colorId: s.productVariants.colorId,
      productId: s.products.id, slug: s.products.slug, name: s.products.name, productStatus: s.products.status,
      categoryName: s.categories.name,
      sellerId: s.sellers.id, sellerSlug: s.sellers.slug, sellerName: s.sellers.storeName,
      sellerStatus: s.sellers.status, sellerUserId: s.sellers.userId,
      colorName: s.productColors.name, colorHex: s.productColors.hex, sizeLabel: s.productSizes.label,
    })
    .from(s.cartItems)
    .innerJoin(s.productVariants, eq(s.productVariants.id, s.cartItems.variantId))
    .innerJoin(s.products, eq(s.products.id, s.productVariants.productId))
    .innerJoin(s.sellers, eq(s.sellers.id, s.products.sellerId))
    .innerJoin(s.categories, eq(s.categories.id, s.products.categoryId))
    .leftJoin(s.productColors, eq(s.productColors.id, s.productVariants.colorId))
    .leftJoin(s.productSizes, eq(s.productSizes.id, s.productVariants.sizeId))
    .where(eq(s.cartItems.cartId, cartId))
    .orderBy(asc(s.cartItems.createdAt), asc(s.cartItems.id));

  const productIds = [...new Set(rows.map((r) => r.productId))];
  const images = productIds.length
    ? await exec.select().from(s.productImages).where(inArray(s.productImages.productId, productIds))
        .orderBy(asc(s.productImages.sortOrder), asc(s.productImages.id))
    : [];
  const imageFor = (productId: string, colorId: string | null) =>
    (images.find((i) => i.productId === productId && colorId && i.colorId === colorId)
      ?? images.find((i) => i.productId === productId))?.url ?? '';
  return rows.map((r) => ({ ...r, image: imageFor(r.productId, r.colorId) }));
}

type CouponCheck =
  | { ok: true; coupon: typeof s.coupons.$inferSelect; discountKobo: number; eligibleSubtotalKobo: number }
  | { ok: false; code: string; message: string; coupon?: typeof s.coupons.$inferSelect };
export type { CouponCheck };

/**
 * Preview a coupon against the bag. Reads only: never writes coupon_redemptions or used_count.
 * `groupSubtotals` is store id → purchasable subtotal (kobo).
 */
export async function checkCoupon(exec: Exec, code: string, userId: string, groupSubtotals: Map<string, number>, now: Date): Promise<CouponCheck> {
  const [coupon] = await exec.select().from(s.coupons).where(eq(s.coupons.code, code.toUpperCase()));
  if (!coupon) return { ok: false, code: 'COUPON_NOT_FOUND', message: 'This code is not valid.' };
  const fail = (c: string, message: string): CouponCheck => ({ ok: false, code: c, message, coupon });
  if (!coupon.isActive) return fail('COUPON_INACTIVE', 'This code is no longer active.');
  if (coupon.startsAt && coupon.startsAt > now) return fail('COUPON_NOT_STARTED', 'This code is not active yet.');
  if (coupon.endsAt && coupon.endsAt <= now) return fail('COUPON_EXPIRED', 'This code has expired.');

  const eligible = coupon.sellerId ? groupSubtotals.get(coupon.sellerId) ?? 0
    : [...groupSubtotals.values()].reduce((a, b) => a + b, 0);
  if (coupon.sellerId && eligible === 0) {
    const [store] = await exec.select({ name: s.sellers.storeName }).from(s.sellers).where(eq(s.sellers.id, coupon.sellerId));
    return fail('COUPON_NOT_APPLICABLE', `This code only works on items from ${store?.name ?? 'one store'}.`);
  }
  if (coupon.minSubtotalKobo && eligible < coupon.minSubtotalKobo) {
    return fail('COUPON_MIN_SUBTOTAL', `Spend at least ₦${toNaira(coupon.minSubtotalKobo).toLocaleString('en-NG')} to use this code.`);
  }

  // Live uses at `now`: confirmed, or reserved and not yet expired (design section 5). An expired
  // reservation stops counting at its expiry time, whether or not the cleanup job has run.
  const taken = sql<number>`count(*)::int`;
  const live = or(
    eq(s.couponRedemptions.status, 'CONFIRMED'),
    and(eq(s.couponRedemptions.status, 'RESERVED'), or(isNull(s.couponRedemptions.expiresAt), gt(s.couponRedemptions.expiresAt, now))),
  );
  if (coupon.maxUses !== null) {
    const [{ n }] = await exec.select({ n: taken }).from(s.couponRedemptions).where(and(eq(s.couponRedemptions.couponId, coupon.id), live));
    if (Math.max(n, coupon.usedCount) >= coupon.maxUses) return fail('COUPON_EXHAUSTED', 'This code has been fully used.');
  }
  if (coupon.maxUsesPerUser !== null) {
    const [{ n }] = await exec.select({ n: taken }).from(s.couponRedemptions)
      .where(and(eq(s.couponRedemptions.couponId, coupon.id), eq(s.couponRedemptions.userId, userId), live));
    if (n >= coupon.maxUsesPerUser) return fail('COUPON_ALREADY_USED', 'You have already used this code.');
  }
  return { ok: true, coupon, discountKobo: couponDiscount(coupon.type, coupon.value, eligible), eligibleSubtotalKobo: eligible };
}

export async function getBag(userId: string) {
  return (await computeBag(db, userId, await dbNow(db))).view;
}

/**
 * The whole bag calculation, on any connection or transaction, at time `at`. Checkout calls this inside its
 * transaction after taking its locks (design section 2, step 6) and builds the order from `internal`.
 */
export async function computeBag(exec: Exec, userId: string, at: Date) {
  const cart = await cartFor(exec, userId);
  const lines = await loadLines(exec, cart.id, at);
  const rates = await exec.select().from(s.shippingRates).where(eq(s.shippingRates.isActive, true)).orderBy(asc(s.shippingRates.sortOrder));

  const country = cart.destinationCountry;
  const zone = isDomestic(country) ? 'DOMESTIC' : 'INTERNATIONAL';
  const zoneRates = rates.filter((r) => r.zone === zone);
  const method = zoneRates.find((r) => r.code === cart.shippingRateCode) ?? zoneRates[0];

  // ---- line status
  const items = lines.map((l) => {
    const available = l.variantActive && l.productStatus === 'ACTIVE' && l.sellerStatus === 'APPROVED';
    const priceChanged = l.priceSeenKobo !== null && l.priceSeenKobo !== l.priceKobo;
    const status: LineStatus = !available ? 'unavailable'
      : l.available <= 0 ? 'sold_out'
      : l.available < l.quantity ? 'insufficient_stock'
      : priceChanged ? 'price_changed'
      : 'ok';
    return {
      l, status, priceChanged,
      view: {
        id: l.itemId,
        productId: l.productId,
        slug: l.slug,
        name: l.name,
        categoryName: l.categoryName,
        image: l.image,
        variantId: l.variantId,
        sku: l.sku,
        colorName: l.colorName ?? '',
        colorHex: l.colorHex ?? '',
        sizeLabel: l.sizeLabel ?? '',
        seller: { name: l.sellerName, slug: l.sellerSlug },
        unitPrice: toNaira(l.priceKobo),
        ...(l.compareAtKobo ? { compareAtPrice: toNaira(l.compareAtKobo) } : {}),
        ...(priceChanged ? { previousUnitPrice: toNaira(l.priceSeenKobo!) } : {}),
        quantity: l.quantity,
        // Same cap as the public catalogue: exact stock is never exposed
        maxStock: available ? Math.max(0, Math.min(l.available, STORE.maxQtyPerLine)) : 0,
        lineTotal: toNaira(l.priceKobo * l.quantity),
        status,
        ...(l.sellerUserId === userId ? { ownStore: true } : {}),
      },
    };
  });

  // ---- store groups (order of first appearance)
  const groupOrder: string[] = [];
  const bySeller = new Map<string, typeof items>();
  for (const it of items) {
    if (!bySeller.has(it.l.sellerId)) { bySeller.set(it.l.sellerId, []); groupOrder.push(it.l.sellerId); }
    bySeller.get(it.l.sellerId)!.push(it);
  }
  const subtotals = new Map(groupOrder.map((id) => [id, bySeller.get(id)!
    .filter((it) => PURCHASABLE.includes(it.status))
    .reduce((sum, it) => sum + it.l.priceKobo * it.l.quantity, 0)]));

  // ---- coupon (preview)
  let coupon = null as null | Record<string, unknown>;
  let shares = new Map<string, number>();
  let couponCheck: CouponCheck | null = null;
  if (cart.couponCode) {
    const check = await checkCoupon(exec, cart.couponCode, userId, subtotals, at);
    couponCheck = check;
    if (check.ok) {
      shares = check.coupon.sellerId
        ? new Map([[check.coupon.sellerId, check.discountKobo]])
        : allocate(check.discountKobo, groupOrder.map((key) => ({ key, subtotalKobo: subtotals.get(key)! })));
      coupon = {
        code: check.coupon.code, description: check.coupon.description, valid: true,
        type: check.coupon.type,
        ...(check.coupon.type === 'PERCENT' ? { discountPercent: check.coupon.value } : {}),
        discountAmount: toNaira(check.discountKobo),
      };
    } else {
      coupon = { code: cart.couponCode, valid: false, reason: check.code, message: check.message, discountAmount: 0 };
    }
  }

  // ---- per-store totals
  const groups = groupOrder.map((sellerId) => {
    const its = bySeller.get(sellerId)!;
    const subtotal = subtotals.get(sellerId)!;
    const discount = shares.get(sellerId) ?? 0;
    const shipping = method ? deliveryFor(method, subtotal) : 0;
    const vat = vatFor(country, subtotal - discount, shipping);
    const free = method?.freeOverKobo ?? null;
    return {
      key: sellerId,
      view: {
        seller: its[0].view.seller,
        itemIds: its.map((it) => it.view.id),
        subtotal: toNaira(subtotal),
        discount: toNaira(discount),
        shipping: toNaira(shipping),
        freeShippingThreshold: free === null ? null : toNaira(free),
        amountToFreeShipping: free === null || subtotal === 0 ? null : toNaira(Math.max(0, free - subtotal)),
        vat: toNaira(vat),
        total: toNaira(subtotal - discount + shipping + vat),
      },
      k: { sellerId, subtotal, discount, shipping, vat, total: subtotal - discount + shipping + vat },
    };
  });

  const sum = (f: (g: (typeof groups)[number]['k']) => number) => groups.reduce((a, g) => a + f(g.k), 0);
  const subtotal = sum((g) => g.subtotal), discount = sum((g) => g.discount);
  const shipping = sum((g) => g.shipping), vat = sum((g) => g.vat);

  const issues = items.filter((it) => it.status !== 'ok').map((it) => ({
    itemId: it.view.id,
    code: it.status.toUpperCase(),
    message: {
      ok: '',
      price_changed: `Price changed from ₦${it.view.previousUnitPrice?.toLocaleString('en-NG')} to ₦${it.view.unitPrice.toLocaleString('en-NG')}.`,
      insufficient_stock: `Only ${it.view.maxStock} left. Lower the quantity to continue.`,
      sold_out: 'Sold out. Remove it to continue.',
      unavailable: 'No longer available. Remove it to continue.',
    }[it.status],
  }));
  // A line can be short on stock and have a new price at once: list the price notice too
  for (const it of items) {
    if (it.priceChanged && it.status !== 'price_changed' && PURCHASABLE.includes(it.status)) {
      issues.push({ itemId: it.view.id, code: 'PRICE_CHANGED',
        message: `Price changed from ₦${it.view.previousUnitPrice?.toLocaleString('en-NG')} to ₦${it.view.unitPrice.toLocaleString('en-NG')}.` });
    }
  }
  const single = groups.length === 1 ? groups[0].view : undefined;

  const view = {
    items: items.map((it) => it.view),
    groups: groups.map((g) => g.view),
    destination: { country, isInternational: zone === 'INTERNATIONAL' },
    shippingMethod: method ? rateView(method) : null,
    shippingMethods: zoneRates.map(rateView),
    coupon,
    summary: {
      itemCount: items.filter((it) => PURCHASABLE.includes(it.status)).reduce((a, it) => a + it.l.quantity, 0),
      subtotal: toNaira(subtotal),
      discountAmount: toNaira(discount),
      shippingCost: toNaira(shipping),
      taxAmount: toNaira(vat),
      total: toNaira(subtotal - discount + shipping + vat),
      // Per-store values are in groups[]; these mirror them when the bag has one store
      freeShippingThreshold: single?.freeShippingThreshold ?? (method?.freeOverKobo ? toNaira(method.freeOverKobo) : null),
      amountToFreeShipping: single?.amountToFreeShipping ?? null,
      vatLabel: vatLabel(country),
      isInternational: zone === 'INTERNATIONAL',
    },
    issues,
    canCheckout: items.length > 0 && !!method && items.every((it) => it.status === 'ok' && !it.priceChanged),
  };
  return {
    view,
    /** Kobo values and rows for checkout; never sent to the browser */
    internal: {
      cart, method, country, couponCheck,
      lines: items.map((it) => ({ ...it.l, status: it.status, priceChanged: it.priceChanged })),
      groups: groups.map((g) => g.k),
      totals: { subtotal, discount, shipping, vat, total: subtotal - discount + shipping + vat },
    },
  };
}

const rateView = (r: typeof s.shippingRates.$inferSelect) => ({
  id: r.code, name: r.name, carrier: r.carrierLabel, estimatedDays: r.etaLabel,
  price: toNaira(r.priceKobo), ...(r.freeOverKobo !== null ? { freeOverAmount: toNaira(r.freeOverKobo) } : {}),
  zone: r.zone === 'DOMESTIC' ? 'domestic' : 'international',
});

// ---------------------------------------------------------------------------
// Changing the bag. Each write locks the customer's cart row, re-reads live
// stock and status, then returns the rebuilt bag.
// ---------------------------------------------------------------------------

export async function addItem(userId: string, variantId: string, quantity: number) {
  await db.transaction(async (tx) => {
    const cart = await cartFor(tx, userId, true);
    const v = await variantInfo(tx, variantId, await dbNow(tx));
    if (!v || !onSale(v)) throw err(404, 'ITEM_NOT_AVAILABLE', 'This item is not available.');

    const [line] = await tx.select().from(s.cartItems)
      .where(and(eq(s.cartItems.cartId, cart.id), eq(s.cartItems.variantId, variantId)));
    const already = line?.quantity ?? 0;
    const wanted = already + quantity;
    const inBag = already ? ` You already have ${already} in your bag.` : '';

    if (wanted > STORE.maxQtyPerLine) throw err(422, 'QUANTITY_LIMIT', `You can have up to ${STORE.maxQtyPerLine} of this item.${inBag}`, 'quantity');
    if (v.available <= 0) throw err(409, 'SOLD_OUT', 'This item is sold out.', 'quantity');
    if (wanted > v.available) throw err(409, 'INSUFFICIENT_STOCK', `Only ${v.available} left.${inBag}`, 'quantity');

    if (line) {
      // price_seen_kobo deliberately untouched: a pending price notice must stay visible
      await tx.update(s.cartItems).set({ quantity: wanted, updatedAt: new Date() }).where(eq(s.cartItems.id, line.id));
    } else {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.cartItems).where(eq(s.cartItems.cartId, cart.id));
      if (n >= STORE.maxBagLines) throw err(422, 'BAG_FULL', `Your bag can hold up to ${STORE.maxBagLines} different items.`);
      await tx.insert(s.cartItems).values({ cartId: cart.id, variantId, quantity, priceSeenKobo: v.priceKobo });
    }
    await tx.update(s.carts).set({ updatedAt: new Date() }).where(eq(s.carts.id, cart.id));
  });
  return getBag(userId);
}

/** The customer's own line, locked; 404 for anything else (including other customers' lines). */
async function ownLine(tx: Tx, userId: string, itemId: string) {
  const cart = await cartFor(tx, userId, true);
  const [line] = await tx.select().from(s.cartItems).where(and(eq(s.cartItems.id, itemId), eq(s.cartItems.cartId, cart.id)));
  if (!line) throw err(404, 'BAG_ITEM_NOT_FOUND', 'That item is not in your bag.');
  return { cart, line };
}

export async function setQuantity(userId: string, itemId: string, quantity: number) {
  await db.transaction(async (tx) => {
    const { cart, line } = await ownLine(tx, userId, itemId);
    const v = await variantInfo(tx, line.variantId, await dbNow(tx));
    if (!v || !onSale(v)) throw err(409, 'ITEM_NOT_AVAILABLE', 'This item is no longer available. Remove it from your bag.');
    if (v.available <= 0) throw err(409, 'SOLD_OUT', 'This item is sold out. Remove it from your bag.', 'quantity');
    if (quantity > v.available) throw err(409, 'INSUFFICIENT_STOCK', `Only ${v.available} left.`, 'quantity');
    await tx.update(s.cartItems).set({ quantity, updatedAt: new Date() }).where(eq(s.cartItems.id, line.id));
    await tx.update(s.carts).set({ updatedAt: new Date() }).where(eq(s.carts.id, cart.id));
  });
  return getBag(userId);
}

export async function removeItem(userId: string, itemId: string) {
  await db.transaction(async (tx) => {
    const { line } = await ownLine(tx, userId, itemId);
    await tx.delete(s.cartItems).where(eq(s.cartItems.id, line.id));
  });
  return getBag(userId);
}

export async function clearBag(userId: string) {
  await db.transaction(async (tx) => {
    const cart = await cartFor(tx, userId, true);
    await tx.delete(s.cartItems).where(eq(s.cartItems.cartId, cart.id));
  });
  return getBag(userId);
}

export async function setDelivery(userId: string, body: { country?: string; method?: string }) {
  await db.transaction(async (tx) => {
    const cart = await cartFor(tx, userId, true);
    const country = body.country === undefined ? cart.destinationCountry
      : isDomestic(body.country) ? STORE.country : body.country.trim();
    const zone = isDomestic(country) ? 'DOMESTIC' : 'INTERNATIONAL';
    const zoneRates = await tx.select().from(s.shippingRates)
      .where(and(eq(s.shippingRates.isActive, true), eq(s.shippingRates.zone, zone))).orderBy(asc(s.shippingRates.sortOrder));

    let code = body.method ?? cart.shippingRateCode;
    if (body.method && !zoneRates.some((r) => r.code === body.method)) {
      throw err(422, 'DELIVERY_METHOD_UNAVAILABLE', 'That delivery option is not available for this destination.', 'method');
    }
    if (!zoneRates.some((r) => r.code === code)) code = zoneRates[0]?.code ?? code; // country changed zone
    await tx.update(s.carts).set({ destinationCountry: country, shippingRateCode: code, updatedAt: new Date() }).where(eq(s.carts.id, cart.id));
  });
  return getBag(userId);
}

/** Checks the code against the current bag and stores it only if it applies. Nothing is redeemed. */
export async function applyCoupon(userId: string, code: string) {
  const cart = await cartFor(db, userId);
  const now = await dbNow(db);
  const lines = await loadLines(db, cart.id, now);
  const subtotals = new Map<string, number>();
  for (const l of lines) {
    // Same rule as getBag: sold-out and unavailable lines don't count
    subtotals.set(l.sellerId, (subtotals.get(l.sellerId) ?? 0) + (l.variantActive && l.productStatus === 'ACTIVE' && l.sellerStatus === 'APPROVED' && l.available > 0 ? l.priceKobo * l.quantity : 0));
  }
  const check = await checkCoupon(db, code, userId, subtotals, now);
  if (!check.ok) throw err(422, check.code, check.message, 'code');
  await db.update(s.carts).set({ couponCode: check.coupon.code, updatedAt: new Date() }).where(eq(s.carts.id, cart.id));
  return getBag(userId);
}

export async function removeCoupon(userId: string) {
  const cart = await cartFor(db, userId);
  await db.update(s.carts).set({ couponCode: null, updatedAt: new Date() }).where(eq(s.carts.id, cart.id));
  return getBag(userId);
}

/**
 * Accept price changes. A line is accepted only if the price the customer was shown equals the
 * current database price; if it moved again in the meantime, the notice stays.
 */
export async function acknowledgePrices(userId: string, shown: { itemId: string; unitPrice: number }[]) {
  await db.transaction(async (tx) => {
    const cart = await cartFor(tx, userId, true);
    const ids = shown.map((x) => x.itemId);
    const rows = await tx
      .select({ id: s.cartItems.id, priceKobo: s.productVariants.priceKobo })
      .from(s.cartItems)
      .innerJoin(s.productVariants, eq(s.productVariants.id, s.cartItems.variantId))
      .where(and(eq(s.cartItems.cartId, cart.id), inArray(s.cartItems.id, ids)));
    for (const row of rows) {
      const seen = shown.find((x) => x.itemId === row.id)!;
      if (toKobo(seen.unitPrice) === row.priceKobo) {
        await tx.update(s.cartItems).set({ priceSeenKobo: row.priceKobo, updatedAt: new Date() }).where(eq(s.cartItems.id, row.id));
      }
    }
  });
  return getBag(userId);
}
