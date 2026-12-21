/**
 * Store names, slugs, SKU prefixes and CAC numbers (seller portal 3.3, 7.4, 11). Pure functions, no database.
 */

/** Reserved store names and slugs, compared after removing spaces, hyphens and other punctuation (section 11) */
const RESERVED_NAMES = new Set(['kova', 'kovastudio', 'admin', 'official', 'support', 'seller', 'store']);
/** Reserved SKU prefixes (7.4). Anything shorter than 2 characters is refused by the format rule. */
export const RESERVED_SKU_PREFIXES = new Set(['KV', 'KOVA', 'ADMIN', 'ADM', 'TEST', 'SYS']);

const squash = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

export function isReservedStoreName(nameOrSlug: string): boolean {
  return RESERVED_NAMES.has(squash(nameOrSlug));
}

/** `Lagos Leather Co.` -> `lagos-leather-co`. Empty when the name has no letters or digits. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

export const SKU_PREFIX_FORMAT = /^[A-Z0-9]{2,6}$/;

export function isUsableSkuPrefix(prefix: string): boolean {
  return SKU_PREFIX_FORMAT.test(prefix) && !RESERVED_SKU_PREFIXES.has(prefix);
}

/**
 * Generated prefixes in order of preference (7.4): the slug's letters and digits, upper case, first 4; then the first 3
 * plus a digit 2 to 9. Reserved and malformed candidates are left out.
 */
export function generatedSkuPrefixes(slug: string): string[] {
  const chars = slug.replace(/[^a-z0-9]/g, '').toUpperCase();
  const out: string[] = [];
  const first = chars.slice(0, 4);
  if (isUsableSkuPrefix(first)) out.push(first);
  const base = chars.slice(0, 3);
  for (let d = 2; d <= 9; d++) {
    const c = `${base}${d}`;
    if (isUsableSkuPrefix(c) && !out.includes(c)) out.push(c);
  }
  return out;
}

/**
 * CAC registration number (3.3 item 2): RC, BN or IT, then 1 to 8 digits, any letter case, optional space.
 * Returns the stored form (upper case, no space), or null if the value does not have that form.
 */
export function normalizeCacNumber(raw: string): string | null {
  const m = raw.trim().match(/^(rc|bn|it) ?(\d{1,8})$/i);
  return m ? `${m[1].toUpperCase()}${m[2]}` : null;
}
