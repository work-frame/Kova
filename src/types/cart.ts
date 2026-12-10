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

export type ShippingMethodId = 'standard' | 'express' | 'priority';

export interface ShippingMethod {
  id: ShippingMethodId;
  name: string;
  carrier: string;
  estimatedDays: string;
  price: number;
  freeOverAmount?: number;
}

export interface CartSummary {
  subtotal: number;
  discountAmount: number;
  shippingCost: number;
  taxAmount: number;
  total: number;
  freeShippingThreshold: number;
  amountToFreeShipping: number;
}
