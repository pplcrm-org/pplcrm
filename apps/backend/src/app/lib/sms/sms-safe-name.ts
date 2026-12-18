/**
 * Make a name that a member of the public typed safe to put in a text message.
 *
 * Phones turn anything shaped like a web address into a link, so a first name of "evil.com" or
 * "https://evil.com" arrives as a tappable link inside a message the recipient trusts. There is no
 * markup to escape in a text, so the address has to be removed or broken up.
 *
 * Ordinary names pass through unchanged, including accents, apostrophes, hyphens and initials
 * such as "J.R.".
 */

/** Long enough for real first names, short enough to leave room for the rest of the message. */
const MAX_NAME_LENGTH = 40;
const FALLBACK_NAME = 'A volunteer';

/** The full stop, and the look-alikes that browsers and phones also accept inside a domain. */
const DOT = '[.\\u2024\\u3002\\uFF0E\\uFF61]';

/** Control characters (line breaks included), line and paragraph separators, angle brackets. */
const UNSAFE_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}<>]+/gu;
/** Invisible characters that can hide an address. The two joiners some scripts need are kept. */
const INVISIBLE_CHARACTERS = /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu;

/** Words that are certainly addresses: a scheme, "www.", an email address, or a domain with a path. */
const ADDRESS_WORD = new RegExp(`://|^(?:mailto|tel|sms):|(?:^|[^\\p{L}\\p{N}])www${DOT}|\\S@\\S|${DOT}\\S*/`, 'iu');

/**
 * A dot running straight into a digit or into two or more letters, as in "evil.com" or
 * "10.0.0.1". "St.John" has the same shape, so the word is kept and a space is added after the
 * dot, which is enough to stop it being a link. Initials have one letter after each dot and do
 * not match.
 */
const DOT_INSIDE_WORD = new RegExp(
  `(${DOT})(?=[\\u200C\\u200D]*(?:\\p{N}|\\p{L}[\\p{M}\\u200C\\u200D]*[\\p{L}\\p{N}]))`,
  'gu',
);

export function smsSafeName(name: string | null | undefined): string {
  const words = (name ?? '')
    .replace(INVISIBLE_CHARACTERS, '')
    .replace(UNSAFE_CHARACTERS, ' ')
    .split(/\s+/u)
    .filter((word) => word && !ADDRESS_WORD.test(word));
  const separated = words.join(' ').replace(DOT_INSIDE_WORD, '$1 ');
  // Array.from splits by code point, so the cut cannot fall inside one character's two halves.
  const capped = Array.from(separated).slice(0, MAX_NAME_LENGTH).join('').trim();
  return /\p{L}/u.test(capped) ? capped : FALLBACK_NAME;
}
