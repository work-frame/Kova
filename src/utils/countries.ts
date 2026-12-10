import { STORE } from '@/config/store';

/** ISO 3166-1 alpha-2 codes for countries KOVA can ship to (sanctioned regions excluded). */
const CODES =
  'AE AG AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BJ BN BO BR BS BT BW BZ CA CD CG CH CI CL CM CN CO CR CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FR GA GB GD GE GH GM GN GQ GR GT GW GY HK HN HR HU ID IE IL IN IS IT JM JO JP KE KG KH KM KN KR KW KZ LA LB LC LK LR LS LT LU LV MA MD ME MG MK ML MN MO MR MT MU MV MW MX MY MZ NA NE NL NO NP NZ OM PA PE PG PH PK PL PT PY QA RO RS RW SA SB SC SE SG SI SK SL SN SR ST SV SZ TD TG TH TJ TL TN TO TR TT TW TZ UA UG US UY UZ VC VN VU WS ZA ZM ZW'.split(' ');

function buildCountryNames(): string[] {
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    return CODES.map((c) => names.of(c) ?? c).sort((a, b) => a.localeCompare(b));
  } catch {
    return ['Ghana', 'Kenya', 'South Africa', 'United Kingdom', 'United States'];
  }
}

/** Nigeria first, then the rest of the world A-Z */
export const COUNTRY_OPTIONS = [
  { value: STORE.country, label: STORE.country },
  ...buildCountryNames()
    .filter((n) => n !== STORE.country)
    .map((n) => ({ value: n, label: n })),
];
