import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  CreditCard,
  Lock,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  Truck,
} from 'lucide-react';
import {
  Order,
  PaymentMethodType,
  ShippingAddress,
  ShippingMethodId,
} from '@/types';
import { checkoutService, SHIPPING_METHODS } from '@/services/checkoutService';
import { useCart } from '@/context/CartContext';
import { useAuth } from '@/context/AuthContext';
import {
  Accordion,
  Badge,
  Breadcrumbs,
  Button,
  EmptyState,
  Input,
  Select,
} from '@/components/ui';
import { formatCurrency } from '@/utils/format';
import { cn } from '@/utils/cn';

const COUNTRIES = [
  { value: 'United States', label: 'United States' },
  { value: 'Canada', label: 'Canada' },
  { value: 'United Kingdom', label: 'United Kingdom' },
  { value: 'Denmark', label: 'Denmark' },
  { value: 'Germany', label: 'Germany' },
  { value: 'Japan', label: 'Japan' },
];

export function CheckoutPage() {
  const navigate = useNavigate();
  const {
    items,
    promo,
    shippingMethodId,
    setShippingMethodId,
    summary,
    clearCart,
  } = useCart();
  const { user, recordOrder } = useAuth();

  const [confirmedOrder, setConfirmedOrder] = useState<Order | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [subscribeUpdates, setSubscribeUpdates] = useState(true);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodType>('card');
  const [billingSame, setBillingSame] = useState(true);

  const [address, setAddress] = useState<ShippingAddress>({
    firstName: user?.firstName ?? '',
    lastName: user?.lastName ?? '',
    email: user?.email ?? '',
    phone: user?.phone ?? '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    postalCode: '',
    country: 'United States',
  });

  // Payment UI fields (only for frontend layout/validation; never charged locally)
  const [cardHolder, setCardHolder] = useState('');
  const [cardNumberPreview, setCardNumberPreview] = useState('');
  const [cardExpiry, setCardExpiry] = useState('');
  const [cardCvc, setCardCvc] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const updateField = (field: keyof ShippingAddress, value: string) => {
    setAddress((prev) => ({ ...prev, [field]: value }));
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const validateForm = (): boolean => {
    const errors: Record<string, string> = {};
    if (!address.email.trim() || !address.email.includes('@')) {
      errors.email = 'Valid email address is required for order updates.';
    }
    if (!address.firstName.trim()) errors.firstName = 'First name is required.';
    if (!address.lastName.trim()) errors.lastName = 'Last name is required.';
    if (!address.phone.trim()) errors.phone = 'Phone number is required.';
    if (!address.addressLine1.trim()) {
      errors.addressLine1 = 'Street address is required.';
    }
    if (!address.city.trim()) errors.city = 'City is required.';
    if (!address.state.trim()) errors.state = 'State / Region is required.';
    if (!address.postalCode.trim()) {
      errors.postalCode = 'Postal code is required.';
    }

    if (paymentMethod === 'card') {
      if (!cardHolder.trim()) errors.cardHolder = 'Name on card is required.';
      if (cardNumberPreview.replace(/\s+/g, '').length < 12) {
        errors.cardNumber = 'Enter card number digits for gateway handoff.';
      }
      if (!/^\d{2}\/\d{2}$/.test(cardExpiry.trim())) {
        errors.cardExpiry = 'Use MM/YY format.';
      }
      if (cardCvc.trim().length < 3) {
        errors.cardCvc = 'Enter 3–4 digit security code.';
      }
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!validateForm()) return;

    setSubmitting(true);
    try {
      const res = await checkoutService.submitOrder({
        customer: {
          email: address.email,
          subscribeToUpdates: subscribeUpdates,
        },
        shippingAddress: address,
        shippingMethodId,
        paymentIntent: {
          method: paymentMethod,
          paymentTokenPlaceholder: 'pending_backend_gateway_token',
          billingSameAsShipping: billingSame,
        },
        promoCode: promo?.code,
        items: items.map((i) => ({
          productId: i.productId,
          variantId: i.variantId,
          quantity: i.quantity,
        })),
      });

      recordOrder(res.data);
      clearCart();
      setConfirmedOrder(res.data);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Unable to submit order request. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  // SUCCESS / ORDER CONFIRMATION SCREEN
  if (confirmedOrder) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 lg:py-16 animate-kova-in">
        <div className="rounded-3xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 sm:p-10 space-y-8">
          <div className="flex flex-col items-start gap-4 border-b border-[rgba(243,241,234,0.1)] pb-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-[#6fcf97]">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-wider text-[#807f78]">
                  Order Reference · {confirmedOrder.orderNumber}
                </p>
                <h1 className="mt-1 font-display uppercase tracking-[-0.01em] leading-[0.95] text-4xl sm:text-5xl text-[#f3f1ea]">
                  Thank you, {confirmedOrder.shippingAddress.firstName}.
                </h1>
                <p className="mt-1 text-sm text-[#b5b2a8]">
                  Confirmation details prepared for{' '}
                  <span className="font-medium text-[#f3f1ea]">
                    {confirmedOrder.shippingAddress.email}
                  </span>
                  .
                </p>
              </div>
            </div>
            <Badge variant="success" size="md">
              Request Recorded
            </Badge>
          </div>

          <div className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#17171b] p-4 text-xs text-[#b5b2a8]">
            <strong className="text-[#f3f1ea]">Backend Integration Ready:</strong>{' '}
            This confirmation view reflects the validated frontend payload from{' '}
            <code className="font-mono">checkoutService.submitOrder()</code>.
            Real payment capture and fulfillment webhooks connect here.
          </div>

          {/* Details grid */}
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#807f78]">
                Shipping Destination
              </p>
              <address className="mt-2 not-italic text-sm text-[#f3f1ea] leading-relaxed">
                {confirmedOrder.shippingAddress.firstName}{' '}
                {confirmedOrder.shippingAddress.lastName}
                <br />
                {confirmedOrder.shippingAddress.addressLine1}
                {confirmedOrder.shippingAddress.addressLine2 && (
                  <>
                    <br />
                    {confirmedOrder.shippingAddress.addressLine2}
                  </>
                )}
                <br />
                {confirmedOrder.shippingAddress.city},{' '}
                {confirmedOrder.shippingAddress.state}{' '}
                {confirmedOrder.shippingAddress.postalCode}
                <br />
                {confirmedOrder.shippingAddress.country}
              </address>
            </div>
            <div className="space-y-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#807f78]">
                  Courier & Estimate
                </p>
                <p className="mt-1.5 text-sm font-medium text-[#f3f1ea]">
                  {confirmedOrder.shippingMethod.name}
                </p>
                <p className="text-xs text-[#b5b2a8]">
                  Estimated window: {confirmedOrder.shippingMethod.estimatedDelivery}
                </p>
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#807f78]">
                  Payment Method
                </p>
                <p className="mt-1.5 text-sm text-[#f3f1ea]">
                  {confirmedOrder.paymentSummary.methodLabel}
                </p>
              </div>
            </div>
          </div>

          {/* Itemized Receipt */}
          <div className="border-t border-[rgba(243,241,234,0.1)] pt-6">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#807f78] mb-4">
              Objects Reserved
            </p>
            <ul className="divide-y divide-[rgba(243,241,234,0.1)]">
              {confirmedOrder.items.map((item) => (
                <li key={item.sku} className="flex items-center justify-between gap-4 py-3">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <img
                      src={item.image}
                      alt={item.name}
                      className="h-14 w-12 rounded-lg border border-[rgba(243,241,234,0.1)] bg-[#17171b] object-cover shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#f3f1ea]">
                        {item.name}
                      </p>
                      <p className="text-xs text-[#b5b2a8]">
                        {item.colorName} · {item.sizeLabel} · Qty {item.quantity}
                      </p>
                    </div>
                  </div>
                  <span className="font-mono text-sm text-[#f3f1ea] tabular-nums">
                    {formatCurrency(item.totalPrice)}
                  </span>
                </li>
              ))}
            </ul>

            <dl className="mt-4 space-y-2 border-t border-[rgba(243,241,234,0.1)] pt-4 text-sm">
              <div className="flex justify-between text-[#b5b2a8]">
                <dt>Subtotal</dt>
                <dd className="font-mono tabular-nums">
                  {formatCurrency(confirmedOrder.subtotal)}
                </dd>
              </div>
              {confirmedOrder.discountAmount > 0 && (
                <div className="flex justify-between text-[#6fcf97]">
                  <dt>Discount</dt>
                  <dd className="font-mono tabular-nums">
                    -{formatCurrency(confirmedOrder.discountAmount)}
                  </dd>
                </div>
              )}
              <div className="flex justify-between text-[#b5b2a8]">
                <dt>Shipping</dt>
                <dd className="font-mono tabular-nums">
                  {confirmedOrder.shippingCost === 0
                    ? 'Complimentary'
                    : formatCurrency(confirmedOrder.shippingCost)}
                </dd>
              </div>
              <div className="flex justify-between text-[#b5b2a8]">
                <dt>Tax</dt>
                <dd className="font-mono tabular-nums">
                  {formatCurrency(confirmedOrder.taxAmount)}
                </dd>
              </div>
              <div className="flex justify-between border-t border-[rgba(243,241,234,0.1)] pt-3 text-base font-semibold text-[#f3f1ea]">
                <dt>Total</dt>
                <dd className="font-mono tabular-nums">
                  {formatCurrency(confirmedOrder.total)}
                </dd>
              </div>
            </dl>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <Link to="/account/orders">
              <Button variant="outline">View in Order History</Button>
            </Link>
            <Link to="/shop">
              <Button>Continue Exploring</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // EMPTY CART GUARD
  if (items.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
        <EmptyState
          icon={<ShoppingBag className="h-6 w-6" />}
          title="No objects in your bag to check out"
          description="Add items from the KOVA collection before proceeding to checkout."
          actionLabel="Browse Collection"
          onAction={() => navigate('/shop')}
        />
      </div>
    );
  }

  const orderSummaryContent = (
    <div className="space-y-5">
      <ul className="divide-y divide-[rgba(243,241,234,0.1)] max-h-80 overflow-y-auto pr-1">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-3.5 py-3">
            <div className="relative h-16 w-14 shrink-0 overflow-hidden rounded-xl border border-[rgba(243,241,234,0.1)] bg-[#17171b]">
              <img
                src={item.image}
                alt={item.name}
                className="h-full w-full object-cover"
              />
              <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#f3f1ea] px-1 font-mono text-[10px] font-medium text-[#08080a]">
                {item.quantity}
              </span>
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate font-sans font-semibold tracking-[-0.01em] text-sm text-[#f3f1ea]">
                {item.name}
              </p>
              <p className="text-xs text-[#b5b2a8]">
                {item.colorName} · {item.sizeLabel}
              </p>
            </div>
            <span className="font-mono text-sm font-medium text-[#f3f1ea] tabular-nums">
              {formatCurrency(item.unitPrice * item.quantity)}
            </span>
          </li>
        ))}
      </ul>

      <dl className="space-y-2.5 border-t border-[rgba(243,241,234,0.1)] pt-4 text-sm">
        <div className="flex justify-between text-[#b5b2a8]">
          <dt>Subtotal</dt>
          <dd className="font-mono tabular-nums">
            {formatCurrency(summary.subtotal)}
          </dd>
        </div>
        {summary.discountAmount > 0 && (
          <div className="flex justify-between text-[#6fcf97]">
            <dt>Promo ({promo?.code})</dt>
            <dd className="font-mono tabular-nums">
              -{formatCurrency(summary.discountAmount)}
            </dd>
          </div>
        )}
        <div className="flex justify-between text-[#b5b2a8]">
          <dt>Shipping</dt>
          <dd className="font-mono tabular-nums">
            {summary.shippingCost === 0
              ? 'Complimentary'
              : formatCurrency(summary.shippingCost)}
          </dd>
        </div>
        <div className="flex justify-between text-[#b5b2a8]">
          <dt>Estimated Tax (8.5%)</dt>
          <dd className="font-mono tabular-nums">
            {formatCurrency(summary.taxAmount)}
          </dd>
        </div>
        <div className="flex justify-between border-t border-[rgba(243,241,234,0.1)] pt-3 text-base font-semibold text-[#f3f1ea]">
          <dt>Total</dt>
          <dd className="font-mono tabular-nums">
            {formatCurrency(summary.total)}
          </dd>
        </div>
      </dl>
    </div>
  );

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 sm:py-12 lg:px-10">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[rgba(243,241,234,0.1)] pb-6">
        <div>
          <Breadcrumbs
            items={[
              { label: 'Bag', to: '/cart' },
              { label: 'Checkout' },
            ]}
          />
          <h1 className="mt-2 font-display uppercase leading-[0.95] text-4xl sm:text-5xl tracking-[-0.01em] text-[#f3f1ea]">
            Checkout
          </h1>
        </div>
        <Link
          to="/cart"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b5b2a8] hover:text-[#f3f1ea]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Return to Bag</span>
        </Link>
      </div>

      {/* Mobile Collapsible Summary */}
      <div className="mt-6 lg:hidden rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] px-5">
        <Accordion
          className="border-y-0"
          items={[
            {
              id: 'mobile-summary',
              title: `Order Summary · ${formatCurrency(summary.total)}`,
              content: orderSummaryContent,
            },
          ]}
        />
      </div>

      <form
        onSubmit={handleSubmit}
        noValidate
        className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12"
      >
        {/* Left: Form Sections */}
        <div className="lg:col-span-7 space-y-8">
          {submitError && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-[#ff6b5b]"
            >
              <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Checkout Submission Error</p>
                <p className="mt-0.5 text-xs">{submitError}</p>
              </div>
            </div>
          )}

          {/* 1. Customer Information */}
          <section className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
                1. Customer Information
              </h2>
              {!user && (
                <Link
                  to="/login"
                  className="text-xs font-medium text-[#ff3b1d] hover:underline"
                >
                  Have an account? Sign in
                </Link>
              )}
            </div>

            <Input
              label="Email Address"
              type="email"
              required
              placeholder="name@studio.com"
              value={address.email}
              onChange={(e) => updateField('email', e.target.value)}
              error={fieldErrors.email}
            />

            <label className="flex items-center gap-2.5 text-xs text-[#b5b2a8] cursor-pointer">
              <input
                type="checkbox"
                checked={subscribeUpdates}
                onChange={(e) => setSubscribeUpdates(e.target.checked)}
                className="h-4 w-4 rounded border-[rgba(243,241,234,0.22)] accent-[#ff3b1d]"
              />
              <span>Email me dispatch updates and numbered release notes</span>
            </label>
          </section>

          {/* 2. Shipping Address */}
          <section className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 space-y-5">
            <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
              2. Shipping Destination
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input
                label="First Name"
                required
                value={address.firstName}
                onChange={(e) => updateField('firstName', e.target.value)}
                error={fieldErrors.firstName}
              />
              <Input
                label="Last Name"
                required
                value={address.lastName}
                onChange={(e) => updateField('lastName', e.target.value)}
                error={fieldErrors.lastName}
              />
            </div>

            <Input
              label="Street Address"
              required
              placeholder="548 Market Street"
              value={address.addressLine1}
              onChange={(e) => updateField('addressLine1', e.target.value)}
              error={fieldErrors.addressLine1}
            />

            <Input
              label="Apartment, Suite, Studio (Optional)"
              placeholder="Suite 410"
              value={address.addressLine2 ?? ''}
              onChange={(e) => updateField('addressLine2', e.target.value)}
            />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Input
                label="City"
                required
                value={address.city}
                onChange={(e) => updateField('city', e.target.value)}
                error={fieldErrors.city}
              />
              <Input
                label="State / Province"
                required
                value={address.state}
                onChange={(e) => updateField('state', e.target.value)}
                error={fieldErrors.state}
              />
              <Input
                label="Postal Code"
                required
                value={address.postalCode}
                onChange={(e) => updateField('postalCode', e.target.value)}
                error={fieldErrors.postalCode}
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Select
                label="Country / Region"
                required
                options={COUNTRIES}
                value={address.country}
                onChange={(e) => updateField('country', e.target.value)}
              />
              <Input
                label="Phone for Courier"
                type="tel"
                required
                placeholder="+1 (415) 555-0192"
                value={address.phone}
                onChange={(e) => updateField('phone', e.target.value)}
                error={fieldErrors.phone}
              />
            </div>
          </section>

          {/* 3. Shipping Method */}
          <section className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 space-y-4">
            <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
              3. Delivery Method
            </h2>

            <div className="space-y-2.5">
              {SHIPPING_METHODS.map((method) => {
                const selected = shippingMethodId === method.id;
                const isFree =
                  method.freeOverAmount &&
                  summary.subtotal >= method.freeOverAmount;

                return (
                  <label
                    key={method.id}
                    className={cn(
                      'flex items-center justify-between gap-4 rounded-xl border p-4 cursor-pointer transition-all',
                      selected
                        ? 'border-[#f3f1ea] bg-[#17171b] ring-1 ring-[#f3f1ea]'
                        : 'border-[rgba(243,241,234,0.1)] hover:border-[rgba(243,241,234,0.22)]'
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="radio"
                        name="shippingMethod"
                        checked={selected}
                        onChange={() =>
                          setShippingMethodId(method.id as ShippingMethodId)
                        }
                        className="mt-1 h-4 w-4 accent-[#ff3b1d]"
                      />
                      <div>
                        <p className="text-sm font-medium text-[#f3f1ea]">
                          {method.name}
                        </p>
                        <p className="text-xs text-[#b5b2a8]">
                          {method.carrier} · {method.estimatedDays}
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-sm font-medium text-[#f3f1ea]">
                      {isFree ? 'Free' : formatCurrency(method.price)}
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          {/* 4. Payment UI (Backend Gateway Boundary) */}
          <section className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
                4. Payment Details
              </h2>
              <span className="inline-flex items-center gap-1.5 text-xs text-[#b5b2a8]">
                <Lock className="h-3.5 w-3.5 text-[#6fcf97]" />
                <span>Encrypted Gateway Ready</span>
              </span>
            </div>

            <div className="rounded-xl border border-[rgba(243,241,234,0.1)] bg-[#17171b] px-4 py-3 text-xs text-[#b5b2a8]">
              Payment fields are prepared for backend Stripe / Adyen Elements
              tokenization. No card charges occur in this frontend preview.
            </div>

            {/* Method Tabs */}
            <div className="grid grid-cols-3 gap-2.5">
              {[
                { id: 'card', label: 'Card', icon: CreditCard },
                { id: 'apple_pay', label: 'Apple Pay', icon: Smartphone },
                { id: 'klarna', label: 'Klarna', icon: Truck },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = paymentMethod === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() =>
                      setPaymentMethod(tab.id as PaymentMethodType)
                    }
                    className={cn(
                      'flex h-12 items-center justify-center gap-2 rounded-xl border text-xs font-medium transition-all cursor-pointer',
                      active
                        ? 'border-[#f3f1ea] bg-[#f3f1ea] text-[#08080a]'
                        : 'border-[rgba(243,241,234,0.1)] bg-[#111114] text-[#f3f1ea] hover:border-[#f3f1ea]'
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {paymentMethod === 'card' ? (
              <div className="space-y-4 pt-1">
                <Input
                  label="Cardholder Name"
                  placeholder="Clara Vance"
                  value={cardHolder}
                  onChange={(e) => setCardHolder(e.target.value)}
                  error={fieldErrors.cardHolder}
                />
                <Input
                  label="Card Number"
                  placeholder="4242 •••• •••• 4242"
                  inputMode="numeric"
                  maxLength={19}
                  value={cardNumberPreview}
                  onChange={(e) => setCardNumberPreview(e.target.value)}
                  error={fieldErrors.cardNumber}
                />
                <div className="grid grid-cols-2 gap-4">
                  <Input
                    label="Expiration"
                    placeholder="MM/YY"
                    maxLength={5}
                    value={cardExpiry}
                    onChange={(e) => setCardExpiry(e.target.value)}
                    error={fieldErrors.cardExpiry}
                  />
                  <Input
                    label="Security Code"
                    placeholder="CVC"
                    inputMode="numeric"
                    maxLength={4}
                    value={cardCvc}
                    onChange={(e) => setCardCvc(e.target.value)}
                    error={fieldErrors.cardCvc}
                  />
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[rgba(243,241,234,0.22)] bg-[#17171b] p-5 text-center text-xs text-[#b5b2a8]">
                Upon submission, the backend will initialize a{' '}
                <strong className="text-[#f3f1ea]">
                  {paymentMethod === 'apple_pay' ? 'Apple Pay' : 'Klarna'}
                </strong>{' '}
                authorization session.
              </div>
            )}

            <label className="flex items-center gap-2.5 text-xs text-[#b5b2a8] cursor-pointer">
              <input
                type="checkbox"
                checked={billingSame}
                onChange={(e) => setBillingSame(e.target.checked)}
                className="h-4 w-4 rounded border-[rgba(243,241,234,0.22)] accent-[#ff3b1d]"
              />
              <span>Billing address matches shipping destination</span>
            </label>
          </section>

          <Button
            type="submit"
            size="lg"
            fullWidth
            isLoading={submitting}
            leftIcon={<ShieldCheck className="h-4 w-4" />}
          >
            Complete Order Request · {formatCurrency(summary.total)}
          </Button>
        </div>

        {/* Right: Sticky Desktop Summary */}
        <aside className="hidden lg:block lg:col-span-5">
          <div className="sticky top-24 rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6">
            <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea] mb-4">
              Order Summary
            </h2>
            {orderSummaryContent}
          </div>
        </aside>
      </form>
    </div>
  );
}
