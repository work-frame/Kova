/** Kobo <-> naira. The database stores kobo; the API speaks naira (matches the frontend types). */
export const toNaira = (kobo: number): number => kobo / 100;
export const toKobo = (naira: number): number => Math.round(naira * 100);

/** Basis-point percentage of an amount in kobo, rounded to the nearest kobo. */
export const bpsOf = (kobo: number, bps: number): number => Math.round((kobo * bps) / 10_000);
