/**
 * Store-wide market settings. KOVA sells in Nigeria, priced in naira.
 * Backend must mirror these values; never trust totals sent from the browser.
 */
export const STORE = {
  country: 'Nigeria',
  currency: 'NGN',
  locale: 'en-NG',
  /** Nigeria Tax Act 2025 (in force 1 Jan 2026) keeps VAT at 7.5% */
  vatRate: 0.075,
  vatLabel: 'VAT (7.5%)',
  freeShippingThreshold: 350000,
} as const;

/** 36 states + the Federal Capital Territory */
export const NIGERIAN_STATES = [
  'Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno',
  'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT (Abuja)', 'Gombe',
  'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos',
  'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto',
  'Taraba', 'Yobe', 'Zamfara',
] as const;
