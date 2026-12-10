import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Bookmark,
  ShoppingBag,
  Tag,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { Breadcrumbs, Button, EmptyState, Input } from '@/components/ui';
import { QuantitySelector } from '@/components/product';
import { useCart } from '@/context/CartContext';
import { useWishlist } from '@/context/WishlistContext';
import { useToast } from '@/context/ToastContext';
import { formatCurrency } from '@/utils/format';

export function CartPage() {
  const navigate = useNavigate();
  const {
    items,
    promo,
    summary,
    updateQuantity,
    removeItem,
    applyPromoCode,
    removePromoCode,
  } = useCart();
  const { isWishlisted, toggleWishlist } = useWishlist();
  const { showToast } = useToast();

  const [promoInput, setPromoInput] = useState('');
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoError, setPromoError] = useState<string | null>(null);

  const freeShippingPct = Math.min(
    100,
    Math.round((summary.subtotal / summary.freeShippingThreshold) * 100)
  );

  const handleApplyPromo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promoInput.trim()) return;
    setPromoLoading(true);
    setPromoError(null);
    try {
      const res = await applyPromoCode(promoInput);
      setPromoInput('');
      showToast({
        variant: 'success',
        title: `Promo ${res.code} applied`,
        description: res.description,
      });
    } catch (err) {
      setPromoError(err instanceof Error ? err.message : 'Invalid code');
    } finally {
      setPromoLoading(false);
    }
  };

  const handleMoveToWishlist = (itemId: string, productId: string, name: string) => {
    if (!isWishlisted(productId)) {
      toggleWishlist(productId);
    }
    removeItem(itemId);
    showToast({
      variant: 'info',
      title: 'Moved to Wishlist',
      description: name,
    });
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 sm:py-12 lg:px-10">
      <Breadcrumbs
        items={[{ label: 'Home', to: '/' }, { label: 'Shopping Bag' }]}
      />

      <div className="mt-5 border-b border-[#E2DFD7] pb-6">
        <h1 className="font-display text-3xl font-semibold tracking-tight text-[#141413]">
          Shopping Bag
        </h1>
      </div>

      {items.length === 0 ? (
        <div className="py-12">
          <EmptyState
            icon={<ShoppingBag className="h-6 w-6" />}
            title="Your bag is currently empty"
            description="Discover weatherproof carry, technical apparel, and machined workspace hardware designed to last."
            actionLabel="Explore Catalog"
            onAction={() => navigate('/shop')}
            secondaryAction={
              <Link to="/account/wishlist">
                <Button variant="outline">View Saved Wishlist</Button>
              </Link>
            }
          />
        </div>
      ) : (
        <div className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12">
          {/* Line Items */}
          <div className="lg:col-span-8 space-y-6">
            {/* Free shipping bar */}
            <div className="rounded-2xl border border-[#E2DFD7] bg-white p-4">
              <div className="flex items-center gap-2.5 text-sm font-medium text-[#141413]">
                <Truck className="h-4 w-4 text-[#C45A32]" />
                {summary.amountToFreeShipping === 0 ? (
                  <span>Complimentary insured shipping unlocked.</span>
                ) : (
                  <span>
                    Add{' '}
                    <strong className="tabular-nums">
                      {formatCurrency(summary.amountToFreeShipping)}
                    </strong>{' '}
                    more for complimentary insured shipping.
                  </span>
                )}
              </div>
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#EAE7DF]">
                <div
                  className="h-full rounded-full bg-[#141413] transition-all duration-300"
                  style={{ width: `${freeShippingPct}%` }}
                />
              </div>
            </div>

            {/* Items list */}
            <div className="divide-y divide-[#E2DFD7] rounded-2xl border border-[#E2DFD7] bg-white px-5 sm:px-6">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-col gap-5 py-6 sm:flex-row sm:items-center"
                >
                  <Link
                    to={`/product/${item.slug}`}
                    className="h-28 w-24 shrink-0 overflow-hidden rounded-xl border border-[#E2DFD7] bg-[#F2F0EB]"
                  >
                    <img
                      src={item.image}
                      alt={item.name}
                      className="h-full w-full object-cover"
                    />
                  </Link>

                  <div className="flex flex-1 flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <div className="space-y-1">
                      <p className="font-mono text-[11px] uppercase tracking-wider text-[#8A867E]">
                        {item.categoryName} · {item.sku}
                      </p>
                      <Link
                        to={`/product/${item.slug}`}
                        className="font-display text-base font-semibold text-[#141413] hover:underline"
                      >
                        {item.name}
                      </Link>
                      <div className="flex items-center gap-2 text-xs text-[#57554F]">
                        <span
                          className="h-3 w-3 rounded-full border border-black/15"
                          style={{ backgroundColor: item.colorHex }}
                        />
                        <span>{item.colorName}</span>
                        <span>·</span>
                        <span>{item.sizeLabel}</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 pt-2 text-xs">
                        <button
                          type="button"
                          onClick={() =>
                            handleMoveToWishlist(item.id, item.productId, item.name)
                          }
                          className="inline-flex items-center gap-1 text-[#57554F] hover:text-[#141413] cursor-pointer"
                        >
                          <Bookmark className="h-3.5 w-3.5" />
                          <span>Save to Wishlist</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => removeItem(item.id)}
                          className="inline-flex items-center gap-1 text-[#57554F] hover:text-[#B91C1C] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Remove</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-6 sm:flex-col sm:items-end">
                      <span className="font-mono text-base font-semibold text-[#141413] tabular-nums">
                        {formatCurrency(item.unitPrice * item.quantity)}
                      </span>
                      <QuantitySelector
                        size="sm"
                        value={item.quantity}
                        max={item.maxStock}
                        onChange={(qty) => updateQuantity(item.id, qty)}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Order Summary */}
          <aside className="lg:col-span-4">
            <div className="sticky top-24 rounded-2xl border border-[#E2DFD7] bg-white p-6 space-y-6">
              <h2 className="font-display text-lg font-semibold text-[#141413]">
                Order Summary
              </h2>

              {/* Promo Code */}
              {promo ? (
                <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs">
                  <div className="flex items-center gap-2 text-[#2D6A4F]">
                    <Tag className="h-3.5 w-3.5" />
                    <span className="font-mono font-semibold">{promo.code}</span>
                    <span>(-{promo.discountPercent}%)</span>
                  </div>
                  <button
                    type="button"
                    onClick={removePromoCode}
                    aria-label="Remove promo code"
                    className="text-[#57554F] hover:text-[#141413] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <form onSubmit={handleApplyPromo} className="space-y-2">
                  <div className="flex gap-2">
                    <Input
                      placeholder="Promo code (e.g. KOVA10)"
                      value={promoInput}
                      onChange={(e) => setPromoInput(e.target.value)}
                      error={promoError ?? undefined}
                    />
                    <Button
                      type="submit"
                      variant="secondary"
                      isLoading={promoLoading}
                      className="shrink-0"
                    >
                      Apply
                    </Button>
                  </div>
                </form>
              )}

              <dl className="space-y-3 border-t border-[#E2DFD7] pt-4 text-sm">
                <div className="flex justify-between">
                  <dt className="text-[#57554F]">Subtotal</dt>
                  <dd className="font-mono text-[#141413] tabular-nums">
                    {formatCurrency(summary.subtotal)}
                  </dd>
                </div>
                {summary.discountAmount > 0 && (
                  <div className="flex justify-between text-[#2D6A4F]">
                    <dt>Discount ({promo?.code})</dt>
                    <dd className="font-mono tabular-nums">
                      -{formatCurrency(summary.discountAmount)}
                    </dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-[#57554F]">Estimated Shipping</dt>
                  <dd className="font-mono text-[#141413] tabular-nums">
                    {summary.shippingCost === 0
                      ? 'Complimentary'
                      : formatCurrency(summary.shippingCost)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#57554F]">Estimated Tax (8.5%)</dt>
                  <dd className="font-mono text-[#141413] tabular-nums">
                    {formatCurrency(summary.taxAmount)}
                  </dd>
                </div>
                <div className="flex justify-between border-t border-[#E2DFD7] pt-3 text-base font-semibold text-[#141413]">
                  <dt>Estimated Total</dt>
                  <dd className="font-mono tabular-nums">
                    {formatCurrency(summary.total)}
                  </dd>
                </div>
              </dl>

              <Button
                size="lg"
                fullWidth
                onClick={() => navigate('/checkout')}
                rightIcon={<ArrowRight className="h-4 w-4" />}
              >
                Proceed to Checkout
              </Button>

              <p className="text-center text-xs text-[#8A867E]">
                30-day complimentary returns · 5-year hardware warranty
              </p>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
