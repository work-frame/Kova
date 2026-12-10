import { NavLink, Outlet, Link, useLocation } from 'react-router-dom';
import {
  Heart,
  LogOut,
  Package,
  Settings,
  User as UserIcon,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { Breadcrumbs, Button } from '@/components/ui';
import { cn } from '@/utils/cn';

const ACCOUNT_TABS = [
  { label: 'Profile', to: '/account', icon: UserIcon, end: true },
  { label: 'Orders', to: '/account/orders', icon: Package, end: false },
  { label: 'Wishlist', to: '/account/wishlist', icon: Heart, end: false },
  { label: 'Settings', to: '/account/settings', icon: Settings, end: false },
];

export function AccountLayout() {
  const { user, isAuthenticated, loginAsDemoMember, logout } = useAuth();
  const { pathname } = useLocation();
  const isWishlistRoute = pathname.startsWith('/account/wishlist');

  if (!isAuthenticated && !isWishlistRoute) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 sm:px-6 text-center space-y-6">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-[rgba(243,241,234,0.1)] bg-[#111114]">
          <UserIcon className="h-6 w-6 text-[#f3f1ea]" />
        </div>
        <div>
          <h1 className="font-display uppercase tracking-[-0.01em] leading-[0.95] text-4xl sm:text-5xl text-[#f3f1ea]">
            Member Account Access
          </h1>
          <p className="mt-2 text-sm text-[#b5b2a8]">
            Sign in to view your order history, serialized hardware warranties,
            and studio shipping addresses.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link to="/login">
            <Button size="lg">Sign In</Button>
          </Link>
          <Button variant="outline" size="lg" onClick={loginAsDemoMember}>
            Preview Demo Account
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 sm:py-12 lg:px-10">
      <Breadcrumbs
        items={[{ label: 'Home', to: '/' }, { label: 'Account' }]}
      />

      <div className="mt-5 flex flex-col gap-4 border-b border-[rgba(243,241,234,0.1)] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display uppercase leading-[0.95] text-4xl sm:text-5xl tracking-[-0.01em] text-[#f3f1ea]">
            {user ? `Hello, ${user.firstName}` : 'Saved Wishlist'}
          </h1>
          <p className="mt-1 text-sm text-[#b5b2a8]">
            {user
              ? `${user.email} · Member Account`
              : 'Sign in anytime to sync saved objects across devices.'}
          </p>
        </div>
        {user ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={logout}
            leftIcon={<LogOut className="h-4 w-4" />}
          >
            Sign Out
          </Button>
        ) : (
          <Link to="/login">
            <Button variant="outline" size="sm">
              Sign In
            </Button>
          </Link>
        )}
      </div>

      {/* Mobile horizontal tabs */}
      <nav
        aria-label="Account navigation"
        className="mt-6 flex gap-2 overflow-x-auto pb-2 lg:hidden"
      >
        {ACCOUNT_TABS.map((tab) => {
          const Icon = tab.icon;
          return (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.end}
              className={({ isActive }) =>
                cn(
                  'inline-flex shrink-0 items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium transition-colors',
                  isActive
                    ? 'border-[#f3f1ea] bg-[#f3f1ea] text-[#08080a]'
                    : 'border-[rgba(243,241,234,0.1)] bg-[#111114] text-[#b5b2a8]'
                )
              }
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </NavLink>
          );
        })}
      </nav>

      <div className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:block lg:col-span-3">
          <nav
            aria-label="Account sections"
            className="sticky top-24 rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-3 space-y-1"
          >
            {ACCOUNT_TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <NavLink
                  key={tab.to}
                  to={tab.to}
                  end={tab.end}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium transition-colors',
                      isActive
                        ? 'bg-[#f3f1ea] text-[#08080a]'
                        : 'text-[#b5b2a8] hover:bg-[#17171b] hover:text-[#f3f1ea]'
                    )
                  }
                >
                  <Icon className="h-4 w-4" />
                  <span>{tab.label}</span>
                </NavLink>
              );
            })}
          </nav>
        </aside>

        <div className="lg:col-span-9">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
