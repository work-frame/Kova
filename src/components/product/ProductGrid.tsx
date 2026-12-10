import { Product } from '@/types';
import {
  EmptyState,
  ErrorState,
  ProductCardSkeleton,
} from '@/components/ui';
import { ProductCard } from './ProductCard';
import { cn } from '@/utils/cn';

export interface ProductGridProps {
  products: Product[];
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onResetFilters?: () => void;
  columns?: 2 | 3 | 4;
  skeletonCount?: number;
  className?: string;
}

export function ProductGrid({
  products,
  isLoading = false,
  error = null,
  onRetry,
  onResetFilters,
  columns = 4,
  skeletonCount = 8,
  className,
}: ProductGridProps) {
  const gridCols =
    columns === 3
      ? 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'
      : columns === 2
        ? 'grid-cols-1 sm:grid-cols-2'
        : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';

  if (error) {
    return <ErrorState message={error} onRetry={onRetry} />;
  }

  if (isLoading) {
    return (
      <div className={cn('grid gap-x-5 gap-y-9', gridCols, className)}>
        {Array.from({ length: skeletonCount }).map((_, idx) => (
          <ProductCardSkeleton key={idx} />
        ))}
      </div>
    );
  }

  if (products.length === 0) {
    return (
      <EmptyState
        title="No matching objects found"
        description="Try adjusting your category, price range, or search terms to explore the full KOVA catalog."
        actionLabel={onResetFilters ? 'Reset All Filters' : undefined}
        onAction={onResetFilters}
      />
    );
  }

  return (
    <div className={cn('grid gap-x-5 gap-y-9', gridCols, className)}>
      {products.map((product) => (
        <ProductCard key={product.id} product={product} />
      ))}
    </div>
  );
}
