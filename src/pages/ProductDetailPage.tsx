import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  Check,
  Heart,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Truck,
} from 'lucide-react';
import { Product, Review } from '@/types';
import { productService } from '@/services/productService';
import {
  Accordion,
  Badge,
  Breadcrumbs,
  Button,
  ErrorState,
  Modal,
  ProductDetailSkeleton,
  Rating,
} from '@/components/ui';
import {
  ProductGallery,
  ProductGrid,
  QuantitySelector,
  ReviewList,
  VariantSelector,
} from '@/components/product';
import { useCart } from '@/context/CartContext';
import { useWishlist } from '@/context/WishlistContext';
import { useToast } from '@/context/ToastContext';
import { formatCurrency } from '@/utils/format';
import { cn } from '@/utils/cn';

export function ProductDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { addItem } = useCart();
  const { isWishlisted, toggleWishlist } = useWishlist();
  const { showToast } = useToast();

  const [product, setProduct] = useState<Product | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [related, setRelated] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedColorId, setSelectedColorId] = useState('');
  const [selectedSizeId, setSelectedSizeId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [sizeGuideOpen, setSizeGuideOpen] = useState(false);

  const fetchProduct = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const res = await productService.getProductBySlug(slug);
      const prod = res.data;
      setProduct(prod);

      const firstInStock =
        prod.variants.find((v) => v.inStock) ?? prod.variants[0];
      setSelectedColorId(firstInStock?.colorId ?? prod.colors[0]?.id ?? '');
      setSelectedSizeId(firstInStock?.sizeId ?? prod.sizes[0]?.id ?? '');
      setQuantity(1);

      const [revRes, relRes] = await Promise.all([
        productService.getProductReviews(prod.id),
        productService.getRelatedProducts(prod.category, prod.id, 4),
      ]);
      setReviews(revRes.data);
      setRelated(relRes.data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load product details.'
      );
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    fetchProduct();
  }, [fetchProduct]);

  const activeVariant = useMemo(() => {
    if (!product) return undefined;
    return (
      product.variants.find(
        (v) => v.colorId === selectedColorId && v.sizeId === selectedSizeId
      ) ??
      product.variants.find((v) => v.colorId === selectedColorId) ??
      product.variants[0]
    );
  }, [product, selectedColorId, selectedSizeId]);

  const activeColor = product?.colors.find((c) => c.id === selectedColorId);

  if (loading) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-10">
        <ProductDetailSkeleton />
      </div>
    );
  }

  if (error || !product) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-16 sm:px-6 lg:px-10">
        <ErrorState
          title="Object not found"
          message={error ?? 'This product is no longer available.'}
          onRetry={fetchProduct}
        />
      </div>
    );
  }

  const displayPrice = activeVariant?.price ?? product.price;
  const comparePrice = activeVariant?.compareAtPrice ?? product.compareAtPrice;
  const stock = activeVariant?.stock ?? 0;
  const inStock = Boolean(activeVariant?.inStock && stock > 0);
  const wishlisted = isWishlisted(product.id);

  const handleAddToCart = () => {
    if (!activeVariant || !inStock) return;
    addItem(product, activeVariant, quantity, { openDrawer: true });
    showToast({
      variant: 'success',
      title: `${product.name} added to bag`,
      description: `${activeColor?.name ?? ''} · Qty ${quantity}`,
    });
  };

  const handleWishlist = () => {
    const added = toggleWishlist(product.id);
    showToast({
      variant: 'info',
      title: added ? 'Saved to Wishlist' : 'Removed from Wishlist',
      description: product.name,
    });
  };

  return (
    <div className="pb-24 lg:pb-16">
      <div className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 lg:px-10">
        <Breadcrumbs
          items={[
            { label: 'Home', to: '/' },
            { label: product.categoryName, to: `/shop/${product.category}` },
            { label: product.name },
          ]}
        />

        {/* Primary PDP Grid */}
        <div className="mt-6 grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
          {/* Gallery */}
          <div className="lg:col-span-7">
            <ProductGallery
              images={product.images}
              productName={product.name}
              activeImageOverride={activeColor?.image}
            />
          </div>

          {/* Sticky Buy Box */}
          <div className="lg:col-span-5">
            <div className="lg:sticky lg:top-24 space-y-6">
              <div className="space-y-3 border-b border-[#E2DFD7] pb-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {product.badge && (
                      <Badge
                        variant={
                          product.badge === 'Limited'
                            ? 'accent'
                            : product.badge === 'New Release'
                              ? 'dark'
                              : 'neutral'
                        }
                      >
                        {product.badge}
                      </Badge>
                    )}
                    <span className="font-mono text-xs text-[#8A867E]">
                      {activeVariant?.sku ?? product.sku}
                    </span>
                  </div>

                  <a
                    href="#reviews"
                    className="hover:opacity-80 transition-opacity"
                  >
                    <Rating value={product.rating} count={product.reviewCount} />
                  </a>
                </div>

                <h1 className="font-display text-3xl font-semibold tracking-tight text-[#141413] sm:text-4xl">
                  {product.name}
                </h1>
                <p className="text-sm text-[#57554F] leading-relaxed">
                  {product.subtitle}
                </p>

                <div className="flex items-baseline gap-3 pt-1 tabular-nums">
                  <span className="font-display text-2xl font-semibold text-[#141413]">
                    {formatCurrency(displayPrice)}
                  </span>
                  {comparePrice && (
                    <span className="text-base text-[#8A867E] line-through">
                      {formatCurrency(comparePrice)}
                    </span>
                  )}
                </div>
              </div>

              {/* Variant Selector */}
              <VariantSelector
                colors={product.colors}
                sizes={product.sizes}
                variants={product.variants}
                selectedColorId={selectedColorId}
                selectedSizeId={selectedSizeId}
                onSelectColor={(colorId) => {
                  setSelectedColorId(colorId);
                  setQuantity(1);
                }}
                onSelectSize={(sizeId) => {
                  setSelectedSizeId(sizeId);
                  setQuantity(1);
                }}
                onOpenSizeGuide={() => setSizeGuideOpen(true)}
              />

              {/* Stock indicator */}
              <div className="flex items-center gap-2 text-xs">
                <span
                  className={cn(
                    'h-2 w-2 rounded-full',
                    !inStock
                      ? 'bg-[#B91C1C]'
                      : stock <= 5
                        ? 'bg-[#B45309]'
                        : 'bg-[#2D6A4F]'
                  )}
                />
                {!inStock ? (
                  <span className="font-medium text-[#B91C1C]">
                    Currently out of stock in this configuration
                  </span>
                ) : stock <= 5 ? (
                  <span className="font-medium text-[#B45309]">
                    Low stock — Only {stock} remaining
                  </span>
                ) : (
                  <span className="font-medium text-[#2D6A4F]">
                    In stock · Ready to ship within 24h
                  </span>
                )}
              </div>

              {/* Quantity & Purchase CTAs */}
              <div className="flex flex-wrap items-center gap-3">
                <QuantitySelector
                  value={quantity}
                  max={Math.max(1, stock)}
                  onChange={setQuantity}
                  disabled={!inStock}
                />

                <Button
                  size="lg"
                  className="flex-1 min-w-[200px]"
                  disabled={!inStock}
                  onClick={handleAddToCart}
                  leftIcon={<ShoppingBag className="h-4 w-4" />}
                >
                  {inStock
                    ? `Add to Bag · ${formatCurrency(displayPrice * quantity)}`
                    : 'Out of Stock'}
                </Button>

                <button
                  type="button"
                  onClick={handleWishlist}
                  aria-label={
                    wishlisted ? 'Remove from wishlist' : 'Save to wishlist'
                  }
                  aria-pressed={wishlisted}
                  className={cn(
                    'flex h-12 w-12 items-center justify-center rounded-full border transition-colors cursor-pointer',
                    wishlisted
                      ? 'border-[#141413] bg-[#141413] text-white'
                      : 'border-[#CBC7BD] bg-white text-[#141413] hover:border-[#141413]'
                  )}
                >
                  <Heart
                    className={cn('h-5 w-5', wishlisted && 'fill-current')}
                  />
                </button>
              </div>

              {/* Description & Editorial Note */}
              <div className="space-y-3 rounded-2xl border border-[#E2DFD7] bg-white p-5">
                <p className="text-sm text-[#141413] leading-relaxed">
                  {product.description}
                </p>
                <p className="border-l-2 border-[#C45A32] pl-3 text-xs text-[#57554F] italic">
                  {product.editorialNote}
                </p>
              </div>

              {/* Value guarantees */}
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="rounded-xl border border-[#E2DFD7] bg-white p-3">
                  <Truck className="mx-auto h-4 w-4 text-[#141413]" />
                  <p className="mt-1.5 text-[11px] font-medium text-[#141413]">
                    Free Over $250
                  </p>
                </div>
                <div className="rounded-xl border border-[#E2DFD7] bg-white p-3">
                  <RotateCcw className="mx-auto h-4 w-4 text-[#141413]" />
                  <p className="mt-1.5 text-[11px] font-medium text-[#141413]">
                    30-Day Returns
                  </p>
                </div>
                <div className="rounded-xl border border-[#E2DFD7] bg-white p-3">
                  <ShieldCheck className="mx-auto h-4 w-4 text-[#141413]" />
                  <p className="mt-1.5 text-[11px] font-medium text-[#141413]">
                    5-Yr Warranty
                  </p>
                </div>
              </div>

              {/* Specifications Accordion */}
              <Accordion
                defaultOpenId="specs"
                items={[
                  {
                    id: 'specs',
                    title: 'Technical Specifications',
                    content: (
                      <dl className="divide-y divide-[#EAE7DF]">
                        {product.specifications.map((spec) => (
                          <div
                            key={spec.label}
                            className="flex justify-between gap-4 py-2 text-xs"
                          >
                            <dt className="text-[#8A867E]">{spec.label}</dt>
                            <dd className="text-right font-medium text-[#141413]">
                              {spec.value}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ),
                  },
                  {
                    id: 'materials',
                    title: 'Materials & Care',
                    content: (
                      <div className="space-y-3 text-xs">
                        <ul className="space-y-1.5">
                          {product.materials.map((m) => (
                            <li key={m} className="flex items-start gap-2">
                              <Check className="mt-0.5 h-3.5 w-3.5 text-[#2D6A4F] shrink-0" />
                              <span>{m}</span>
                            </li>
                          ))}
                        </ul>
                        <div className="border-t border-[#EAE7DF] pt-2.5">
                          <p className="font-medium text-[#141413] mb-1">Care</p>
                          <ul className="list-disc pl-4 space-y-1 text-[#57554F]">
                            {product.careInstructions.map((c) => (
                              <li key={c}>{c}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    ),
                  },
                  {
                    id: 'shipping',
                    title: 'Shipping & 30-Day Trial',
                    content: (
                      <p className="text-xs leading-relaxed">
                        Orders placed before 14:00 local hub time dispatch the
                        same business day in plastic-free FSC kraft packaging.
                        Complimentary insured courier shipping applies on orders
                        over $250. Unworn, undamaged items may be returned within
                        30 days at no cost.
                      </p>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        </div>

        {/* Reviews Section */}
        <section id="reviews" className="mt-20 border-t border-[#E2DFD7] pt-14">
          <div className="mb-8">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#8A867E]">
              Reviews
            </p>
            <h2 className="mt-1 font-display text-2xl font-semibold text-[#141413]">
              Owner Impressions
            </h2>
          </div>
          <ReviewList
            reviews={reviews}
            averageRating={product.rating}
            totalReviews={product.reviewCount}
          />
        </section>

        {/* Related Products */}
        <section className="mt-20 border-t border-[#E2DFD7] pt-14">
          <div className="mb-8">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#8A867E]">
              Complementary Objects
            </p>
            <h2 className="mt-1 font-display text-2xl font-semibold text-[#141413]">
              Pairs Well With
            </h2>
          </div>
          <ProductGrid products={related} columns={4} />
        </section>
      </div>

      {/* Mobile Sticky Bottom Add Bar */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E2DFD7] bg-white/95 p-3 backdrop-blur-md lg:hidden">
        <div className="mx-auto flex max-w-lg items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-display text-sm font-semibold text-[#141413]">
              {product.name}
            </p>
            <p className="font-mono text-xs text-[#57554F]">
              {activeColor?.name} · {formatCurrency(displayPrice)}
            </p>
          </div>
          <Button
            size="md"
            disabled={!inStock}
            onClick={handleAddToCart}
            className="shrink-0"
          >
            {inStock ? 'Add to Bag' : 'Sold Out'}
          </Button>
        </div>
      </div>

      {/* Specs & Fit Guide Modal */}
      <Modal
        isOpen={sizeGuideOpen}
        onClose={() => setSizeGuideOpen(false)}
        title={`${product.name} — Sizing & Dimensions`}
        description="Calibrated measurements across available configurations."
      >
        <div className="space-y-4">
          <div className="overflow-hidden rounded-xl border border-[#E2DFD7]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F2F0EB] text-[#57554F]">
                <tr>
                  <th className="px-4 py-3 font-medium">Option</th>
                  <th className="px-4 py-3 font-medium">Calibration / Fit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2DFD7] bg-white">
                {product.sizes.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-medium text-[#141413]">
                      {s.label}
                    </td>
                    <td className="px-4 py-3 text-[#57554F]">
                      {s.detail ?? 'Standard Studio Specification'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-[#8A867E]">
            All KOVA apparel is cut with articulated shoulders for effortless
            layering over merino midlayers. Carry capacities are measured to ASTM
            standards.
          </p>
        </div>
      </Modal>
    </div>
  );
}
