import { Category, CategorySlug, ProductFilterParams } from '@/types';
import { Button } from '@/components/ui';
import { cn } from '@/utils/cn';

const PRICE_PRESETS = [
  { label: 'All Prices', min: undefined, max: undefined },
  { label: 'Under ₦200,000', min: undefined, max: 200000 },
  { label: '₦200,000 - ₦400,000', min: 200000, max: 400000 },
  { label: '₦400,000+', min: 400000, max: undefined },
];

const COLOR_FILTERS = [
  { id: 'obsidian', label: 'Obsidian', hex: '#181817' },
  { id: 'slate', label: 'Slate', hex: '#38414A' },
  { id: 'moss', label: 'Deep Moss', hex: '#3E5641' },
  { id: 'cognac', label: 'Cognac', hex: '#9E542E' },
  { id: 'alabaster', label: 'Stone / Oat', hex: '#DDD6C9' },
];

export interface FilterSidebarProps {
  categories: Category[];
  filters: ProductFilterParams;
  onChange: (next: Partial<ProductFilterParams>) => void;
  onReset: () => void;
}

export function FilterSidebar({
  categories,
  filters,
  onChange,
  onReset,
}: FilterSidebarProps) {
  const activeColors = filters.colors ?? [];

  const toggleColor = (colorId: string) => {
    const next = activeColors.includes(colorId)
      ? activeColors.filter((c) => c !== colorId)
      : [...activeColors, colorId];
    onChange({ colors: next, page: 1 });
  };

  return (
    <div className="space-y-7">
      {/* Categories */}
      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#807f78] mb-3">
          Category
        </h3>
        <ul className="space-y-1">
          <li>
            <button
              type="button"
              onClick={() => onChange({ category: 'all', page: 1 })}
              className={cn(
                'flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm transition-colors cursor-pointer',
                (!filters.category || filters.category === 'all')
                  ? 'bg-[#ff3b1d] font-semibold text-[#08080a]'
                  : 'text-[#807f78] hover:bg-[#17171b] hover:text-[#f3f1ea]'
              )}
            >
              <span>All Objects</span>
            </button>
          </li>
          {categories.map((cat) => {
            const active = filters.category === cat.slug;
            return (
              <li key={cat.id}>
                <button
                  type="button"
                  onClick={() =>
                    onChange({ category: cat.slug as CategorySlug, page: 1 })
                  }
                  className={cn(
                    'flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm transition-colors cursor-pointer',
                    active
                      ? 'bg-[#ff3b1d] font-semibold text-[#08080a]'
                      : 'text-[#807f78] hover:bg-[#17171b] hover:text-[#f3f1ea]'
                  )}
                >
                  <span>{cat.name}</span>
                  <span
                    className={cn(
                      'font-mono text-xs',
                      active ? 'text-[#08080a]/80' : 'text-[#807f78]'
                    )}
                  >
                    {cat.productCount}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Price Range */}
      <div className="border-t border-[rgba(243,241,234,0.1)] pt-6">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#807f78] mb-3">
          Price Range
        </h3>
        <div className="space-y-1.5">
          {PRICE_PRESETS.map((preset) => {
            const active =
              filters.minPrice === preset.min && filters.maxPrice === preset.max;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() =>
                  onChange({
                    minPrice: preset.min,
                    maxPrice: preset.max,
                    page: 1,
                  })
                }
                className={cn(
                  'flex w-full items-center justify-between rounded-xl px-3 py-2 text-sm transition-colors cursor-pointer',
                  active
                    ? 'bg-[#17171b] font-medium text-[#f3f1ea] border border-[rgba(243,241,234,0.18)]'
                    : 'text-[#807f78] hover:bg-[#111114] hover:text-[#f3f1ea]'
                )}
              >
                <span>{preset.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Finishes */}
      <div className="border-t border-[rgba(243,241,234,0.1)] pt-6">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#807f78] mb-3">
          Finish
        </h3>
        <div className="flex flex-wrap gap-2">
          {COLOR_FILTERS.map((color) => {
            const selected = activeColors.includes(color.id);
            return (
              <button
                key={color.id}
                type="button"
                onClick={() => toggleColor(color.id)}
                aria-pressed={selected}
                className={cn(
                  'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs transition-all cursor-pointer',
                  selected
                    ? 'border-[#ff3b1d] bg-[#ff3b1d] text-[#08080a] font-semibold'
                    : 'border-[rgba(243,241,234,0.14)] bg-[#111114] text-[#f3f1ea] hover:border-[rgba(243,241,234,0.3)]'
                )}
              >
                <span
                  className="h-3 w-3 rounded-full border border-white/25"
                  style={{ backgroundColor: color.hex }}
                />
                <span>{color.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Availability & Rating */}
      <div className="border-t border-[rgba(243,241,234,0.1)] pt-6 space-y-4">
        <label className="flex items-center justify-between gap-3 cursor-pointer">
          <span className="text-sm font-medium text-[#f3f1ea]">In Stock Only</span>
          <input
            type="checkbox"
            checked={Boolean(filters.inStockOnly)}
            onChange={(e) =>
              onChange({ inStockOnly: e.target.checked, page: 1 })
            }
            className="h-4 w-4 rounded border-[rgba(243,241,234,0.3)] bg-[#111114] accent-[#ff3b1d] cursor-pointer"
          />
        </label>

        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#807f78] mb-2.5">
            Minimum Rating
          </h3>
          <div className="flex gap-2">
            {[0, 4.5, 4.8].map((ratingVal) => {
              const active = (filters.minRating ?? 0) === ratingVal;
              return (
                <button
                  key={ratingVal}
                  type="button"
                  onClick={() => onChange({ minRating: ratingVal, page: 1 })}
                  className={cn(
                    'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                    active
                      ? 'border-[#ff3b1d] bg-[#ff3b1d] text-[#08080a] font-semibold'
                      : 'border-[rgba(243,241,234,0.14)] bg-[#111114] text-[#807f78] hover:border-[#f3f1ea] hover:text-[#f3f1ea]'
                  )}
                >
                  {ratingVal === 0 ? 'Any' : `${ratingVal}★+`}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="pt-2">
        <Button variant="outline" size="sm" fullWidth onClick={onReset}>
          Reset All Filters
        </Button>
      </div>
    </div>
  );
}
