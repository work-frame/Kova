import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Search } from 'lucide-react';
import { Modal, Skeleton } from '@/components/ui';
import { Product } from '@/types';
import { productService } from '@/services/productService';
import { formatCurrency } from '@/utils/format';

const QUICK_TERMS = ['Monolith', 'Storm Shell', 'Lamp', 'Titanium', 'Leather'];

export function SearchOverlay({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await productService.getProducts({
          search: query,
          pageSize: 6,
        });
        if (!cancelled) setResults(res.items);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, isOpen]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onClose();
    navigate(`/shop?search=${encodeURIComponent(query)}`);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg">
      <div className="space-y-5 pt-2">
        <form onSubmit={handleSubmit} className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[#807f78]" />
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search KOVA objects, materials, or SKU..."
            className="h-12 w-full rounded-xl border border-[rgba(243,241,234,0.16)] bg-[#08080a] pl-11 pr-24 text-sm text-[#f3f1ea] placeholder:text-[#807f78] focus:border-[#ff3b1d] focus:outline-none"
          />
          <button
            type="submit"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg bg-[#ff3b1d] px-3 py-1.5 text-xs font-semibold text-[#08080a] hover:bg-[#ff6a3d] transition-colors cursor-pointer"
          >
            View All
          </button>
        </form>

        {/* Quick suggestions */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium uppercase tracking-[0.18em] text-[#807f78]">
            Popular:
          </span>
          {QUICK_TERMS.map((term) => (
            <button
              key={term}
              type="button"
              onClick={() => setQuery(term)}
              className="rounded-full border border-[rgba(243,241,234,0.14)] bg-[#17171b] px-3 py-1 text-xs text-[#b5b2a8] hover:border-[#ff3b1d] hover:text-[#f3f1ea] transition-colors cursor-pointer"
            >
              {term}
            </button>
          ))}
        </div>

        {/* Results */}
        <div className="border-t border-[rgba(243,241,234,0.1)] pt-4">
          {loading ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-20 w-full rounded-xl" />
              ))}
            </div>
          ) : results.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#807f78]">
              No objects matched "{query}". Try another term or browse the shop.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {results.map((product) => (
                <Link
                  key={product.id}
                  to={`/product/${product.slug}`}
                  onClick={onClose}
                  className="flex items-center gap-3.5 rounded-xl border border-[rgba(243,241,234,0.1)] bg-[#17171b] p-2.5 hover:border-[#ff3b1d] transition-colors group"
                >
                  <img
                    src={product.images[0]}
                    alt={product.name}
                    className="h-16 w-16 shrink-0 rounded-lg bg-[#08080a] object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] uppercase tracking-[0.14em] text-[#807f78]">
                      {product.categoryName}
                    </p>
                    <p className="truncate text-sm font-semibold text-[#f3f1ea] group-hover:text-[#ff3b1d] transition-colors">
                      {product.name}
                    </p>
                    <p className="mt-0.5 font-mono text-xs text-[#b5b2a8] tabular-nums">
                      {formatCurrency(product.price)}
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 text-[#807f78] group-hover:translate-x-0.5 group-hover:text-[#ff3b1d] transition-all shrink-0 mr-1" />
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
