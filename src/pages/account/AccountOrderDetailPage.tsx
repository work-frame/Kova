import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Circle, Truck } from 'lucide-react';
import { Order } from '@/types';
import { accountService } from '@/services/accountService';
import { useAuth } from '@/context/AuthContext';
import { Badge, ErrorState, Skeleton } from '@/components/ui';
import { formatCurrency, formatDate } from '@/utils/format';

export function AccountOrderDetailPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const { user, recentOrders } = useAuth();

  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!orderId || !user) return;
    const localMatch = recentOrders.find(
      (o) => o.id === orderId || o.orderNumber === orderId
    );
    if (localMatch) {
      setOrder(localMatch);
      setLoading(false);
      return;
    }

    setLoading(true);
    accountService
      .getOrderById(orderId, user.id)
      .then((res) => setOrder(res.data))
      .catch((err) =>
        setError(err instanceof Error ? err.message : 'Order not found.')
      )
      .finally(() => setLoading(false));
  }, [orderId, recentOrders, user]);

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }

  if (error || !order) {
    return <ErrorState title="Order not found" message={error ?? undefined} />;
  }

  return (
    <div className="space-y-6">
      <Link
        to="/account/orders"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b5b2a8] hover:text-[#f3f1ea]"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>Back to Orders</span>
      </Link>

      <div className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[rgba(243,241,234,0.1)] pb-5">
          <div>
            <div className="flex items-center gap-3">
              <h2 className="font-mono text-lg font-semibold text-[#f3f1ea]">
                {order.orderNumber}
              </h2>
              <Badge variant="dark">
                <span className="capitalize">{order.status}</span>
              </Badge>
            </div>
            <p className="mt-1 text-xs text-[#807f78]">
              Placed on {formatDate(order.createdAt)}
            </p>
          </div>
          {order.shippingMethod.trackingNumber && (
            <div className="rounded-xl border border-[rgba(243,241,234,0.1)] bg-[#17171b] px-3.5 py-2 text-xs">
              <span className="text-[#807f78]">Tracking: </span>
              <span className="font-mono font-medium text-[#f3f1ea]">
                {order.shippingMethod.trackingNumber}
              </span>
            </div>
          )}
        </div>

        {/* Timeline */}
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#807f78] mb-4">
            Fulfillment Timeline
          </h3>
          <ol className="space-y-4">
            {order.timeline.map((step, idx) => (
              <li key={idx} className="flex items-start gap-3">
                {step.completed ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#6fcf97]" />
                ) : (
                  <Circle className="mt-0.5 h-4 w-4 shrink-0 text-[#807f78]" />
                )}
                <div className="flex-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                  <div>
                    <p className="text-sm font-medium text-[#f3f1ea]">
                      {step.status}
                    </p>
                    <p className="text-xs text-[#b5b2a8]">{step.description}</p>
                  </div>
                  <span className="font-mono text-[11px] text-[#807f78]">
                    {step.timestamp}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        </div>

        {/* Shipping & Payment */}
        <div className="grid grid-cols-1 gap-6 border-t border-[rgba(243,241,234,0.1)] pt-6 sm:grid-cols-2">
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#807f78]">
              Shipping Address
            </h3>
            <address className="mt-2 not-italic text-sm text-[#f3f1ea] leading-relaxed">
              {order.shippingAddress.firstName} {order.shippingAddress.lastName}
              <br />
              {order.shippingAddress.addressLine1}
              <br />
              {order.shippingAddress.city}, {order.shippingAddress.state}{' '}
              {order.shippingAddress.postalCode}
              <br />
              {order.shippingAddress.country}
            </address>
          </div>

          <div className="space-y-3">
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#807f78]">
                Courier
              </h3>
              <p className="mt-1 flex items-center gap-1.5 text-sm text-[#f3f1ea]">
                <Truck className="h-4 w-4 text-[#b5b2a8]" />
                <span>
                  {order.shippingMethod.name} (Est.{' '}
                  {order.shippingMethod.estimatedDelivery})
                </span>
              </p>
            </div>
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#807f78]">
                Payment
              </h3>
              <p className="mt-1 text-sm text-[#f3f1ea]">
                {order.paymentSummary.methodLabel}
              </p>
            </div>
          </div>
        </div>

        {/* Items */}
        <div className="border-t border-[rgba(243,241,234,0.1)] pt-6">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#807f78] mb-3">
            Items
          </h3>
          <ul className="divide-y divide-[rgba(243,241,234,0.1)]">
            {order.items.map((item) => (
              <li
                key={item.sku}
                className="flex items-center justify-between gap-4 py-3.5"
              >
                <Link
                  to={`/product/${item.slug}`}
                  className="flex items-center gap-3.5 min-w-0 group"
                >
                  <img
                    src={item.image}
                    alt={item.name}
                    className="h-14 w-12 rounded-xl border border-[rgba(243,241,234,0.1)] bg-[#17171b] object-cover shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-sans font-semibold tracking-[-0.01em] text-sm text-[#f3f1ea] group-hover:underline">
                      {item.name}
                    </p>
                    <p className="text-xs text-[#b5b2a8]">
                      {item.colorName} · {item.sizeLabel} · Qty {item.quantity}
                    </p>
                  </div>
                </Link>
                <span className="font-mono text-sm font-medium text-[#f3f1ea] tabular-nums">
                  {formatCurrency(item.totalPrice)}
                </span>
              </li>
            ))}
          </ul>

          <dl className="mt-4 space-y-2 border-t border-[rgba(243,241,234,0.1)] pt-4 text-sm">
            <div className="flex justify-between text-[#b5b2a8]">
              <dt>Subtotal</dt>
              <dd className="font-mono tabular-nums">
                {formatCurrency(order.subtotal)}
              </dd>
            </div>
            {order.discountAmount > 0 && (
              <div className="flex justify-between text-[#6fcf97]">
                <dt>Discount</dt>
                <dd className="font-mono tabular-nums">
                  -{formatCurrency(order.discountAmount)}
                </dd>
              </div>
            )}
            <div className="flex justify-between text-[#b5b2a8]">
              <dt>Shipping</dt>
              <dd className="font-mono tabular-nums">
                {order.shippingCost === 0
                  ? 'Complimentary'
                  : formatCurrency(order.shippingCost)}
              </dd>
            </div>
            <div className="flex justify-between text-[#b5b2a8]">
              <dt>Tax</dt>
              <dd className="font-mono tabular-nums">
                {formatCurrency(order.taxAmount)}
              </dd>
            </div>
            <div className="flex justify-between border-t border-[rgba(243,241,234,0.1)] pt-3 text-base font-semibold text-[#f3f1ea]">
              <dt>Total</dt>
              <dd className="font-mono tabular-nums">
                {formatCurrency(order.total)}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  );
}
