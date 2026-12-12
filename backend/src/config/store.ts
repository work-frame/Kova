import { env } from './env.js';

/**
 * Marketplace rules. Mirrors frontend/src/config/store.ts; the API is the source of truth.
 * Delivery prices and free-delivery amounts are in the shipping_rates table, not here.
 */
export const STORE = {
  country: 'Nigeria',
  currency: 'NGN',
  /** VAT_RATE_BPS (default 750 = 7.5%). Exports are zero-rated. Provisional until tax review. */
  vatRateBps: env.VAT_RATE_BPS,
  /** VAT_ON_DELIVERY (default false). Provisional until tax review. */
  vatOnDelivery: env.VAT_ON_DELIVERY === 'true',
  /** Unpaid orders hold stock for this long */
  reservationMinutes: 30,
  /** Bag limits. Units per line also never exceed available stock. The database check (cart_items_qty_max) must match. */
  maxQtyPerLine: 10,
  maxBagLines: 50,
} as const;
