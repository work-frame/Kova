/** Kobo <-> naira. The database stores kobo; the API speaks naira (matches the frontend types). */
export const toNaira = (kobo: number): number => kobo / 100;
export const toKobo = (naira: number): number => Math.round(naira * 100);

/** Basis-point percentage of an amount in kobo, rounded to the nearest kobo. */
export const bpsOf = (kobo: number, bps: number): number => Math.round((kobo * bps) / 10_000);

/**
 * Money is stored as BIGINT kobo. JavaScript numbers are exact only up to 2^53 - 1
 * (9,007,199,254,740,991 kobo, about ₦90 trillion). Every BIGINT read from Postgres goes through this guard
 * (registered as the int8 parser in db/client.ts), so a value JavaScript can't hold exactly is refused
 * instead of being silently rounded. See docs/checkout-and-orders.md section 12.
 */
export function koboFromDb(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value)
    : typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(n) || (typeof value === 'string' && BigInt(value) !== BigInt(n))) {
    throw new RangeError(`Database integer is not a safe JavaScript integer: ${String(value)}`);
  }
  return n;
}
