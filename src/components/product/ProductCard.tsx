import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Heart, Plus, Check } from 'lucide-react';
import { Product } from '@/types';
import { Badge, Rating } from '@/components/ui';
import { LiquidImage } from '@/components/editorial';
import { useCart } from '@/context/CartContext';
import { useWishlist } from '@/context/WishlistContext';
import { useToast } from '@/context/ToastContext';
import { formatCurrency } from '@/utils/format';
import { cn } from '@/utils/cn';

export interface ProductCardProps {
  product: Product;
  className?: string;
}

export function ProductCard({ product, className }: ProductCardProps) {
  const { addItem, openDrawer } = useCart();
  const { isWishlisted, toggleWishlist } = useWishlist();
  const { showToast } = useToast();

  const [selectedColorId, setSelectedColorId] = useState(
    product.colors[0]?.id ?? ''
  );
  const [justAdded, setJustAdded] = useState(false);

  const wishlisted = isWishlisted(product.id);
  const activeColor = product.colors.find((c) => c.id === selectedColorId);
  const displayImage = activeColor?.image ?? product.images[0];

  const matchingVariant =
    product.variants.find(
      (v) => v.colorId === selectedColorId && v.inStock
    ) ??
    product.variants.find((v) => v.inStock) ??
    product.variants[0];

  const allOutOfStock = product.variants.every((v) => !v.inStock);

  const handleQuickAdd = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!matchingVariant || !matchingVariant.inStock) return;

    addItem(product, matchingVariant, 1, { openDrawer: false });
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 1500);

    showToast({
      variant: 'success',
      title: `Added ${product.name}`,
      description: `${activeColor?.name ?? 'Standard'} · ${formatCurrency(matchingVariant.price)}`,
      actionLabel: 'View Bag',
      onAction: openDrawer,
    });
  };

  const handleToggleWishlist = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const added = toggleWishlist(product.id);
    showToast({
      variant: 'info',
      title: added ? 'Saved to Wishlist' : 'Removed from Wishlist',
      description: product.name,
    });
  };

  const badgeVariant =
    product.badge === 'Limited'
      ? 'accent'
      : product.badge === 'New Release'
        ? 'dark'
        : 'neutral';

  return (
    <article className={cn('group flex flex-col', className)}>
      <div className="relative aspect-[4/5] w-full overflow-hidden rounded-sm border border-[rgba(243,241,234,0.1)] bg-[#111114]">
        <Link
          to={`/product/${product.slug}`}
          className="block h-full w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff3b1d] focus-visible:ring-inset"
        >
          <LiquidImage
            src={displayImage}
            alt={product.name}
            maxScale={20}
            className="h-full w-full"
            placeholderLabel={product.name}
          />
        </Link>

        {/* Top badges & wishlist */}
        <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {allOutOfStock ? (
              <Badge variant="neutral">Sold Out</Badge>
            ) : (
              product.badge && <Badge variant={badgeVariant}>{product.badge}</Badge>
            )}
          </div>

          <button
            type="button"
            onClick={handleToggleWishlist}
            aria-label={
              wishlisted
                ? `Remove ${product.name} from wishlist`
                : `Save ${product.name} to wishlist`
            }
            aria-pressed={wishlisted}
            className={cn(
              'pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full border backdrop-blur-md transition-all duration-200 cursor-pointer',
              wishlisted
                ? 'border-[#ff3b1d] bg-[#ff3b1d] text-[#08080a]'
                : 'border-[rgba(243,241,234,0.2)] bg-[#08080a]/75 text-[#f3f1ea] hover:border-[#ff3b1d] hover:text-[#ff3b1d]'
            )}
          >
            <Heart
              className={cn('h-4 w-4', wishlisted && 'fill-current')}
              aria-hidden="true"
            />
          </button>
        </div>

        {/* Desktop quick-add bar */}
        {!allOutOfStock && (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 hidden sm:flex justify-end opacity-0 translate-y-1.5 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:opacity-100 group-hover:translate-y-0 group-focus-within:opacity-100 group-focus-within:translate-y-0">
            <button
              type="button"
              onClick={handleQuickAdd}
              className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-[rgba(243,241,234,0.2)] bg-[#08080a]/90 backdrop-blur-md px-3.5 py-2 text-xs font-medium uppercase tracking-[0.12em] text-[#f3f1ea] shadow-lg hover:border-[#ff3b1d] hover:bg-[#ff3b1d] hover:text-[#08080a] transition-colors cursor-pointer"
            >
              {justAdded ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Added</span>
                </>
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" />
                  <span>Quick Add</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Product metadata */}
      <div className="mt-4 flex flex-1 flex-col space-y-2 border-t border-[rgba(243,241,234,0.1)] pt-3.5">
        <div className="flex items-start justify-between gap-3">
          <Link
            to={`/product/${product.slug}`}
            className="font-sans text-base font-semibold tracking-[-0.01em] text-[#f3f1ea] group-hover:text-[#ff3b1d] transition-colors duration-300 leading-snug line-clamp-1"
          >
            {product.name}
          </Link>
          <div className="flex items-baseline gap-1.5 shrink-0 tabular-nums">
            <span className="font-mono text-sm font-medium text-[#f3f1ea]">
              {formatCurrency(product.price)}
            </span>
            {product.compareAtPrice && (
              <span className="font-mono text-xs text-[#807f78] line-through">
                {formatCurrency(product.compareAtPrice)}
              </span>
            )}
          </div>
        </div>

        <p className="text-xs text-[#807f78] line-clamp-1">{product.subtitle}</p>

        <div className="flex items-center justify-between pt-1">
          {/* Color swatches */}
          <div className="flex items-center gap-2" role="group" aria-label="Finish options">
            {product.colors.map((color) => {
              const selected = color.id === selectedColorId;
              return (
                <button
                  key={color.id}
                  type="button"
                  onClick={() => setSelectedColorId(color.id)}
                  title={color.name}
                  aria-label={`Preview ${color.name}`}
                  aria-pressed={selected}
                  className={cn(
                    'h-4 w-4 rounded-full border transition-all cursor-pointer',
                    selected
                      ? 'ring-1 ring-[#ff3b1d] ring-offset-2 ring-offset-[#08080a] border-white/40'
                      : 'border-white/20 hover:scale-110'
                  )}
                  style={{ backgroundColor: color.hex }}
                />
              );
            })}
            <span className="ml-1 max-w-[9rem] truncate text-[11px] text-[#807f78]" aria-live="polite">
              {activeColor?.name}
            </span>
          </div>

          <Rating value={product.rating} count={product.reviewCount} showNumeric={false} />
        </div>
      </div>
    </article>
  );
}
