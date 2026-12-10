import { Ruler } from 'lucide-react';
import {
  ProductColorOption,
  ProductSizeOption,
  ProductVariant,
} from '@/types';
import { cn } from '@/utils/cn';

export interface VariantSelectorProps {
  colors: ProductColorOption[];
  sizes: ProductSizeOption[];
  variants: ProductVariant[];
  selectedColorId: string;
  selectedSizeId: string;
  onSelectColor: (colorId: string) => void;
  onSelectSize: (sizeId: string) => void;
  onOpenSizeGuide?: () => void;
}

export function VariantSelector({
  colors,
  sizes,
  variants,
  selectedColorId,
  selectedSizeId,
  onSelectColor,
  onSelectSize,
  onOpenSizeGuide,
}: VariantSelectorProps) {
  const activeColor = colors.find((c) => c.id === selectedColorId);
  const activeSize = sizes.find((s) => s.id === selectedSizeId);

  const isSizeAvailableForColor = (sizeId: string) => {
    const v = variants.find(
      (variant) =>
        variant.colorId === selectedColorId && variant.sizeId === sizeId
    );
    return Boolean(v?.inStock);
  };

  return (
    <div className="space-y-5">
      {/* Finish / Colorway */}
      <div>
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-[0.18em] text-[#807f78]">
            Finish
          </span>
          <span className="text-xs font-medium text-[#f3f1ea]">
            {activeColor?.name}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {colors.map((color) => {
            const selected = color.id === selectedColorId;
            return (
              <button
                key={color.id}
                type="button"
                onClick={() => onSelectColor(color.id)}
                aria-label={`Select finish ${color.name}`}
                aria-pressed={selected}
                className={cn(
                  'flex h-11 min-w-11 items-center gap-2 rounded-full border px-3.5 transition-all cursor-pointer',
                  selected
                    ? 'border-[#ff3b1d] bg-[#17171b] ring-1 ring-[#ff3b1d]'
                    : 'border-[rgba(243,241,234,0.14)] bg-[#111114] hover:border-[rgba(243,241,234,0.3)]'
                )}
              >
                <span
                  className="h-4 w-4 rounded-full border border-white/25 shrink-0"
                  style={{ backgroundColor: color.hex }}
                />
                <span className="text-xs font-medium text-[#f3f1ea] pr-1">
                  {color.name}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Size / Edition */}
      <div>
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium uppercase tracking-[0.18em] text-[#807f78]">
              Size / Edition
            </span>
            {activeSize?.detail && (
              <span className="text-xs text-[#807f78]">· {activeSize.detail}</span>
            )}
          </div>
          {onOpenSizeGuide && (
            <button
              type="button"
              onClick={onOpenSizeGuide}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#807f78] underline underline-offset-4 hover:text-[#ff3b1d] cursor-pointer"
            >
              <Ruler className="h-3.5 w-3.5" />
              <span>Specs & Fit Guide</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2.5">
          {sizes.map((size) => {
            const selected = size.id === selectedSizeId;
            const available = isSizeAvailableForColor(size.id);
            return (
              <button
                key={size.id}
                type="button"
                onClick={() => onSelectSize(size.id)}
                aria-pressed={selected}
                className={cn(
                  'min-h-11 rounded-xl border px-4 py-2 text-xs font-medium transition-all cursor-pointer',
                  selected
                    ? 'border-[#ff3b1d] bg-[#ff3b1d] text-[#08080a] font-semibold'
                    : available
                      ? 'border-[rgba(243,241,234,0.16)] bg-[#111114] text-[#f3f1ea] hover:border-[#f3f1ea]'
                      : 'border-[rgba(243,241,234,0.08)] bg-[#111114]/60 text-[#807f78] line-through'
                )}
              >
                {size.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
