import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, ShoppingBag, Trash2, Truck } from 'lucide-react';
import { Button, Drawer } from '@/components/ui';
import { QuantitySelector } from '@/components/product';
import { useCart } from '@/context/CartContext';
import { formatCurrency } from '@/utils/format';

export function CartDrawer() {
  const navigate = useNavigate();
  const {
    items,
    itemCount,
    summary,
    isDrawerOpen,
    closeDrawer,
    updateQuantity,
    removeItem,
  } = useCart();

  const freeShippingProgress = Math.min(
    100,
    Math.round((summary.subtotal / summary.freeShippingThreshold) * 100)
  );

  const handleGo = (path: string) => {
    closeDrawer();
    navigate(path);
  };

  return (
    <Drawer
      isOpen={isDrawerOpen}
      onClose={closeDrawer}
      title={`Shopping Bag (${itemCount})`}
      subtitle="Reserved for 30 minutes"
      size="md"
      footer={
        items.length > 0 ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-sm">
              <span className="uppercase tracking-[0.16em] text-xs text-[#807f78]">
                Subtotal
              </span>
              <span className="font-display text-2xl tracking-[-0.01em] text-[#f3f1ea] tabular-nums">
                {formatCurrency(summary.subtotal)}
              </span>
            </div>
            <p className="text-xs text-[#807f78]">
              Taxes and shipping calculated at checkout.
            </p>
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <Button
                variant="outline"
                onClick={() => handleGo('/cart')}
                fullWidth
              >
                View Bag
              </Button>
              <Button
                variant="accent"
                onClick={() => handleGo('/checkout')}
                rightIcon={<ArrowRight className="h-4 w-4" />}
                fullWidth
              >
                Checkout
              </Button>
            </div>
          </div>
        ) : undefined
      }
    >
      {items.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center text-center py-12">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#111114] border border-[rgba(243,241,234,0.14)] text-[#807f78] mb-4">
            <ShoppingBag className="h-6 w-6" />
          </div>
          <h3 className="font-display text-2xl uppercase tracking-[-0.01em] text-[#f3f1ea]">
            Your bag is empty
          </h3>
          <p className="mt-2 max-w-xs text-sm text-[#807f78]">
            Explore modular carry, technical shells, and machined workspace hardware.
          </p>
          <Button
            className="mt-6"
            onClick={() => handleGo('/shop')}
            rightIcon={<ArrowRight className="h-4 w-4" />}
          >
            Explore Catalog
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Free shipping progress */}
          <div className="rounded-xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-3.5">
            <div className="flex items-center gap-2 text-xs font-medium text-[#f3f1ea]">
              <Truck className="h-4 w-4 text-[#ff3b1d] shrink-0" />
              {summary.amountToFreeShipping === 0 ? (
                <span>You qualify for complimentary insured shipping.</span>
              ) : (
                <span>
                  Add{' '}
                  <strong className="tabular-nums text-[#ff3b1d]">
                    {formatCurrency(summary.amountToFreeShipping)}
                  </strong>{' '}
                  more for complimentary shipping.
                </span>
              )}
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#1d1d22]">
              <div
                className="h-full rounded-full bg-[#ff3b1d] transition-all duration-300"
                style={{ width: `${freeShippingProgress}%` }}
              />
            </div>
          </div>

          {/* Line Items */}
          <ul className="divide-y divide-[rgba(243,241,234,0.1)]">
            {items.map((item) => (
              <li key={item.id} className="flex gap-4 py-4">
                <Link
                  to={`/product/${item.slug}`}
                  onClick={closeDrawer}
                  className="h-24 w-20 shrink-0 overflow-hidden rounded-lg border border-[rgba(243,241,234,0.12)] bg-[#111114]"
                >
                  <img
                    src={item.image}
                    alt={item.name}
                    className="h-full w-full object-cover"
                  />
                </Link>

                <div className="flex flex-1 flex-col justify-between min-w-0">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        to={`/product/${item.slug}`}
                        onClick={closeDrawer}
                        className="text-sm font-semibold text-[#f3f1ea] hover:text-[#ff3b1d] transition-colors truncate"
                      >
                        {item.name}
                      </Link>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        aria-label={`Remove ${item.name}`}
                        className="text-[#807f78] hover:text-[#ff3b1d] transition-colors p-1 -mr-1 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="mt-0.5 text-xs text-[#807f78]">
                      {item.colorName} · {item.sizeLabel}
                    </p>
                  </div>

                  <div className="mt-3 flex items-center justify-between">
                    <QuantitySelector
                      size="sm"
                      value={item.quantity}
                      max={item.maxStock}
                      onChange={(qty) => updateQuantity(item.id, qty)}
                    />
                    <span className="font-mono text-sm font-medium text-[#f3f1ea] tabular-nums">
                      {formatCurrency(item.unitPrice * item.quantity)}
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Drawer>
  );
}
