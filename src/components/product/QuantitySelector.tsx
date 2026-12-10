import { Minus, Plus } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface QuantitySelectorProps {
  value: number;
  max?: number;
  min?: number;
  onChange: (next: number) => void;
  size?: 'sm' | 'md';
  disabled?: boolean;
}

export function QuantitySelector({
  value,
  max = 99,
  min = 1,
  onChange,
  size = 'md',
  disabled = false,
}: QuantitySelectorProps) {
  const height = size === 'sm' ? 'h-9' : 'h-11';
  const btnWidth = size === 'sm' ? 'w-9' : 'w-11';

  return (
    <div
      className={cn(
        'inline-flex items-center rounded-full border border-[rgba(243,241,234,0.16)] bg-[#111114]',
        height,
        disabled && 'opacity-50 pointer-events-none'
      )}
    >
      <button
        type="button"
        onClick={() => onChange(Math.max(min, value - 1))}
        disabled={value <= min || disabled}
        aria-label="Decrease quantity"
        className={cn(
          'flex h-full items-center justify-center rounded-l-full text-[#f3f1ea] hover:bg-[#17171b] hover:text-[#ff3b1d] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer',
          btnWidth
        )}
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <span
        className="min-w-8 text-center font-mono text-xs font-medium text-[#f3f1ea] tabular-nums select-none"
        aria-live="polite"
      >
        {value}
      </span>
      <button
        type="button"
        onClick={() => onChange(Math.min(max, value + 1))}
        disabled={value >= max || disabled}
        aria-label="Increase quantity"
        className={cn(
          'flex h-full items-center justify-center rounded-r-full text-[#f3f1ea] hover:bg-[#17171b] hover:text-[#ff3b1d] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer',
          btnWidth
        )}
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
