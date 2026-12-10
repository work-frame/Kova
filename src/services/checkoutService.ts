import {
  ApiResponse,
  CheckoutSubmissionPayload,
  Order,
  PromoCodeResult,
  ShippingMethod,
} from '@/types';
import { MOCK_PRODUCTS } from '@/mocks/products';
import { simulateNetworkDelay, ServiceError } from './apiClient';

export const SHIPPING_METHODS: ShippingMethod[] = [
  {
    id: 'standard',
    name: 'Insured Ground Courier',
    carrier: 'UPS Carbon Neutral',
    estimatedDays: '4–6 business days',
    price: 14,
    freeOverAmount: 250,
  },
  {
    id: 'express',
    name: 'Express Air Delivery',
    carrier: 'DHL Express',
    estimatedDays: '2–3 business days',
    price: 28,
  },
  {
    id: 'priority',
    name: 'Priority Next-Day',
    carrier: 'FedEx Priority Overnight',
    estimatedDays: '1 business day',
    price: 45,
  },
];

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
 * to backend payment gateway (e.g. Stripe PaymentIntent / Adyen).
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
      ? Math.round(subtotal * (promo.discountPercent / 100) * 100) / 100
      : 0;

    const method =
      SHIPPING_METHODS.find((m) => m.id === payload.shippingMethodId) ??
      SHIPPING_METHODS[0];
    const shippingCost =
      method.freeOverAmount && subtotal >= method.freeOverAmount ? 0 : method.price;
    const taxAmount = Math.round((subtotal - discountAmount) * 0.085 * 100) / 100;
    const total = Math.round((subtotal - discountAmount + shippingCost + taxAmount) * 100) / 100;

    const orderNum = `KV-2026-${Math.floor(1000 + Math.random() * 9000)}`;
    const methodLabels: Record<CheckoutSubmissionPayload['paymentIntent']['method'], string> = {
      card: 'Card (Backend Gateway Pending)',
      apple_pay: 'Apple Pay (Pending Gateway)',
      klarna: 'Klarna Pay-in-3 (Pending Gateway)',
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
