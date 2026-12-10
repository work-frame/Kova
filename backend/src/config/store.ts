/**
 * Marketplace rules. Mirrors frontend/src/config/store.ts; the API is the source of truth.
 */
export const STORE = {
  country: 'Nigeria',
  currency: 'NGN',
  /** Nigeria Tax Act 2025 (in force 1 Jan 2026): VAT 7.5%. Exports are zero-rated. */
  vatRateBps: 750,
  /** Unpaid orders hold stock for this long */
  reservationMinutes: 30,
} as const;
