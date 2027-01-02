import { ADDRESS_COUNTRIES, donorRegionCode, regionsForCountry } from '@common';

/** Lower case, without accents: "Montréal" and "Montreal" are one spelling. */
function fold(text?: string | null): string {
  return (text ?? '')
    .toString()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/ß/g, 'ss');
}

/** Letters and digits of every alphabet, all other characters as spaces. */
function lettersAndDigits(text?: string | null): string {
  return fold(text)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

function expandAbbreviations(text: string): string {
  let t = text;
  // Expand common street abbreviations
  const reps: Array<[RegExp, string]> = [
    [/\bst\.?\b/g, 'street'],
    [/\brd\.?\b/g, 'road'],
    [/\bave\.?\b/g, 'avenue'],
    [/\bav\.?\b/g, 'avenue'],
    [/\bblvd\.?\b/g, 'boulevard'],
    [/\bdr\.?\b/g, 'drive'],
    [/\bhwy\.?\b/g, 'highway'],
    [/\bwy\.?\b/g, 'way'],
    [/\bln\.?\b/g, 'lane'],
    [/\bct\.?\b/g, 'court'],
    [/\bcir\.?\b/g, 'circle'],
    [/\bpl\.?\b/g, 'place'],
    [/\bter\.?\b/g, 'terrace'],
    [/\bpkwy\.?\b/g, 'parkway'],
    // Directions
    [/\bn\b/g, 'north'],
    [/\bs\b/g, 'south'],
    [/\be\b/g, 'east'],
    [/\bw\b/g, 'west'],
  ];
  for (const [re, to] of reps) t = t.replace(re, to);

  // Collapse whitespace
  t = t.replace(/\s{2,}/g, ' ').trim();
  return t;
}

function norm(text?: string | null): string {
  return expandAbbreviations(lettersAndDigits(text));
}

/** For codes that people write with and without spaces or points: "H2X 1Y4" and "H2X1Y4", "B.C." and "BC". */
function compact(text?: string | null): string {
  return lettersAndDigits(text).replace(/ /g, '');
}

/** Two-letter country codes by the spellings people use, both sides compacted. */
const COUNTRY_CODES = new Map<string, string>([
  ...ADDRESS_COUNTRIES.flatMap(({ code, name }): [string, string][] => [
    [compact(code), code],
    [compact(name), code],
  ]),
  ['can', 'CA'],
  ['usa', 'US'],
  ['unitedstatesofamerica', 'US'],
  ['uk', 'GB'],
]);

const CANADIAN_POSTAL_CODE = /^[a-z]\d[a-z]\d[a-z]\d$/;

/** Whether a province or state as people write it, such as "Ontario", "ON" or "O.N.", is one of `country`. */
function isRegionOf(country: string, written: string): boolean {
  const key = regionKey(country, written);
  return regionsForCountry(country).some((region) => compact(region.code) === key);
}

/**
 * The country of an address as a two-letter code. Files often have no country column, so without one a
 * Canadian postal code, a province or a state names the country. An unknown country stays as written.
 */
function countryKey(input: { state?: string | null; zip?: string | null; country?: string | null }): string {
  const written = compact(input.country);
  if (written) return COUNTRY_CODES.get(written) ?? written;
  if (CANADIAN_POSTAL_CODE.test(compact(input.zip))) return 'CA';
  const state = input.state ?? '';
  return ['CA', 'US'].find((country) => isRegionOf(country, state)) ?? '';
}

/** "Ontario" and "ON" are one province; the same for the regions of the address's country. */
function regionKey(country: string, state?: string | null): string {
  return compact(donorRegionCode(country, state ?? '').replace(/^[A-Z]{2}-/, ''));
}

export function fingerprintStreet(input: {
  street_num?: string | null;
  street1?: string | null;
  street2?: string | null;
}): string | null {
  const parts = [norm(input.street_num), norm(input.street1), norm(input.street2)].filter(Boolean);
  if (!parts.length) return null;
  return parts.join(' ');
}

/**
 * The text two households must share to be the same address, or null when the address has no street.
 * A town, a postal code or a unit number alone is the address of everyone there: matching on it put
 * strangers in one household. Without a fingerprint a household is never matched to another one.
 *
 * Every writer of `households.address_fp_full` calls this function, and the nightly
 * `recompute_address_fingerprints` job rewrites the stored values after a change made here.
 */
export function fingerprintFull(input: {
  apt?: string | null;
  street_num?: string | null;
  street1?: string | null;
  street2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
}): string | null {
  if (!norm(input.street1) && !norm(input.street2)) return null;
  const country = countryKey(input);
  const parts = [
    norm(input.apt),
    norm(input.street_num),
    norm(input.street1),
    norm(input.street2),
    norm(input.city),
    regionKey(country, input.state),
    compact(input.zip),
    country.toLowerCase(),
  ].filter(Boolean);
  if (!parts.length) return null;
  return parts.join(' ');
}

/**
 * The household address fields the geocoder sends to Google, in the order it sends them.
 *
 * `apt` is deliberately absent: Google places a building, not a unit, so every unit in one building
 * is the same request. The cache key below is built from this same list, so units that send Google
 * an identical string share one cache entry and one paid request. (`fingerprintFull` includes `apt`
 * on purpose — duplicate-household detection needs units kept apart — so it must not be the cache
 * key.) A unit written into `street2` is sent to Google and so stays part of the key.
 */
export const GEOCODE_REQUEST_FIELDS = ['street_num', 'street1', 'street2', 'city', 'state', 'zip', 'country'] as const;

type GeocodeRequestInput = Partial<Record<(typeof GEOCODE_REQUEST_FIELDS)[number], string | null>>;

/** The exact address string sent to Google for a household. */
export function geocodeRequestString(input: GeocodeRequestInput): string {
  return GEOCODE_REQUEST_FIELDS.map((field) => input[field])
    .filter(Boolean)
    .join(', ');
}

const OTHER_ALPHABET = /(?!\p{Script=Latin})\p{L}/u;

/**
 * One field of the geocode cache key. Text in Latin letters keeps the spelling rule the stored cache
 * entries were written with: another key would look up, and pay for, every known address again. That
 * rule drops the letters of other alphabets, which gave two streets one key, so they use `norm`.
 */
function geocodeKeyPart(text?: string | null): string {
  if (text && OTHER_ALPHABET.test(text)) return norm(text);
  return expandAbbreviations(
    (text ?? '')
      .toString()
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' '),
  );
}

/**
 * The `geocode_cache` key for a household: a normalised fingerprint of exactly the fields in
 * `GEOCODE_REQUEST_FIELDS`. It is not `fingerprintFull`, whose spelling rules can change at any time
 * because a nightly job rewrites the stored values; nothing rewrites the keys of the cache.
 */
export function fingerprintGeocodeRequest(input: GeocodeRequestInput): string | null {
  const parts = GEOCODE_REQUEST_FIELDS.map((field) => geocodeKeyPart(input[field])).filter(Boolean);
  if (!parts.length) return null;
  return parts.join(' ');
}

export function isBlankAddress(input: {
  home_phone?: string | null;
  street_num?: string | null;
  street1?: string | null;
  street2?: string | null;
  apt?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
}): boolean {
  const fields = [
    input.home_phone,
    input.street_num,
    input.street1,
    input.street2,
    input.apt,
    input.city,
    input.state,
    input.zip,
    input.country,
  ];
  return fields.every((v) => !v || (v + '').trim().length === 0);
}

/** The columns that make up a household's address. A phone number is not one of them. */
export const HOUSEHOLD_ADDRESS_FIELDS = [
  'apt',
  'street_num',
  'street1',
  'street2',
  'city',
  'state',
  'zip',
  'country',
] as const;

/**
 * Whether a household row has any part of an address. Every household needs one; people without an
 * address belong to the workspace's one placeholder household. Unlike `isBlankAddress`, a phone number
 * does not count.
 */
export function hasAddress(row: object): boolean {
  const values: Partial<Record<string, unknown>> = { ...row };
  return HOUSEHOLD_ADDRESS_FIELDS.some((field) => String(values[field] ?? '').trim() !== '');
}

export function isIncompleteAddress(input: {
  street1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}): boolean {
  const street1 = (input.street1 ?? '').trim();
  const city = (input.city ?? '').trim();
  const zip = (input.zip ?? '').trim();

  return !street1 || (!city && !zip);
}

/** First letters of the postal codes of Ontario, the one province with address files of its own. */
const ONTARIO_POSTAL_CODE = /^[klmnp]\d[a-z]\d[a-z]\d$/;

/**
 * The country and province of an address as codes, such as CA and ON, or null when it does not say.
 * An Ontario postal code names the province of an address without one.
 */
export function addressRegion(input: {
  state?: string | null;
  zip?: string | null;
  country?: string | null;
}): { country: string; region: string } | null {
  const country = countryKey(input);
  const region = regionKey(country, input.state);
  if (country && region) return { country, region: region.toUpperCase() };
  if (country === 'CA' && ONTARIO_POSTAL_CODE.test(compact(input.zip))) return { country, region: 'ON' };
  return null;
}
