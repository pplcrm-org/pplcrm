import { lookup } from 'dns/promises';
import { isIP } from 'net';
import { BadRequestError } from '../errors/app-errors';

/**
 * Guard for URLs a tenant supplies that the backend will then request itself
 * (finding H1: the Zapier webhook target).
 *
 * The backend runs inside Azure Container Apps, so a request it makes originates from
 * inside the network perimeter. A tenant-supplied `http://169.254.169.254/metadata/instance`
 * or `http://127.0.0.1:3000/…` therefore reaches things no external client can, and even a
 * blind request leaks information through its status code and timing.
 *
 * Two checks, because either alone is bypassable:
 *
 *  - {@link assertSafeOutboundUrl} at configuration time, for a fast, clear error.
 *  - {@link resolveSafeOutboundHost} again at REQUEST time, because DNS is not stable:
 *    a hostname that resolved publicly when subscribed can be re-pointed at 127.0.0.1
 *    afterwards (DNS rebinding). Checking only on save is checking the wrong moment.
 */

/** Only ever fetch over TLS — plaintext to an arbitrary host also leaks the payload. */
const ALLOWED_PROTOCOLS = new Set(['https:']);

/**
 * Address ranges that are never a legitimate webhook destination: loopback, link-local
 * (incl. the cloud metadata endpoint at 169.254.169.254), private RFC 1918 space,
 * carrier-grade NAT, and IPv6 loopback/link-local/unique-local.
 */
function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts as [number, number, number, number];

  if (a === 0) return true; // "this network"
  if (a === 10) return true; // RFC 1918
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local — cloud metadata lives here
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 carrier-grade NAT
  if (a === 192 && b === 0) return true; // IETF protocol assignments
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

const IPV6_HEXTET_COUNT = 8;
const BYTE_BITS = 8;
const BYTE_MASK = 0xff;

/** The two 16-bit groups a dotted IPv4 tail (`::ffff:1.2.3.4`) stands for, or null when it is not one. */
function ipv4TailToHextets(tail: string): [number, number] | null {
  const parts = tail.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > BYTE_MASK)) return null;
  const [a, b, c, d] = parts as [number, number, number, number];
  return [(a << BYTE_BITS) | b, (c << BYTE_BITS) | d];
}

/** One side of a `::` split as 16-bit groups, or null when a group is not valid. */
function parseHextetGroups(side: string): number[] | null {
  if (side === '') return [];
  const groups: number[] = [];
  const tokens = side.split(':');
  for (const [index, token] of tokens.entries()) {
    if (token.includes('.')) {
      // A dotted IPv4 is only valid as the last token.
      const tail = index === tokens.length - 1 ? ipv4TailToHextets(token) : null;
      if (!tail) return null;
      groups.push(...tail);
    } else {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      groups.push(parseInt(token, 16));
    }
  }
  return groups;
}

/**
 * An IPv6 address as its eight 16-bit groups, or null when it cannot be read.
 *
 * The checks below work on numbers, not on the text, because one address has many spellings:
 * `new URL('https://[::ffff:169.254.169.254]/').hostname` is `[::ffff:a9fe:a9fe]`, and a text
 * pattern that expects the dotted form does not see the IPv4 address inside it.
 */
function parseIpv6(addr: string): number[] | null {
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const head = parseHextetGroups(halves[0] ?? '');
  const tail = halves.length === 2 ? parseHextetGroups(halves[1] ?? '') : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === IPV6_HEXTET_COUNT ? head : null;
  const missing = IPV6_HEXTET_COUNT - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/** The dotted IPv4 address held in the last two groups of an IPv6 address. */
function embeddedIpv4(high: number, low: number): string {
  return [high >> BYTE_BITS, high & BYTE_MASK, low >> BYTE_BITS, low & BYTE_MASK].join('.');
}

function isBlockedIpv6(ip: string): boolean {
  const addr = ip.toLowerCase().split('%')[0] ?? '';
  const groups = parseIpv6(addr);
  if (!groups) return true; // unreadable — refuse
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;

  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique-local fc00::/7
  if (g0 >> BYTE_BITS === 0xff) return true; // multicast ff00::/8
  // 6to4 (2002::/16) and NAT64 (64:ff9b::/96) carry an IPv4 address that a gateway forwards to.
  // Neither is a real webhook destination, so both ranges are refused whole.
  if (g0 === 0x2002) return true;
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true;

  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    // IPv4-mapped (::ffff:127.0.0.1, also written ::ffff:7f00:1) — judge by the embedded IPv4.
    if (g5 === 0xffff) return isBlockedIpv4(embeddedIpv4(g6, g7));
    // ::, ::1 and the retired IPv4-compatible form (::127.0.0.1) — also by the embedded IPv4,
    // which refuses :: and ::1 as 0.0.0.0 and 0.0.0.1.
    if (g5 === 0) return isBlockedIpv4(embeddedIpv4(g6, g7));
  }
  return false;
}

/**
 * Strip the brackets `new URL()` keeps around an IPv6 host.
 *
 * `new URL('https://[::1]/').hostname` is `'[::1]'`, which `isIP()` reports as 0 — so
 * without this a bracketed literal reads as "a hostname, check it at DNS time" and walks
 * straight past the configuration-time check.
 */
function unbracket(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/** True when this literal IP must never be fetched. */
export function isBlockedAddress(ip: string): boolean {
  const addr = unbracket(ip);
  const version = isIP(addr);
  if (version === 4) return isBlockedIpv4(addr);
  if (version === 6) return isBlockedIpv6(addr);
  return true; // not an IP at all — caller should not have got here
}

/** True when the URL host is an IP literal (bracketed IPv6 included), not a name. */
function isIpLiteral(host: string): boolean {
  return isIP(unbracket(host)) !== 0;
}

/**
 * Validate a tenant-supplied outbound URL at configuration time.
 *
 * Throws BadRequestError with a message safe to show the user. Does NOT resolve DNS —
 * call {@link resolveSafeOutboundHost} before actually making the request.
 */
export function assertSafeOutboundUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BadRequestError('Enter a valid URL.');
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new BadRequestError('The URL must start with https://');
  }
  // Credentials in a webhook URL end up in logs and serve no purpose here.
  if (url.username || url.password) {
    throw new BadRequestError('The URL must not contain a username or password.');
  }
  // A literal private address is rejected outright; a hostname is checked at request time.
  if (isIpLiteral(url.hostname) && isBlockedAddress(url.hostname)) {
    throw new BadRequestError('That URL points at a private or internal address.');
  }
  return url;
}

export class BlockedOutboundUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedOutboundUrlError';
  }
}

/**
 * Re-check a URL immediately before fetching it, resolving DNS and rejecting every
 * address the hostname maps to that is internal.
 *
 * Defeats DNS rebinding: the subscribe-time check cannot bind a name to an address
 * forever, so the address is re-derived here, at the moment it matters.
 */
export async function resolveSafeOutboundHost(rawUrl: string): Promise<void> {
  let url: URL;
  try {
    url = assertSafeOutboundUrl(rawUrl);
  } catch (err) {
    throw new BlockedOutboundUrlError(err instanceof Error ? err.message : 'Unsafe URL');
  }

  if (isIpLiteral(url.hostname)) return; // already validated as a literal above

  let addresses: { address: string }[];
  try {
    addresses = await lookup(url.hostname, { all: true });
  } catch {
    throw new BlockedOutboundUrlError(`Could not resolve ${url.hostname}`);
  }

  if (addresses.length === 0) {
    throw new BlockedOutboundUrlError(`Could not resolve ${url.hostname}`);
  }
  // Every resolved address must be public — a name that returns both a public and a
  // private address is still a rebinding vector.
  for (const { address } of addresses) {
    if (isBlockedAddress(address)) {
      throw new BlockedOutboundUrlError(`${url.hostname} resolves to a private or internal address`);
    }
  }
}
