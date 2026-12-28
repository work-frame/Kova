/** Per-store quotas (seller portal 6.7), kept in one settings file. Steps 3 and 6 enforce them under lock (6.7a). */
export const STORE_QUOTAS = {
  /** Products in any status except ARCHIVED */
  products: 1_000,
  variantsPerProduct: 100,
  coloursPerProduct: 20,
  sizesPerProduct: 30,
  /** D4 (owner decision Q1): 8, not the 12 first written in 6.7 */
  imagesPerProduct: 8,
  /** Members plus usable invitations (open and not expired), combined */
  membersAndInvitations: 10,
  stockPerVariant: 100_000,
} as const;
