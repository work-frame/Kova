import { useEffect, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { Heart, Search, ShoppingBag, User } from 'lucide-react';
import { useCart } from '@/context/CartContext';
import { useWishlist } from '@/context/WishlistContext';
import { useAuth } from '@/context/AuthContext';
import { cn } from '@/utils/cn';
import { MobileNav } from './MobileNav';
import { SearchOverlay } from './SearchOverlay';

const NAV_LINKS = [
  { label: 'Shop All', to: '/shop' },
  { label: 'Carry', to: '/shop/modular-carry' },
  { label: 'Apparel', to: '/shop/technical-apparel' },
  { label: 'Desk', to: '/shop/desk-instruments' },
  { label: 'Travel', to: '/shop/travel-systems' },
];

export function Navbar() {
  const { itemCount, openDrawer } = useCart();
  const { wishlistIds } = useWishlist();
  const { user, isAuthenticated } = useAuth();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    const handleScroll = () => {
      setScrolled(window.scrollY > 24);
    };
    handleScroll();
    window.addEventListener('keydown', handleKey);
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  return (
    <>
      <header
        className={cn(
          'fixed inset-x-0 top-0 z-50 transition-colors duration-300',
          scrolled
            ? 'bg-[#08080a]/85 backdrop-blur-md border-b border-[rgba(243,241,234,0.1)]'
            : 'bg-gradient-to-b from-[#08080a]/80 to-transparent'
        )}
      >
        <div className="flex h-20 items-center justify-between px-[var(--gutter)]">
          {/* Left: Brand Monogram + Name */}
          <div className="flex items-center gap-4 lg:gap-12">
            <Link
              to="/"
              className="group flex items-center gap-3 text-[#f3f1ea]"
              aria-label="KOVA Home"
            >
              <span className="grid h-10 w-10 place-items-center rounded-full border border-[rgba(243,241,234,0.22)] font-sans text-xs font-semibold tracking-[-0.01em] transition-colors duration-300 group-hover:border-[#ff3b1d] group-hover:text-[#ff3b1d]">
                KV
              </span>
              <span className="hidden sm:inline text-[13px] font-medium uppercase tracking-[0.22em] text-[#807f78] transition-colors duration-300 group-hover:text-[#f3f1ea]">
                KOVA
              </span>
            </Link>

            {/* Desktop Nav */}
            <nav aria-label="Primary" className="hidden md:flex items-center gap-8 lg:gap-10">
              {NAV_LINKS.map((link) => (
                <NavLink
                  key={link.to}
                  to={link.to}
                  end={link.to === '/shop'}
                  className={({ isActive }) =>
                    cn(
                      'group relative py-1 text-[13px] font-medium uppercase tracking-[0.18em] transition-colors duration-300',
                      isActive ? 'text-[#f3f1ea]' : 'text-[#807f78] hover:text-[#f3f1ea]'
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <span>{link.label}</span>
                      <span
                        className={cn(
                          'absolute -bottom-1 left-0 h-px bg-[#ff3b1d] transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
                          isActive ? 'w-full' : 'w-0 group-hover:w-full'
                        )}
                      />
                    </>
                  )}
                </NavLink>
              ))}
            </nav>
          </div>

          {/* Right: Actions + Mobile Burger */}
          <div className="flex items-center gap-1.5 sm:gap-2.5">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Search catalog"
              className="flex h-10 items-center gap-2 rounded-full border border-transparent px-3 text-[#807f78] hover:border-[rgba(243,241,234,0.16)] hover:text-[#f3f1ea] transition-all cursor-pointer"
            >
              <Search className="h-4 w-4" />
              <span className="hidden xl:inline text-[11px] uppercase tracking-[0.18em]">
                Search
              </span>
              <kbd className="hidden xl:inline-flex items-center rounded border border-[rgba(243,241,234,0.16)] bg-[#111114] px-1.5 py-0.5 font-mono text-[10px] text-[#807f78]">
                ⌘K
              </kbd>
            </button>

            <Link
              to="/account/wishlist"
              aria-label={`Wishlist (${wishlistIds.length} items)`}
              className="relative flex h-10 w-10 items-center justify-center rounded-full text-[#807f78] hover:bg-[#111114] hover:text-[#f3f1ea] transition-colors"
            >
              <Heart className="h-[18px] w-[18px]" />
              {wishlistIds.length > 0 && (
                <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#ff3b1d] px-1 font-mono text-[10px] font-semibold text-[#08080a]">
                  {wishlistIds.length}
                </span>
              )}
            </Link>

            <Link
              to={isAuthenticated ? '/account' : '/login'}
              aria-label={isAuthenticated ? 'Member account' : 'Sign in'}
              className="hidden sm:flex h-10 w-10 items-center justify-center rounded-full text-[#807f78] hover:bg-[#111114] hover:text-[#f3f1ea] transition-colors"
            >
              {isAuthenticated && user ? (
                <span className="flex h-7 w-7 items-center justify-center rounded-full border border-[#ff3b1d] bg-[#17171b] font-sans text-[11px] font-semibold text-[#f3f1ea]">
                  {user.avatarInitials}
                </span>
              ) : (
                <User className="h-[18px] w-[18px]" />
              )}
            </Link>

            <button
              type="button"
              onClick={openDrawer}
              aria-label={`Open shopping bag (${itemCount} items)`}
              className="relative flex h-10 items-center gap-2 rounded-full border border-[rgba(243,241,234,0.22)] bg-[#111114] px-4 text-[#f3f1ea] hover:border-[#ff3b1d] hover:bg-[#ff3b1d] hover:text-[#08080a] transition-all duration-300 cursor-pointer"
            >
              <ShoppingBag className="h-4 w-4" />
              <span className="font-mono text-xs font-medium tabular-nums">
                {itemCount}
              </span>
            </button>

            {/* Animated 3-bar Burger (<md) */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              className="relative z-[60] flex h-10 w-10 flex-col items-center justify-center gap-[5px] md:hidden cursor-pointer"
            >
              <span
                className={cn(
                  'h-[2px] w-6 bg-[#f3f1ea] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
                  mobileMenuOpen && 'translate-y-[7px] rotate-45'
                )}
              />
              <span
                className={cn(
                  'h-[2px] w-6 bg-[#f3f1ea] transition-opacity duration-200',
                  mobileMenuOpen && 'opacity-0'
                )}
              />
              <span
                className={cn(
                  'h-[2px] w-6 bg-[#f3f1ea] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
                  mobileMenuOpen && '-translate-y-[7px] -rotate-45'
                )}
              />
            </button>
          </div>
        </div>
      </header>

      {/* Spacer for non-home routes so fixed header doesn't overlap top breadcrumbs */}
      <MobileNav
        isOpen={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        onOpenSearch={() => {
          setMobileMenuOpen(false);
          setSearchOpen(true);
        }}
      />

      <SearchOverlay isOpen={searchOpen} onClose={() => setSearchOpen(false)} />
    </>
  );
}
