import { ShippingMethodId } from './cart';

export type OrderStatus =
  | 'confirmed'
  | 'processing'
  | 'shipped'
  | 'delivered'
  | 'cancelled';

export interface ShippingAddress {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface OrderItem {
  productId: string;
  slug: string;
  name: string;
  image: string;
  sku: string;
  colorName: string;
  sizeLabel: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
}

export interface OrderTimelineStep {
  status: string;
  description: string;
  timestamp: string;
  completed: boolean;
}

export interface Order {
  id: string;
  orderNumber: string;
  createdAt: string;
  status: OrderStatus;
  items: OrderItem[];
  shippingAddress: ShippingAddress;
  shippingMethod: {
    id: ShippingMethodId;
    name: string;
    trackingNumber?: string;
    estimatedDelivery: string;
  };
  paymentSummary: {
    methodLabel: string; // Masked UI display only (e.g. "Card ending in 4242" or "Pending gateway")
    status: 'authorized' | 'pending_integration';
  };
  subtotal: number;
  discountAmount: number;
  shippingCost: number;
  taxAmount: number;
  total: number;
  timeline: OrderTimelineStep[];
}

export type PaymentMethodType = 'card' | 'apple_pay' | 'klarna';

export interface CheckoutSubmissionPayload {
  customer: {
    email: string;
    subscribeToUpdates: boolean;
  };
  shippingAddress: ShippingAddress;
  shippingMethodId: ShippingMethodId;
  paymentIntent: {
    method: PaymentMethodType;
    /** Token / clientSecret placeholder for real Stripe/Adyen integration by backend */
    paymentTokenPlaceholder?: string;
    billingSameAsShipping: boolean;
  };
  promoCode?: string;
  items: Array<{
    productId: string;
    variantId: string;
    quantity: number;
  }>;
}
