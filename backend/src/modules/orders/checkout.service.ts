import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import { db } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { STORE } from '../../config/store.js';
import { AppError } from '../../shared/errors.js';
import { toKobo } from '../../shared/money.js';
import { sha256 } from '../../shared/crypto.js';
import { logger } from '../../shared/logger.js';
import { computeBag, dbNow, type Exec } from '../bag/bag.service.js';
import { isDomestic } from '../bag/pricing.js';
import type { CheckoutBody, InlineAddress } from './orders.schemas.js';
import { orderViews } from './orders.view.js';

/**
 * Checkout (approved design, docs/checkout-and-orders.md sections 1 and 2).
 *
 * ONE transaction:
 *   check phase   1 claim idempotency key   2 lock bag, read ids only   3 lock coupon   4 lock delivery rates (share)
 *                 5 lock stores (share) → products (share) → variants (update), each by id; read cutoff
 *                 6 build the final bag from the locked rows at the cutoff; refuse on any problem
 *   write phase   7 order → store orders → items → timeline   8 stock holds   9 coupon use
 *                10 address book, empty bag   11 outbox event   12 link idempotency key
 * Retried on deadlock, serialization failure or lock timeout (including at COMMIT).
 */

const RETRYABLE = new Set(['40P01', '40001', '55P03']);
const pgCode = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.cause?.code ?? err?.code;
};

function canonicalHash(body: CheckoutBody) {
  const canon = {
    addressId: body.addressId ?? null,
    address: body.address ? Object.fromEntries(Object.entries(body.address).sort(([a], [b]) => a.localeCompare(b))) : null,
    saveAddress: body.saveAddress ?? null,
    expectedTotal: toKobo(body.expectedTotal),
  };
  return sha256(JSON.stringify(canon));
}

const ORDER_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O, 1/I
function orderNumber(at: Date) {
  const d = at.toISOString().slice(2, 10).replace(/-/g, '');
  let tail = '';
  for (let i = 0; i < 6; i++) tail += ORDER_ALPHABET[randomInt(ORDER_ALPHABET.length)];
  return `KV-${d}-${tail}`;
}

type Result = { created: boolean; orderId: string };

export async function placeOrder(userId: string, idempotencyKey: string, body: CheckoutBody) {
  const requestHash = canonicalHash(body);
  let result: Result | undefined;
  for (let attempt = 1; ; attempt++) {
    try {
      result = await db.transaction((tx) => checkoutTransaction(tx, userId, idempotencyKey, requestHash, body));
      break;
    } catch (e) {
      if (!RETRYABLE.has(pgCode(e) ?? '')) throw e;
      if (attempt >= 3) {
        logger.warn({ code: pgCode(e), userId }, 'checkout gave up after retries');
        throw new AppError(503, 'CHECKOUT_BUSY', 'Checkout is busy right now. Please try again in a moment.').with({ retryAfterSeconds: 2 });
      }
      await new Promise((r) => setTimeout(r, 50 + randomInt(150)));
    }
  }
  const [order] = await orderViews(db, [result.orderId]);
  return { status: result.created ? 201 : 200, order };
}

async function checkoutTransaction(tx: Exec, userId: string, key: string, requestHash: string, body: CheckoutBody): Promise<Result> {
  await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
  await tx.execute(sql`SET LOCAL statement_timeout = '15s'`);

  // ---- 1. Idempotency: claim the key, or return the order it already created (section 6)
  const claimed = await tx.insert(s.idempotencyKeys)
    .values({ userId, scope: 'checkout', key, requestHash })
    .onConflictDoNothing({ target: [s.idempotencyKeys.userId, s.idempotencyKeys.scope, s.idempotencyKeys.key] })
    .returning({ id: s.idempotencyKeys.id });
  if (!claimed.length) {
    const [existing] = await tx.select().from(s.idempotencyKeys)
      .where(and(eq(s.idempotencyKeys.userId, userId), eq(s.idempotencyKeys.scope, 'checkout'), eq(s.idempotencyKeys.key, key)));
    if (existing.requestHash !== requestHash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This checkout key was already used for a different request. Start a new checkout.');
    }
    if (!existing.orderId) throw new AppError(409, 'CHECKOUT_IN_PROGRESS', 'This checkout is still being processed.');
    return { created: false, orderId: existing.orderId };
  }

  // ---- 2. Lock the bag; read only which variants it holds
  const [cart] = await tx.select().from(s.carts).where(eq(s.carts.userId, userId)).for('update');
  const lineRefs = cart ? await tx.select({ variantId: s.cartItems.variantId }).from(s.cartItems).where(eq(s.cartItems.cartId, cart.id)) : [];
  if (!cart || !lineRefs.length) throw new AppError(422, 'BAG_EMPTY', 'Your bag is empty.');

  const address = await resolveAddress(tx, userId, body);
  const destination = isDomestic(address.country) ? STORE.country : address.country.trim();
  if (destination.toLowerCase() !== cart.destinationCountry.toLowerCase()) {
    throw new AppError(409, 'DESTINATION_CHANGED', `Your bag is priced for delivery to ${cart.destinationCountry}. Update the delivery country in your bag first.`);
  }

  // ---- 3. Lock the coupon row (if any)
  if (cart.couponCode) await tx.select({ id: s.coupons.id }).from(s.coupons).where(eq(s.coupons.code, cart.couponCode)).for('update');

  // ---- 4. Lock the delivery rates of the destination's zone (share: price changes wait for us)
  const zone = isDomestic(cart.destinationCountry) ? 'DOMESTIC' : 'INTERNATIONAL';
  await tx.select({ id: s.shippingRates.id }).from(s.shippingRates).where(eq(s.shippingRates.zone, zone)).orderBy(asc(s.shippingRates.id)).for('share');

  // ---- 5. Lock stores (share) → products (share) → variants (update), each by id
  const variantIds = lineRefs.map((l) => l.variantId);
  const owners = await tx.select({ productId: s.products.id, sellerId: s.products.sellerId })
    .from(s.productVariants).innerJoin(s.products, eq(s.products.id, s.productVariants.productId))
    .where(inArray(s.productVariants.id, variantIds));
  const sellerIds = [...new Set(owners.map((o) => o.sellerId))];
  const productIds = [...new Set(owners.map((o) => o.productId))];
  await tx.select({ id: s.sellers.id }).from(s.sellers).where(inArray(s.sellers.id, sellerIds)).orderBy(asc(s.sellers.id)).for('share');
  await tx.select({ id: s.products.id }).from(s.products).where(inArray(s.products.id, productIds)).orderBy(asc(s.products.id)).for('share');
  await tx.select({ id: s.productVariants.id }).from(s.productVariants).where(inArray(s.productVariants.id, variantIds)).orderBy(asc(s.productVariants.id)).for('update');

  // ---- 5b. Cutoff: the wall clock after the last lock (never the transaction-start now())
  const cutoff = await dbNow(tx, 'clock_timestamp');

  // ---- 6. Final bag, built from the locked rows at the cutoff. The step 2 read is not reused.
  const { view: bag, internal } = await computeBag(tx, userId, cutoff);
  const lines = internal.lines;
  if (lines.some((l) => l.status === 'sold_out' || l.status === 'insufficient_stock')) {
    throw new AppError(409, 'OUT_OF_STOCK', 'Some items are no longer available in the quantity you chose.').with({ bag });
  }
  if (lines.some((l) => l.status !== 'ok' || l.priceChanged)) {
    throw new AppError(409, 'BAG_NEEDS_ATTENTION', 'Some items in your bag need your attention before you can check out.').with({ bag });
  }
  const method = internal.method;
  if (!method) throw new AppError(422, 'DELIVERY_METHOD_UNAVAILABLE', 'No delivery option is available for this destination.');
  if (method.allowedStates?.length && !method.allowedStates.some((st) => st.toLowerCase() === address.state.trim().toLowerCase())) {
    throw new AppError(422, 'DELIVERY_METHOD_UNAVAILABLE', `${method.name} is only available in ${method.allowedStates.join(', ')}. Choose another delivery option.`);
  }
  const coupon = internal.couponCheck;
  if (coupon && !coupon.ok) throw new AppError(409, coupon.code, coupon.message).with({ bag });
  if (toKobo(body.expectedTotal) !== internal.totals.total) {
    throw new AppError(409, 'TOTAL_CHANGED', 'Your total has changed. Please review your bag.').with({ bag });
  }

  // ---- write phase -------------------------------------------------------------------------------
  const holdUntil = new Date(cutoff.getTime() + STORE.reservationMinutes * 60_000);
  const [buyer] = await tx.select({ email: s.users.email }).from(s.users).where(eq(s.users.id, userId));
  const stores = await tx.select({ id: s.sellers.id, userId: s.sellers.userId, commissionBps: s.sellers.commissionBps })
    .from(s.sellers).where(inArray(s.sellers.id, sellerIds));
  const storeOf = new Map(stores.map((st) => [st.id, st]));
  const t = internal.totals;
  const appliedCoupon = coupon?.ok ? coupon.coupon : null;

  // 7. order (order number collisions are retried inside a savepoint)
  let order: typeof s.orders.$inferSelect | undefined;
  for (let i = 0; !order; i++) {
    try {
      order = await tx.transaction(async (sp) => (await sp.insert(s.orders).values({
        orderNumber: orderNumber(cutoff), userId, idempotencyKey: key,
        shipFirstName: address.firstName, shipLastName: address.lastName, shipPhone: address.phone, shipEmail: buyer.email,
        shipAddressLine1: address.addressLine1, shipAddressLine2: address.addressLine2 ?? null, shipCity: address.city,
        shipState: address.state, shipPostalCode: address.postalCode ?? null, shipCountry: destination,
        shippingRateCode: method.code, shippingRateName: method.name,
        couponCode: appliedCoupon?.code ?? null, couponFundedBy: appliedCoupon?.fundedBy ?? null,
        couponPlatformShareBps: appliedCoupon?.platformShareBps ?? null,
        vatRateBps: STORE.vatRateBps, vatOnDelivery: STORE.vatOnDelivery,
        subtotalKobo: t.subtotal, discountKobo: t.discount, shippingKobo: t.shipping, vatKobo: t.vat, totalKobo: t.total,
        reservedUntil: holdUntil,
      }).returning())[0]);
    } catch (e) {
      const msg = String((e as { cause?: { constraint?: string } })?.cause?.constraint ?? (e as { constraint?: string }).constraint ?? '');
      if (pgCode(e) === '23505' && msg.includes('order_number') && i < 3) continue;
      throw e;
    }
  }

  const soId = new Map<string, string>();
  for (const g of internal.groups) {
    const st = storeOf.get(g.sellerId)!;
    const [so] = await tx.insert(s.sellerOrders).values({
      orderId: order.id, sellerId: g.sellerId,
      subtotalKobo: g.subtotal, discountKobo: g.discount, shippingKobo: g.shipping, vatKobo: g.vat, totalKobo: g.total,
      commissionBps: st.commissionBps, isSelfPurchase: st.userId === userId,
    }).returning({ id: s.sellerOrders.id });
    soId.set(g.sellerId, so.id);
  }
  await tx.insert(s.orderItems).values(lines.map((l) => ({
    orderId: order.id, sellerOrderId: soId.get(l.sellerId)!, variantId: l.variantId, productId: l.productId,
    productSlug: l.slug, productName: l.name, sku: l.sku, colorName: l.colorName, colorHex: l.colorHex,
    sizeLabel: l.sizeLabel, imageUrl: l.image || null, unitPriceKobo: l.priceKobo, quantity: l.quantity,
    lineTotalKobo: l.priceKobo * l.quantity,
  })));
  await tx.insert(s.orderEvents).values({ orderId: order.id, status: 'PENDING_PAYMENT', actorUserId: userId, note: 'Order placed. Awaiting payment.' });

  // 8. stock holds, 9. coupon use (both reference the order created above)
  await tx.insert(s.stockReservations).values(lines.map((l) => ({
    variantId: l.variantId, orderId: order.id, quantity: l.quantity, expiresAt: holdUntil,
  })));
  if (appliedCoupon && t.discount > 0) {
    await tx.insert(s.couponRedemptions).values({
      couponId: appliedCoupon.id, userId, orderId: order.id, status: 'RESERVED', discountKobo: t.discount, expiresAt: holdUntil,
    });
  }

  // 10. address book (only with the customer's consent), then empty the bag
  if (body.address && body.saveAddress) await saveAddress(tx, userId, body.address);
  await tx.delete(s.cartItems).where(eq(s.cartItems.cartId, cart.id));
  await tx.update(s.carts).set({ couponCode: null, updatedAt: cutoff }).where(eq(s.carts.id, cart.id));

  // 11. outbox (the email request; sent later by the outbox worker), 12. link the idempotency key
  await tx.insert(s.outboxEvents).values({
    type: 'order.created', aggregateId: order.id, payload: { orderId: order.id, orderNumber: order.orderNumber, email: buyer.email },
  });
  await tx.update(s.idempotencyKeys).set({ orderId: order.id, responseStatus: 201 }).where(eq(s.idempotencyKeys.id, claimed[0].id));

  return { created: true, orderId: order.id };
}

type ShipTo = Omit<InlineAddress, 'addressLine2' | 'postalCode'> & { addressLine2?: string | null; postalCode?: string | null };

async function resolveAddress(tx: Exec, userId: string, body: CheckoutBody): Promise<ShipTo> {
  if (body.address) return body.address;
  const [row] = await tx.select().from(s.addresses).where(and(eq(s.addresses.id, body.addressId!), eq(s.addresses.userId, userId)));
  if (!row) throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found.');
  return row;
}

async function saveAddress(tx: Exec, userId: string, a: InlineAddress) {
  const [{ n }] = await tx.select({ n: count() }).from(s.addresses).where(eq(s.addresses.userId, userId));
  await tx.insert(s.addresses).values({ userId, ...a, isDefault: n === 0 });
}
