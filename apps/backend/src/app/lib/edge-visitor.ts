import { createHash, timingSafeEqual } from 'crypto';
import type { IncomingHttpHeaders } from 'http';
import { isIP } from 'net';

/**
 * The visitor's address for requests that arrive through our Cloudflare Workers.
 *
 * `go.pplcrm.com` and `*.pplforms.com` are served by Workers (infra/go-edge, infra/pplforms-edge)
 * that call this server. The address nearest the server in X-Forwarded-For is then Cloudflare's, so
 * unrelated visitors shared one per-address rate limit. The Workers send the visitor's address in a
 * header of their own, together with a secret. Anyone can call this server directly, so the address
 * counts only when the secret matches.
 */
export const EDGE_SECRET_HEADER = 'x-pplcrm-edge-secret';
export const VISITOR_ADDRESS_HEADER = 'x-pplcrm-visitor-ip';

const IPV6_GROUPS = 8;
/** An IPv6 network, the part a provider assigns to one customer, is the first 64 bits. */
const IPV6_NETWORK_GROUPS = 4;

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * An IPv6 customer can use a new address for every request, so a limit on the full address would
 * stop nobody. The network address ("2001:db8:1:2::") stands for all of them.
 */
function rateLimitAddress(address: string): string | null {
  const version = isIP(address);
  if (version === 4) return address;
  if (version !== 6 || address.includes('%')) return null;
  // The URL parser writes every form of an address the same way, without leading zeros.
  const [head = '', tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::');
  const before = head ? head.split(':') : [];
  const after = tail ? tail.split(':') : [];
  const groups = [...before, ...Array<string>(IPV6_GROUPS - before.length - after.length).fill('0'), ...after];
  return new URL(`http://[${groups.slice(0, IPV6_NETWORK_GROUPS).join(':')}::]`).hostname.slice(1, -1);
}

/**
 * Put the visitor's address where `trustProxy` reads it, before Fastify looks at the request. The
 * two headers are removed whether or not they are believed, so nothing later can read them.
 */
export function applyEdgeVisitorAddress(headers: IncomingHttpHeaders, secret: string | undefined): void {
  const sentSecret = headers[EDGE_SECRET_HEADER];
  const sentAddress = headers[VISITOR_ADDRESS_HEADER];
  delete headers[EDGE_SECRET_HEADER];
  delete headers[VISITOR_ADDRESS_HEADER];

  if (!secret || typeof sentSecret !== 'string' || typeof sentAddress !== 'string') return;
  // Equal-length digests, because timingSafeEqual throws on different lengths.
  if (!timingSafeEqual(digest(sentSecret), digest(secret))) return;
  const address = rateLimitAddress(sentAddress);
  if (address) headers['x-forwarded-for'] = address;
}
