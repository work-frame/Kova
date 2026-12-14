import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import {
  Category,
  CategorySlug,
  Product,
  ProductFilterParams,
  ProductSortOption,
} from '@/types';
import { productService } from '@/services/productService';
import { formatCurrency } from '@/utils/format';
import {
  Breadcrumbs,
  Button,
  Drawer,
  Pagination,
  Select,
} from '@/components/ui';
import { FilterSidebar, ProductGrid } from '@/components/product';

/** Same wording as the price buttons in the filter sidebar, in naira */
function priceRangeLabel(min?: number, max?: number): string {
  if (min != null && max != null) return `${formatCurrency(min)} – ${formatCurrency(max)}`;
  if (max != null) return `Under ${formatCurrency(max)}`;
  if (min != null) return `${formatCurrency(min)}+`;
  return 'Any';
}

const SORT_OPTIONS = [
  { value: 'featured', label: 'Sort: Featured' },
  { value: 'newest', label: 'Sort: Newest Releases' },
  { value: 'price-asc', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
  { value: 'rating-desc', label: 'Highest Rated' },
];

export function ShopPage() {
  const { category: routeCategory } = useParams<{ category?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const [filters, setFilters] = useState<ProductFilterParams>(() => ({
    category: (routeCategory as CategorySlug) || 'all',
    search: searchParams.get('search') || '',
    sort: (searchParams.get('sort') as ProductSortOption) || 'featured',
    colors: [],
    inStockOnly: false,
    minRating: 0,
    page: 1,
    pageSize: 8,
  }));

  const [searchInput, setSearchInput] = useState(filters.search ?? '');

  // Sync route category param
  useEffect(() => {
    setFilters((prev) => ({
      ...prev,
      category: (routeCategory as CategorySlug) || 'all',
      page: 1,
    }));
  }, [routeCategory]);

  // Sync URL search param if changed from SearchOverlay
  useEffect(() => {
    const urlSearch = searchParams.get('search') || '';
    const urlSort = (searchParams.get('sort') as ProductSortOption) || undefined;
    setSearchInput(urlSearch);
    setFilters((prev) => ({
      ...prev,
      search: urlSearch,
      sort: urlSort ?? prev.sort,
    }));
  }, [searchParams]);

  // Debounce local search typing
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters((prev) =>
        prev.search === searchInput ? prev : { ...prev, search: searchInput, page: 1 }
      );
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    productService.getCategories().then((res) => setCategories(res.data));
  }, []);

  const fetchProducts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await productService.getProducts(filters);
      setProducts(res.items);
      setTotal(res.total);
      setTotalPages(res.totalPages);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load catalog objects.'
      );
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  const updateFilters = (patch: Partial<ProductFilterParams>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  };

  const resetAllFilters = () => {
    setSearchInput('');
    setSearchParams({});
    setFilters({
      category: 'all',
      search: '',
      minPrice: undefined,
      maxPrice: undefined,
      colors: [],
      inStockOnly: false,
      minRating: 0,
      sort: 'featured',
      page: 1,
      pageSize: 8,
    });
  };

  const activeCategoryObj = useMemo(
    () => categories.find((c) => c.slug === filters.category),
    [categories, filters.category]
  );

  const activeFilterCount =
    (filters.category && filters.category !== 'all' ? 1 : 0) +
    (filters.minPrice !== undefined || filters.maxPrice !== undefined ? 1 : 0) +
    (filters.colors?.length ?? 0) +
    (filters.inStockOnly ? 1 : 0) +
    ((filters.minRating ?? 0) > 0 ? 1 : 0);

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 sm:py-12 lg:px-10">
      <Breadcrumbs
        items={[
          { label: 'Home', to: '/' },
          { label: 'Shop', to: '/shop' },
          ...(activeCategoryObj ? [{ label: activeCategoryObj.name }] : []),
        ]}
      />

      {/* Category Header */}
      <div className="mt-5 flex flex-col gap-4 border-b border-[rgba(243,241,234,0.1)] pb-8 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="font-display uppercase leading-[0.95] text-4xl sm:text-5xl tracking-[-0.01em] text-[#f3f1ea]">
            {activeCategoryObj ? activeCategoryObj.name : 'All KOVA Objects'}
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-[#b5b2a8] leading-relaxed">
            {activeCategoryObj
              ? activeCategoryObj.description
              : 'Explore the complete Series 04 catalog across modular carry, technical apparel, workspace instruments, and travel systems.'}
          </p>
        </div>
        <span className="font-mono text-xs text-[#807f78] tabular-nums">
          {loading ? 'Updating...' : `${total} ${total === 1 ? 'object' : 'objects'}`}
        </span>
      </div>

      {/* Controls Bar */}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 items-center gap-3">
          <Button
            variant="outline"
            size="md"
            onClick={() => setMobileFiltersOpen(true)}
            className="lg:hidden shrink-0"
            leftIcon={<SlidersHorizontal className="h-4 w-4" />}
          >
            Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </Button>

          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#807f78]" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Filter by name, material, or SKU..."
              aria-label="Search products"
              className="h-11 w-full rounded-full border border-[rgba(243,241,234,0.1)] bg-[#111114] pl-10 pr-9 text-sm text-[#f3f1ea] placeholder:text-[#807f78] focus:border-[#f3f1ea] focus:outline-none"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                aria-label="Clear search"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#807f78] hover:text-[#f3f1ea] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className="w-full sm:w-56">
          <Select
            aria-label="Sort products"
            options={SORT_OPTIONS}
            value={filters.sort ?? 'featured'}
            onChange={(e) =>
              updateFilters({
                sort: e.target.value as ProductSortOption,
                page: 1,
              })
            }
          />
        </div>
      </div>

      {/* Active Filter Chips */}
      {activeFilterCount > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-xs text-[#807f78]">Active:</span>
          {filters.category && filters.category !== 'all' && (
            <button
              type="button"
              onClick={() => updateFilters({ category: 'all', page: 1 })}
              className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(243,241,234,0.1)] bg-[#111114] px-3 py-1 text-xs font-medium text-[#f3f1ea] hover:border-[#f3f1ea] cursor-pointer"
            >
              <span>{activeCategoryObj?.name ?? filters.category}</span>
              <X className="h-3 w-3" />
            </button>
          )}
          {(filters.minPrice !== undefined || filters.maxPrice !== undefined) && (
            <button
              type="button"
              onClick={() =>
                updateFilters({ minPrice: undefined, maxPrice: undefined, page: 1 })
              }
              className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(243,241,234,0.1)] bg-[#111114] px-3 py-1 text-xs font-medium text-[#f3f1ea] hover:border-[#f3f1ea] cursor-pointer"
            >
              <span>
                Price: {priceRangeLabel(filters.minPrice, filters.maxPrice)}
              </span>
              <X className="h-3 w-3" />
            </button>
          )}
          {filters.inStockOnly && (
            <button
              type="button"
              onClick={() => updateFilters({ inStockOnly: false, page: 1 })}
              className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(243,241,234,0.1)] bg-[#111114] px-3 py-1 text-xs font-medium text-[#f3f1ea] hover:border-[#f3f1ea] cursor-pointer"
            >
              <span>In Stock Only</span>
              <X className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={resetAllFilters}
            className="text-xs font-medium text-[#ff3b1d] hover:underline ml-1 cursor-pointer"
          >
            Clear all
          </button>
        </div>
      )}

      {/* Main Content Split */}
      <div className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12">
        <aside className="hidden lg:block lg:col-span-3">
          <div className="sticky top-24 rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6">
            <FilterSidebar
              categories={categories}
              filters={filters}
              onChange={updateFilters}
              onReset={resetAllFilters}
            />
          </div>
        </aside>

        <div className="lg:col-span-9 space-y-10">
          <ProductGrid
            products={products}
            isLoading={loading}
            error={error}
            onRetry={fetchProducts}
            onResetFilters={resetAllFilters}
            columns={3}
            skeletonCount={6}
          />

          <Pagination
            currentPage={filters.page ?? 1}
            totalPages={totalPages}
            onPageChange={(page) => {
              updateFilters({ page });
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        </div>
      </div>

      {/* Mobile Filters Drawer */}
      <Drawer
        isOpen={mobileFiltersOpen}
        onClose={() => setMobileFiltersOpen(false)}
        title="Filter Catalog"
        subtitle={`${total} matching objects`}
        position="left"
        footer={
          <Button
            fullWidth
            onClick={() => setMobileFiltersOpen(false)}
          >
            Show {total} Results
          </Button>
        }
      >
        <FilterSidebar
          categories={categories}
          filters={filters}
          onChange={updateFilters}
          onReset={resetAllFilters}
        />
      </Drawer>
    </div>
  );
}
