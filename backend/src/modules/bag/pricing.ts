import { STORE } from '../../config/store.js';
import { bpsOf } from '../../shared/money.js';

/**
 * Pure bag maths in integer kobo. No I/O, so every rule is unit-testable.
 * See docs/bag-and-wishlist.md for the written rules.
 */

export type GroupInput = { key: string; subtotalKobo: number };
export type Rate = { priceKobo: number; freeOverKobo: number | null };

export const isDomestic = (country: string) => country.trim().toLowerCase() === STORE.country.toLowerCase();

/** Discount for the whole bag's merchandise subtotal. */
export function couponDiscount(type: 'PERCENT' | 'FIXED', value: number, subtotalKobo: number) {
  if (subtotalKobo <= 0) return 0;
  const raw = type === 'PERCENT' ? Math.round((subtotalKobo * value) / 100) : value;
  return Math.max(0, Math.min(raw, subtotalKobo));
}

/**
 * Split an amount across groups in proportion to their subtotals.
 * Largest-remainder method: shares are whole kobo and always add up to exactly `amount`.
 */
export function allocate(amount: number, groups: GroupInput[]): Map<string, number> {
  const out = new Map<string, number>(groups.map((g) => [g.key, 0]));
  const total = groups.reduce((s, g) => s + g.subtotalKobo, 0);
  if (amount <= 0 || total <= 0) return out;
  const parts = groups.map((g) => {
    const exact = (amount * g.subtotalKobo) / total;
    return { key: g.key, floor: Math.floor(exact), rem: exact - Math.floor(exact), sub: g.subtotalKobo };
  });
  let left = amount - parts.reduce((s, p) => s + p.floor, 0);
  // ties: bigger group first, then key for a stable result
  const order = [...parts].sort((a, b) => b.rem - a.rem || b.sub - a.sub || a.key.localeCompare(b.key));
  for (const p of order) {
    out.set(p.key, p.floor + (left > 0 ? 1 : 0));
    if (left > 0) left--;
  }
  return out;
}

/** Delivery for one store's parcel. */
export function deliveryFor(rate: Rate, groupSubtotalKobo: number) {
  if (groupSubtotalKobo <= 0) return 0;
  if (rate.freeOverKobo !== null && groupSubtotalKobo >= rate.freeOverKobo) return 0;
  return rate.priceKobo;
}

/**
 * VAT for one store group: goods after discount, plus delivery only if VAT_ON_DELIVERY is on.
 * Exports are zero-rated. Rate and base are provisional settings until the pre-launch tax review.
 */
export function vatFor(country: string, goodsAfterDiscountKobo: number, deliveryKobo: number, vatOnDelivery = STORE.vatOnDelivery) {
  if (!isDomestic(country)) return 0;
  const base = Math.max(0, goodsAfterDiscountKobo) + (vatOnDelivery ? deliveryKobo : 0);
  return bpsOf(base, STORE.vatRateBps);
}

export function vatLabel(country: string) {
  return isDomestic(country) ? `VAT (${STORE.vatRateBps / 100}%)` : 'VAT (0%, export)';
}
