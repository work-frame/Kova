import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface PaginationProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  className?: string;
}

export function Pagination({
  currentPage,
  totalPages,
  onPageChange,
  className,
}: PaginationProps) {
  if (totalPages <= 1) return null;

  const pages = Array.from({ length: totalPages }, (_, i) => i + 1);

  return (
    <nav
      aria-label="Pagination"
      className={cn('flex items-center justify-center gap-1.5', className)}
    >
      <button
        type="button"
        disabled={currentPage <= 1}
        onClick={() => onPageChange(currentPage - 1)}
        aria-label="Previous page"
        className="flex h-10 w-10 items-center justify-center rounded-full border border-[rgba(243,241,234,0.16)] bg-[#111114] text-[#f3f1ea] hover:border-[#ff3b1d] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
      >
        <ChevronLeft className="h-4 w-4" />
      </button>

      {pages.map((page) => {
        const active = page === currentPage;
        return (
          <button
            key={page}
            type="button"
            onClick={() => onPageChange(page)}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex h-10 min-w-10 px-3 items-center justify-center rounded-full text-xs font-medium tabular-nums transition-all cursor-pointer',
              active
                ? 'bg-[#ff3b1d] text-[#08080a] font-semibold'
                : 'border border-transparent text-[#807f78] hover:border-[rgba(243,241,234,0.16)] hover:bg-[#111114] hover:text-[#f3f1ea]'
            )}
          >
            {page}
          </button>
        );
      })}

      <button
        type="button"
        disabled={currentPage >= totalPages}
        onClick={() => onPageChange(currentPage + 1)}
        aria-label="Next page"
        className="flex h-10 w-10 items-center justify-center rounded-full border border-[rgba(243,241,234,0.16)] bg-[#111114] text-[#f3f1ea] hover:border-[#ff3b1d] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
      >
        <ChevronRight className="h-4 w-4" />
      </button>
    </nav>
  );
}
