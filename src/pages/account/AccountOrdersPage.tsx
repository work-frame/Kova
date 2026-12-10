import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Package } from 'lucide-react';
import { Order, OrderStatus } from '@/types';
import { accountService } from '@/services/accountService';
import { useAuth } from '@/context/AuthContext';
import {
  Badge,
  EmptyState,
  ErrorState,
  Skeleton,
} from '@/components/ui';
import { formatCurrency, formatDate } from '@/utils/format';
import { cn } from '@/utils/cn';

const STATUS_BADGE: Record<
  OrderStatus,
  'neutral' | 'dark' | 'success' | 'warning' | 'danger'
> = {
  confirmed: 'dark',
  processing: 'warning',
  shipped: 'neutral',
  delivered: 'success',
  cancelled: 'danger',
};

export function AccountOrdersPage() {
  const navigate = useNavigate();
  const { user, recentOrders } = useAuth();

  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>('all');

  const loadOrders = async () => {
    setLoading(true);
    setError(null);
    try {
      if (!user) return;
      const res = await accountService.getOrders(user.id);
      setOrders([...recentOrders, ...res.data]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load orders.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOrders();
  }, [recentOrders, user]);

  const filtered =
    filterStatus === 'all'
      ? orders
      : orders.filter((o) => o.status === filterStatus);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display uppercase tracking-[-0.01em] text-xl text-[#f3f1ea]">
          Order History
        </h2>
        <div className="flex flex-wrap gap-1.5">
          {['all', 'confirmed', 'shipped', 'delivered'].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setFilterStatus(st)}
              className={cn(
                'rounded-full px-3.5 py-1.5 text-xs font-medium capitalize transition-colors cursor-pointer',
                filterStatus === st
                  ? 'bg-[#f3f1ea] text-[#08080a]'
                  : 'border border-[rgba(243,241,234,0.1)] bg-[#111114] text-[#b5b2a8] hover:border-[#f3f1ea]'
              )}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={loadOrders} />
      ) : loading ? (
        <div className="space-y-4">
          <Skeleton className="h-32 w-full rounded-2xl" />
          <Skeleton className="h-32 w-full rounded-2xl" />
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Package className="h-6 w-6" />}
          title="No orders in this status"
          description="Explore KOVA carry, apparel, and workspace objects to place your first order."
          actionLabel="Explore Shop"
          onAction={() => navigate('/shop')}
        />
      ) : (
        <div className="space-y-4">
          {filtered.map((order) => (
            <Link
              key={order.id}
              to={`/account/orders/${order.id}`}
              className="block rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-5 hover:border-[#f3f1ea] transition-colors"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(243,241,234,0.1)] pb-4">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-mono text-sm font-semibold text-[#f3f1ea]">
                    {order.orderNumber}
                  </span>
                  <Badge variant={STATUS_BADGE[order.status]}>
                    <span className="capitalize">{order.status}</span>
                  </Badge>
                </div>
                <span className="text-xs text-[#807f78]">
                  Placed {formatDate(order.createdAt)}
                </span>
              </div>

              <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <div className="flex -space-x-2">
                    {order.items.slice(0, 3).map((item) => (
                      <img
                        key={item.sku}
                        src={item.image}
                        alt={item.name}
                        className="h-12 w-12 rounded-xl border-2 border-white bg-[#17171b] object-cover"
                      />
                    ))}
                  </div>
                  <div className="text-xs text-[#b5b2a8]">
                    <p className="font-medium text-[#f3f1ea]">
                      {order.items[0]?.name}
                      {order.items.length > 1 &&
                        ` + ${order.items.length - 1} more`}
                    </p>
                    <p>{order.shippingMethod.name}</p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 sm:justify-end">
                  <span className="font-mono text-base font-semibold text-[#f3f1ea] tabular-nums">
                    {formatCurrency(order.total)}
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[#f3f1ea]">
                    <span>Details</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
