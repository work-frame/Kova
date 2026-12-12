import { asc, eq, inArray } from 'drizzle-orm';
import * as s from '../../db/schema.js';
import { toNaira } from '../../shared/money.js';
import type { Exec } from '../bag/bag.service.js';

/** Database status → storefront status (design section 9) */
export const STOREFRONT_STATUS: Record<string, string> = {
  PENDING_PAYMENT: 'awaiting_payment', PAID: 'confirmed', PROCESSING: 'processing',
  SHIPPED: 'shipped', DELIVERED: 'delivered', CANCELLED: 'cancelled', REFUNDED: 'cancelled',
};

/**
 * Customer-facing order. Never includes commission, self-purchase flags, idempotency keys or store ids.
 * Shaped like the frontend Order type, plus per-store groups and the hold expiry.
 */
export async function orderViews(exec: Exec, orderIds: string[]) {
  if (!orderIds.length) return [];
  const [orders, groups, items, events] = await Promise.all([
    exec.select().from(s.orders).where(inArray(s.orders.id, orderIds)),
    exec.select({ so: s.sellerOrders, sellerName: s.sellers.storeName, sellerSlug: s.sellers.slug })
      .from(s.sellerOrders).innerJoin(s.sellers, eq(s.sellers.id, s.sellerOrders.sellerId))
      .where(inArray(s.sellerOrders.orderId, orderIds)).orderBy(asc(s.sellers.storeName), asc(s.sellerOrders.id)),
    exec.select().from(s.orderItems).where(inArray(s.orderItems.orderId, orderIds))
      .orderBy(asc(s.orderItems.productName), asc(s.orderItems.sku), asc(s.orderItems.id)),
    exec.select().from(s.orderEvents).where(inArray(s.orderEvents.orderId, orderIds)).orderBy(asc(s.orderEvents.createdAt)),
  ]);
  const byId = new Map(orders.map((o) => {
    const og = groups.filter((g) => g.so.orderId === o.id);
    const sellerOf = new Map(og.map((g) => [g.so.id, { name: g.sellerName, slug: g.sellerSlug }]));
    return [o.id, {
      id: o.id,
      orderNumber: o.orderNumber,
      createdAt: o.createdAt.toISOString(),
      status: STOREFRONT_STATUS[o.status] ?? 'processing',
      ...(o.status === 'PENDING_PAYMENT' ? { payBy: o.reservedUntil.toISOString() } : {}),
      ...(o.cancelReason ? { cancelReason: o.cancelReason } : {}),
      // stable display order: stores by name (rows share one creation time), items grouped under their store
      items: og.flatMap((g) => items.filter((i) => i.sellerOrderId === g.so.id)).map((i) => ({
        productId: i.productId, slug: i.productSlug, name: i.productName, image: i.imageUrl ?? '', sku: i.sku,
        colorName: i.colorName ?? '', colorHex: i.colorHex ?? '', sizeLabel: i.sizeLabel ?? '',
        quantity: i.quantity, unitPrice: toNaira(i.unitPriceKobo), totalPrice: toNaira(i.lineTotalKobo),
        seller: sellerOf.get(i.sellerOrderId)!,
      })),
      groups: og.map((g) => ({
        seller: { name: g.sellerName, slug: g.sellerSlug },
        status: g.so.status.toLowerCase(),
        subtotal: toNaira(g.so.subtotalKobo), discount: toNaira(g.so.discountKobo), shipping: toNaira(g.so.shippingKobo),
        vat: toNaira(g.so.vatKobo), total: toNaira(g.so.totalKobo),
        ...(g.so.trackingNumber ? { trackingNumber: g.so.trackingNumber } : {}),
      })),
      shippingAddress: {
        firstName: o.shipFirstName, lastName: o.shipLastName, email: o.shipEmail, phone: o.shipPhone,
        addressLine1: o.shipAddressLine1, addressLine2: o.shipAddressLine2 ?? undefined, city: o.shipCity,
        state: o.shipState, postalCode: o.shipPostalCode ?? '', country: o.shipCountry,
      },
      shippingMethod: { id: o.shippingRateCode, name: o.shippingRateName, estimatedDelivery: '' },
      paymentSummary: { methodLabel: o.status === 'PENDING_PAYMENT' ? 'Awaiting payment' : '', status: 'pending_integration' },
      ...(o.couponCode ? { couponCode: o.couponCode } : {}),
      subtotal: toNaira(o.subtotalKobo),
      discountAmount: toNaira(o.discountKobo),
      shippingCost: toNaira(o.shippingKobo),
      taxAmount: toNaira(o.vatKobo),
      total: toNaira(o.totalKobo),
      timeline: events.filter((e) => e.orderId === o.id).map((e) => ({
        status: e.status, description: e.note ?? '', timestamp: e.createdAt.toISOString(), completed: true,
      })),
      canCancel: o.status === 'PENDING_PAYMENT',
    }];
  }));
  return orderIds.map((id) => byId.get(id)!).filter(Boolean);
}
