import { Star } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface RatingProps {
  value: number;
  count?: number;
  size?: 'sm' | 'md';
  showNumeric?: boolean;
  className?: string;
}

export function Rating({
  value,
  count,
  size = 'sm',
  showNumeric = true,
  className,
}: RatingProps) {
  const starSize = size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4';

  return (
    <div
      className={cn('inline-flex items-center gap-1.5', className)}
      aria-label={`Rated ${value.toFixed(1)} out of 5 stars`}
    >
      <div className="flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map((star) => {
          const filled = value >= star - 0.25;
          return (
            <Star
              key={star}
              className={cn(
                starSize,
                filled
                  ? 'fill-[#ff3b1d] text-[#ff3b1d]'
                  : 'fill-transparent text-[rgba(243,241,234,0.22)]'
              )}
              aria-hidden="true"
            />
          );
        })}
      </div>
      {showNumeric && (
        <span className="text-xs font-medium text-[#f3f1ea] tabular-nums">
          {value.toFixed(1)}
        </span>
      )}
      {typeof count === 'number' && (
        <span className="text-xs text-[#807f78] tabular-nums">({count})</span>
      )}
    </div>
  );
}
