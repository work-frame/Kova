import {
  ApiResponse,
  CheckoutSubmissionPayload,
  Order,
  PromoCodeResult,
  ShippingMethod,
} from '@/types';
import { MOCK_PRODUCTS } from '@/mocks/products';
import { simulateNetworkDelay, ServiceError } from './apiClient';
import { STORE } from '@/config/store';

export const SHIPPING_METHODS: ShippingMethod[] = [
  // Courier partners are placeholders until delivery contracts are signed.
  {
    id: 'standard',
    name: 'Standard Delivery',
    carrier: 'Nationwide courier, insured',
    estimatedDays: '3-5 business days',
    price: 5000,
    freeOverAmount: STORE.freeShippingThreshold,
    zone: 'domestic',
  },
  {
    id: 'express',
    name: 'Express Delivery',
    carrier: 'Express courier, major cities',
    estimatedDays: '1-2 business days',
    price: 12000,
    zone: 'domestic',
  },
  {
    id: 'priority',
    name: 'Same-Day Lagos',
    carrier: 'KOVA dispatch rider, Lagos only',
    estimatedDays: 'Same day if ordered by 12 noon',
    price: 15000,
    zone: 'domestic',
  },
  {
    id: 'international',
    name: 'International Express',
    carrier: 'Worldwide express courier, tracked',
    estimatedDays: '5-10 business days',
    price: 95000,
    zone: 'international',
  },
];

export function isDomestic(country: string): boolean {
  return country.trim().toLowerCase() === STORE.country.toLowerCase();
}

export function shippingMethodsFor(country: string): ShippingMethod[] {
  const zone = isDomestic(country) ? 'domestic' : 'international';
  return SHIPPING_METHODS.filter((m) => m.zone === zone);
}

/** Exports are zero-rated for VAT under the Nigeria Tax Act 2025 */
export function vatRateFor(country: string): number {
  return isDomestic(country) ? STORE.vatRate : 0;
}

export function vatLabelFor(country: string): string {
  return isDomestic(country) ? STORE.vatLabel : 'VAT (0%, export)';
}

const MOCK_PROMO_CODES: Record<string, PromoCodeResult> = {
  KOVA10: {
    code: 'KOVA10',
    discountPercent: 10,
    description: '10% Studio Welcome Allowance',
  },
  STUDIO15: {
    code: 'STUDIO15',
    discountPercent: 15,
    description: '15% Trade & Architect Member Discount',
  },
};

/**
 * Checkout & Cart Calculation Service
 * Backend endpoints:
 * - POST /checkout/validate-promo
 * - POST /checkout/orders
 *
 * NOTE: Does NOT execute real card charges. Structured to hand off paymentIntent
 * to the backend payment provider (Paystack or Flutterwave, pending approval).
 */
export const checkoutService = {
  getShippingMethods(): ShippingMethod[] {
    return SHIPPING_METHODS;
  },

  async validatePromoCode(code: string): Promise<ApiResponse<PromoCodeResult>> {
    await simulateNetworkDelay(260);
    const normalized = code.trim().toUpperCase();
    const match = MOCK_PROMO_CODES[normalized];
    if (!match) {
      throw new ServiceError({
        code: 'INVALID_PROMO',
        message: 'Promo code not recognized. Try KOVA10 for frontend preview.',
        status: 400,
      });
    }
    return { data: match };
  },

  async submitOrder(
    payload: CheckoutSubmissionPayload,
    options?: { simulateError?: boolean }
  ): Promise<ApiResponse<Order>> {
    await simulateNetworkDelay(750);

    if (options?.simulateError) {
      throw new ServiceError({
        code: 'CHECKOUT_GATEWAY_UNAVAILABLE',
        message:
          'Unable to reach payment authorization service. Your card was not charged—please review and retry.',
        status: 503,
      });
    }

    const items = payload.items.map((entry) => {
      const product = MOCK_PRODUCTS.find((p) => p.id === entry.productId);
      const variant = product?.variants.find((v) => v.id === entry.variantId);
      const color = product?.colors.find((c) => c.id === variant?.colorId);
      const size = product?.sizes.find((s) => s.id === variant?.sizeId);
      const unitPrice = variant?.price ?? product?.price ?? 0;

      return {
        productId: entry.productId,
        slug: product?.slug ?? '',
        name: product?.name ?? 'KOVA Object',
        image: product?.images[0] ?? '/images/backpack-obsidian.jpg',
        sku: variant?.sku ?? product?.sku ?? 'KV-00',
        colorName: color?.name ?? 'Standard',
        sizeLabel: size?.label ?? 'Standard',
        quantity: entry.quantity,
        unitPrice,
        totalPrice: unitPrice * entry.quantity,
      };
    });

    const subtotal = items.reduce((sum, item) => sum + item.totalPrice, 0);
    const promo = payload.promoCode
      ? MOCK_PROMO_CODES[payload.promoCode.trim().toUpperCase()]
      : undefined;
    const discountAmount = promo
      ? Math.round(subtotal * (promo.discountPercent / 100))
      : 0;

    const country = payload.shippingAddress.country;
    const available = shippingMethodsFor(country);
    const method =
      available.find((m) => m.id === payload.shippingMethodId) ?? available[0];
    const shippingCost =
      method.freeOverAmount && subtotal >= method.freeOverAmount ? 0 : method.price;
    const taxAmount = Math.round((subtotal - discountAmount) * vatRateFor(country));
    const total = subtotal - discountAmount + shippingCost + taxAmount;

    const orderNum = `KV-2026-${Math.floor(1000 + Math.random() * 9000)}`;
    const methodLabels: Record<CheckoutSubmissionPayload['paymentIntent']['method'], string> = {
      card: 'Card (payment provider pending)',
      bank_transfer: 'Bank transfer (payment provider pending)',
      ussd: 'USSD (payment provider pending)',
    };

    const order: Order = {
      id: `ord-${Date.now()}`,
      orderNumber: orderNum,
      createdAt: new Date().toISOString(),
      status: 'confirmed',
      items,
      shippingAddress: payload.shippingAddress,
      shippingMethod: {
        id: method.id,
        name: method.name,
        estimatedDelivery: method.estimatedDays,
      },
      paymentSummary: {
        methodLabel: methodLabels[payload.paymentIntent.method],
        status: 'pending_integration',
      },
      subtotal,
      discountAmount,
      shippingCost,
      taxAmount,
      total,
      timeline: [
        {
          status: 'Order Request Recorded',
          description: 'Frontend checkout payload validated and ready for backend payment capture.',
          timestamp: 'Just now',
          completed: true,
        },
        {
          status: 'Fulfillment Queue',
          description: 'Awaiting dispatch from KOVA Fulfillment.',
          timestamp: 'Pending',
          completed: false,
        },
      ],
    };

    return {
      data: order,
      meta: { timestamp: new Date().toISOString() },
    };
  },
};
