import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Heart, Search, User } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useWishlist } from '@/context/WishlistContext';
import { cn } from '@/utils/cn';

const MOBILE_CATEGORIES = [
  { label: 'Shop All Objects', to: '/shop' },
  { label: 'Modular Carry', to: '/shop/modular-carry' },
  { label: 'Technical Apparel', to: '/shop/technical-apparel' },
  { label: 'Desk Instruments', to: '/shop/desk-instruments' },
  { label: 'Travel Systems', to: '/shop/travel-systems' },
];

export function MobileNav({
  isOpen,
  onClose,
  onOpenSearch,
}: {
  isOpen: boolean;
  onClose: () => void;
  onOpenSearch: () => void;
}) {
  const { isAuthenticated, user } = useAuth();
  const { wishlistIds } = useWishlist();

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, onClose]);

  return (
    <div
      aria-hidden={!isOpen}
      className={cn(
        'fixed inset-0 z-40 flex flex-col justify-between bg-[#08080a] px-[var(--gutter)] pt-28 pb-10 md:hidden transition-opacity duration-[450ms] ease-out',
        isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
      )}
    >
      <div className="space-y-8">
        <button
          type="button"
          onClick={onOpenSearch}
          className="flex h-12 w-full items-center gap-3 rounded-full border border-[rgba(243,241,234,0.18)] bg-[#111114] px-5 text-sm text-[#807f78] cursor-pointer"
        >
          <Search className="h-4 w-4 text-[#ff3b1d]" />
          <span>Search objects, materials, SKUs...</span>
        </button>

        <nav aria-label="Mobile Navigation" className="flex flex-col gap-5">
          {MOBILE_CATEGORIES.map((item, idx) => (
            <div key={item.to} className="overflow-hidden">
              <Link
                to={item.to}
                onClick={onClose}
                style={{
                  transitionDelay: isOpen ? `${120 + idx * 60}ms` : '0ms',
                }}
                className={cn(
                  'block font-display text-4xl uppercase leading-none tracking-[-0.01em] text-[#f3f1ea] hover:text-[#ff3b1d] transition-all duration-[420ms] ease-out',
                  isOpen ? 'translate-y-0 opacity-100' : 'translate-y-12 opacity-0'
                )}
              >
                {item.label}
              </Link>
            </div>
          ))}
        </nav>
      </div>

      <div className="grid grid-cols-2 gap-3 border-t border-[rgba(243,241,234,0.1)] pt-6">
        <Link
          to={isAuthenticated ? '/account' : '/login'}
          onClick={onClose}
          className="flex h-12 items-center justify-center gap-2 rounded-full border border-[rgba(243,241,234,0.16)] bg-[#111114] px-4 text-xs font-medium uppercase tracking-[0.14em] text-[#f3f1ea]"
        >
          <User className="h-4 w-4 text-[#ff3b1d]" />
          <span>{isAuthenticated && user ? user.firstName : 'Account'}</span>
        </Link>

        <Link
          to="/account/wishlist"
          onClick={onClose}
          className="flex h-12 items-center justify-center gap-2 rounded-full border border-[rgba(243,241,234,0.16)] bg-[#111114] px-4 text-xs font-medium uppercase tracking-[0.14em] text-[#f3f1ea]"
        >
          <Heart className="h-4 w-4 text-[#ff3b1d]" />
          <span>Saved ({wishlistIds.length})</span>
        </Link>
      </div>
    </div>
  );
}
