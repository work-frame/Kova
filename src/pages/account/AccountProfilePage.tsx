import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, MapPin, Package } from 'lucide-react';
import { Order, SavedAddress } from '@/types';
import { accountService } from '@/services/accountService';
import { useAuth } from '@/context/AuthContext';
import { useWishlist } from '@/context/WishlistContext';
import { Badge, Skeleton } from '@/components/ui';
import { formatCurrency, formatDate } from '@/utils/format';

export function AccountProfilePage() {
  const { user, recentOrders } = useAuth();
  const { wishlistIds } = useWishlist();

  const [orders, setOrders] = useState<Order[]>([]);
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      accountService.getOrders(),
      accountService.getSavedAddresses(),
    ])
      .then(([ordRes, addrRes]) => {
        setOrders([...recentOrders, ...ordRes.data]);
        setAddresses(addrRes.data);
      })
      .finally(() => setLoading(false));
  }, [recentOrders]);

  const defaultAddr = addresses.find((a) => a.isDefault) ?? addresses[0];
  const latestOrder = orders[0];

  return (
    <div className="space-y-8">
      {/* Summary metrics */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-5">
          <p className="font-mono text-[11px] uppercase tracking-wider text-[#807f78]">
            Orders Placed
          </p>
          <p className="mt-2 font-display uppercase tracking-[-0.01em] text-2xl text-[#f3f1ea] tabular-nums">
            {loading ? '—' : orders.length}
          </p>
        </div>
        <div className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-5">
          <p className="font-mono text-[11px] uppercase tracking-wider text-[#807f78]">
            Saved Wishlist
          </p>
          <p className="mt-2 font-display uppercase tracking-[-0.01em] text-2xl text-[#f3f1ea] tabular-nums">
            {wishlistIds.length}
          </p>
        </div>
        <div className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-5">
          <p className="font-mono text-[11px] uppercase tracking-wider text-[#807f78]">
            Member Since
          </p>
          <p className="mt-2 font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
            {user ? formatDate(user.memberSince) : '—'}
          </p>
        </div>
      </div>

      {/* Member Info & Default Address */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
              Member Identity
            </h2>
            <Link
              to="/account/settings"
              className="text-xs font-medium text-[#ff3b1d] hover:underline"
            >
              Edit
            </Link>
          </div>
          {user && (
            <dl className="space-y-2.5 text-sm">
              <div>
                <dt className="text-xs text-[#807f78]">Name</dt>
                <dd className="font-medium text-[#f3f1ea]">
                  {user.firstName} {user.lastName}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[#807f78]">Email</dt>
                <dd className="text-[#f3f1ea]">{user.email}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#807f78]">Phone</dt>
                <dd className="text-[#f3f1ea]">{user.phone ?? 'Not set'}</dd>
              </div>
            </dl>
          )}
        </div>

        <div className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
              Default Destination
            </h2>
            <MapPin className="h-4 w-4 text-[#807f78]" />
          </div>
          {loading ? (
            <Skeleton className="h-20 w-full" />
          ) : defaultAddr ? (
            <div className="text-sm text-[#f3f1ea] leading-relaxed">
              <p className="font-medium">{defaultAddr.label}</p>
              <p className="text-[#b5b2a8] mt-1">
                {defaultAddr.addressLine1}
                <br />
                {defaultAddr.city}, {defaultAddr.state} {defaultAddr.postalCode}
                <br />
                {defaultAddr.country}
              </p>
            </div>
          ) : null}
        </div>
      </div>

      {/* Latest Order */}
      <div className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
            Most Recent Order
          </h2>
          <Link
            to="/account/orders"
            className="inline-flex items-center gap-1 text-xs font-medium text-[#f3f1ea] hover:text-[#ff6a3d]"
          >
            <span>All Orders</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {loading ? (
          <Skeleton className="h-24 w-full" />
        ) : latestOrder ? (
          <Link
            to={`/account/orders/${latestOrder.id}`}
            className="flex flex-col gap-4 rounded-xl border border-[rgba(243,241,234,0.1)] bg-[#17171b] p-4 sm:flex-row sm:items-center sm:justify-between hover:border-[#f3f1ea] transition-colors"
          >
            <div className="flex items-center gap-3.5">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#111114] border border-[rgba(243,241,234,0.1)]">
                <Package className="h-5 w-5 text-[#f3f1ea]" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-semibold text-[#f3f1ea]">
                    {latestOrder.orderNumber}
                  </span>
                  <Badge variant="neutral">{latestOrder.status}</Badge>
                </div>
                <p className="mt-0.5 text-xs text-[#b5b2a8]">
                  {formatDate(latestOrder.createdAt)} · {latestOrder.items.length}{' '}
                  {latestOrder.items.length === 1 ? 'object' : 'objects'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-4 sm:justify-end">
              <span className="font-mono text-sm font-semibold text-[#f3f1ea]">
                {formatCurrency(latestOrder.total)}
              </span>
              <ArrowRight className="h-4 w-4 text-[#807f78]" />
            </div>
          </Link>
        ) : null}
      </div>
    </div>
  );
}
