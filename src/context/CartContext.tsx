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
import {
  checkoutService,
  shippingMethodsFor,
  vatLabelFor,
  vatRateFor,
  isDomestic,
} from '@/services/checkoutService';
import { MOCK_PRODUCTS } from '@/mocks/products';
import { STORE } from '@/config/store';

const STORAGE_KEY = 'kova_cart_v1';

/** Re-read prices from the catalogue so a stored bag never shows stale amounts */
function reprice(items: CartItem[]): CartItem[] {
  return items.map((item) => {
    const product = MOCK_PRODUCTS.find((p) => p.id === item.productId);
    const variant = product?.variants.find((v) => v.id === item.variantId);
    return variant ? { ...item, unitPrice: variant.price } : item;
  });
}
const FREE_SHIPPING_THRESHOLD = STORE.freeShippingThreshold;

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
  destinationCountry: string;
  setDestinationCountry: (country: string) => void;
  applyPromoCode: (code: string) => Promise<PromoCodeResult>;
  removePromoCode: () => void;
}

const CartContext = createContext<CartContextValue | undefined>(undefined);

interface StoredCartState {
  items: CartItem[];
  promo: PromoCodeResult | null;
  shippingMethodId: ShippingMethodId;
  destinationCountry: string;
}

function readStoredCart(): StoredCartState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { items: [], promo: null, shippingMethodId: 'standard', destinationCountry: STORE.country };
    const parsed = JSON.parse(raw) as Partial<StoredCartState>;
    return {
      items: Array.isArray(parsed.items) ? reprice(parsed.items) : [],
      promo: parsed.promo ?? null,
      shippingMethodId: parsed.shippingMethodId ?? 'standard',
      destinationCountry: parsed.destinationCountry ?? STORE.country,
    };
  } catch {
    return { items: [], promo: null, shippingMethodId: 'standard', destinationCountry: STORE.country };
  }
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const initial = useMemo(() => readStoredCart(), []);
  const [items, setItems] = useState<CartItem[]>(initial.items);
  const [promo, setPromo] = useState<PromoCodeResult | null>(initial.promo);
  const [shippingMethodId, setShippingMethodId] = useState<ShippingMethodId>(
    initial.shippingMethodId
  );
  const [destinationCountry, setDestinationCountry] = useState<string>(
    initial.destinationCountry
  );
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ items, promo, shippingMethodId, destinationCountry })
      );
    } catch {
      // ignore quota errors
    }
  }, [items, promo, shippingMethodId, destinationCountry]);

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
      ? Math.round(subtotal * (promo.discountPercent / 100))
      : 0;
    const available = shippingMethodsFor(destinationCountry);
    const method = available.find((m) => m.id === shippingMethodId) ?? available[0];
    const shippingCost =
      items.length === 0
        ? 0
        : method.freeOverAmount && subtotal >= method.freeOverAmount
          ? 0
          : method.price;
    const taxable = Math.max(0, subtotal - discountAmount);
    const taxAmount = Math.round(taxable * vatRateFor(destinationCountry));
    const total = taxable + shippingCost + taxAmount;
    const international = !isDomestic(destinationCountry);
    const amountToFreeShipping = international
      ? 0
      : Math.max(0, FREE_SHIPPING_THRESHOLD - subtotal);

    return {
      subtotal,
      discountAmount,
      shippingCost,
      taxAmount,
      total,
      freeShippingThreshold: FREE_SHIPPING_THRESHOLD,
      amountToFreeShipping,
      vatLabel: vatLabelFor(destinationCountry),
      isInternational: international,
    };
  }, [items, promo, shippingMethodId, destinationCountry]);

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
        destinationCountry,
        setDestinationCountry,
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
