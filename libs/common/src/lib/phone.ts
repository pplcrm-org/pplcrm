/**
 * Phone numbers. Contact numbers (`persons.mobile`, `profiles.mobile`) are free-text; matching two of them
 * and sending to one both need E.164. `normalizeE164` accepts any country and is for matching and storing.
 * `textableNumber` is for sending: pplCRM texts numbers in Canada and the US only. Both return null for
 * what they refuse — a null means "SMS isn't offered for this contact", never an error.
 *
 * Shared rather than backend-only so a form can tell someone their number is
 * un-textable *before* they save it: the backend re-checks the same way, and a
 * second implementation would eventually disagree with this one.
 */

const NANP_WITH_COUNTRY_LENGTH = 11;
/**
 * Ten digits as written in Canada, the US and the Caribbean, where no area code begins with 0 or 1. A
 * local number of another country that begins with one, such as 0412 345 678, is therefore refused.
 * One that begins with 2 to 9 cannot be told apart here.
 */
const NANP_NUMBER = /^[2-9]\d{9}$/;

/** Normalize a free-text phone number to E.164, or null if it can't be done safely. */
export function normalizeE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');

  if (hasPlus) {
    // Already international — just validate the digit count (E.164 max 15).
    if (digits.length < 8 || digits.length > 15) return null;
    return `+${digits}`;
  }
  const national = digits.length === NANP_WITH_COUNTRY_LENGTH && digits.startsWith('1') ? digits.slice(1) : digits;
  return NANP_NUMBER.test(national) ? `+1${national}` : null;
}

/**
 * Area codes that share +1 with Canada and the US but belong to other countries, or to US territories,
 * which the SMS provider lists as separate destinations.
 */
const OTHER_PLUS_ONE_AREA_CODES: ReadonlySet<string> = new Set([
  '242', // Bahamas
  '246', // Barbados
  '264', // Anguilla
  '268', // Antigua and Barbuda
  '284', // British Virgin Islands
  '345', // Cayman Islands
  '441', // Bermuda
  '473', // Grenada
  '649', // Turks and Caicos
  '658', // Jamaica
  '664', // Montserrat
  '721', // Sint Maarten
  '758', // Saint Lucia
  '767', // Dominica
  '784', // Saint Vincent and the Grenadines
  '809', // Dominican Republic
  '829', // Dominican Republic
  '849', // Dominican Republic
  '868', // Trinidad and Tobago
  '869', // Saint Kitts and Nevis
  '876', // Jamaica
  '340', // US Virgin Islands
  '670', // Northern Mariana Islands
  '671', // Guam
  '684', // American Samoa
  '787', // Puerto Rico
  '939', // Puerto Rico
]);

/** The number to text in E.164, or null when it is not a number in Canada or the US. */
export function textableNumber(raw: string | null | undefined): string | null {
  const number = normalizeE164(raw);
  if (!number?.startsWith('+1')) return null;
  const national = number.slice('+1'.length);
  if (!NANP_NUMBER.test(national)) return null;
  return OTHER_PLUS_ONE_AREA_CODES.has(national.slice(0, 3)) ? null : number;
}
