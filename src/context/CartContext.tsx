import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  CartItem,
  CartSummary,
  Product,
  ProductVariant,
  PromoCodeResult,
  ShippingMethodId,
} from '@/types';
import { checkoutService, SHIPPING_METHODS } from '@/services/checkoutService';

const STORAGE_KEY = 'kova_cart_v1';
const FREE_SHIPPING_THRESHOLD = 250;

interface CartContextValue {
  items: CartItem[];
  itemCount: number;
  promo: PromoCodeResult | null;
  shippingMethodId: ShippingMethodId;
  summary: CartSummary;
  isDrawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  addItem: (
    product: Product,
    variant: ProductVariant,
    quantity?: number,
    options?: { openDrawer?: boolean }
  ) => void;
  updateQuantity: (itemId: string, quantity: number) => void;
  removeItem: (itemId: string) => void;
  clearCart: () => void;
  setShippingMethodId: (id: ShippingMethodId) => void;
  applyPromoCode: (code: string) => Promise<PromoCodeResult>;
  removePromoCode: () => void;
}

const CartContext = createContext<CartContextValue | undefined>(undefined);

interface StoredCartState {
  items: CartItem[];
  promo: PromoCodeResult | null;
  shippingMethodId: ShippingMethodId;
}

function readStoredCart(): StoredCartState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { items: [], promo: null, shippingMethodId: 'standard' };
    const parsed = JSON.parse(raw) as Partial<StoredCartState>;
    return {
      items: Array.isArray(parsed.items) ? parsed.items : [],
      promo: parsed.promo ?? null,
      shippingMethodId: parsed.shippingMethodId ?? 'standard',
    };
  } catch {
    return { items: [], promo: null, shippingMethodId: 'standard' };
  }
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const initial = useMemo(() => readStoredCart(), []);
  const [items, setItems] = useState<CartItem[]>(initial.items);
  const [promo, setPromo] = useState<PromoCodeResult | null>(initial.promo);
  const [shippingMethodId, setShippingMethodId] = useState<ShippingMethodId>(
    initial.shippingMethodId
  );
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ items, promo, shippingMethodId })
      );
    } catch {
      // ignore quota errors
    }
  }, [items, promo, shippingMethodId]);

  const openDrawer = useCallback(() => setIsDrawerOpen(true), []);
  const closeDrawer = useCallback(() => setIsDrawerOpen(false), []);

  const addItem = useCallback(
    (
      product: Product,
      variant: ProductVariant,
      quantity = 1,
      options?: { openDrawer?: boolean }
    ) => {
      const color = product.colors.find((c) => c.id === variant.colorId);
      const size = product.sizes.find((s) => s.id === variant.sizeId);
      const compositeId = `${product.id}__${variant.id}`;

      setItems((prev) => {
        const existing = prev.find((i) => i.id === compositeId);
        if (existing) {
          return prev.map((i) =>
            i.id === compositeId
              ? {
                  ...i,
                  quantity: Math.min(i.quantity + quantity, variant.stock),
                }
              : i
          );
        }
        const nextItem: CartItem = {
          id: compositeId,
          productId: product.id,
          slug: product.slug,
          name: product.name,
          categoryName: product.categoryName,
          image: color?.image ?? product.images[0],
          variantId: variant.id,
          sku: variant.sku,
          colorName: color?.name ?? 'Standard',
          colorHex: color?.hex ?? '#141413',
          sizeLabel: size?.label ?? 'Standard',
          unitPrice: variant.price,
          compareAtPrice: variant.compareAtPrice,
          quantity: Math.min(quantity, variant.stock),
          maxStock: variant.stock,
        };
        return [...prev, nextItem];
      });

      if (options?.openDrawer !== false) {
        setIsDrawerOpen(true);
      }
    },
    []
  );

  const updateQuantity = useCallback((itemId: string, quantity: number) => {
    setItems((prev) => {
      if (quantity <= 0) return prev.filter((i) => i.id !== itemId);
      return prev.map((i) =>
        i.id === itemId
          ? { ...i, quantity: Math.min(quantity, i.maxStock) }
          : i
      );
    });
  }, []);

  const removeItem = useCallback((itemId: string) => {
    setItems((prev) => prev.filter((i) => i.id !== itemId));
  }, []);

  const clearCart = useCallback(() => {
    setItems([]);
    setPromo(null);
  }, []);

  const applyPromoCode = useCallback(async (code: string) => {
    const res = await checkoutService.validatePromoCode(code);
    setPromo(res.data);
    return res.data;
  }, []);

  const removePromoCode = useCallback(() => setPromo(null), []);

  const itemCount = useMemo(
    () => items.reduce((sum, i) => sum + i.quantity, 0),
    [items]
  );

  const summary = useMemo<CartSummary>(() => {
    const subtotal = items.reduce(
      (sum, i) => sum + i.unitPrice * i.quantity,
      0
    );
    const discountAmount = promo
      ? Math.round(subtotal * (promo.discountPercent / 100) * 100) / 100
      : 0;
    const method =
      SHIPPING_METHODS.find((m) => m.id === shippingMethodId) ??
      SHIPPING_METHODS[0];
    const shippingCost =
      items.length === 0
        ? 0
        : method.freeOverAmount && subtotal >= method.freeOverAmount
          ? 0
          : method.price;
    const taxable = Math.max(0, subtotal - discountAmount);
    const taxAmount = Math.round(taxable * 0.085 * 100) / 100;
    const total = Math.round((taxable + shippingCost + taxAmount) * 100) / 100;
    const amountToFreeShipping = Math.max(
      0,
      FREE_SHIPPING_THRESHOLD - subtotal
    );

    return {
      subtotal,
      discountAmount,
      shippingCost,
      taxAmount,
      total,
      freeShippingThreshold: FREE_SHIPPING_THRESHOLD,
      amountToFreeShipping,
    };
  }, [items, promo, shippingMethodId]);

  return (
    <CartContext.Provider
      value={{
        items,
        itemCount,
        promo,
        shippingMethodId,
        summary,
        isDrawerOpen,
        openDrawer,
        closeDrawer,
        addItem,
        updateQuantity,
        removeItem,
        clearCart,
        setShippingMethodId,
        applyPromoCode,
        removePromoCode,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within CartProvider');
  return ctx;
}
