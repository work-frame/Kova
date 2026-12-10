export interface CartItem {
  id: string; // composite productId + variantId
  productId: string;
  slug: string;
  name: string;
  categoryName: string;
  image: string;
  variantId: string;
  sku: string;
  colorName: string;
  colorHex: string;
  sizeLabel: string;
  unitPrice: number;
  compareAtPrice?: number;
  quantity: number;
  maxStock: number;
}

export interface PromoCodeResult {
  code: string;
  discountPercent: number;
  description: string;
}

export type ShippingMethodId = 'standard' | 'express' | 'priority' | 'international';
export type ShippingZone = 'domestic' | 'international';

export interface ShippingMethod {
  id: ShippingMethodId;
  name: string;
  carrier: string;
  estimatedDays: string;
  price: number;
  freeOverAmount?: number;
  zone: ShippingZone;
}

export interface CartSummary {
  subtotal: number;
  discountAmount: number;
  shippingCost: number;
  taxAmount: number;
  total: number;
  freeShippingThreshold: number;
  amountToFreeShipping: number;
  /** e.g. 'VAT (7.5%)' at home, 'VAT (0%, export)' abroad */
  vatLabel: string;
  isInternational: boolean;
}
