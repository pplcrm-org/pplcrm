import { z } from 'zod';

import { env } from '../../../env';
import { BadRequestError } from '../../errors/app-errors';
import { assertSafeOutboundUrl } from '../../lib/outbound-url-guard';

const FETCH_TIMEOUT_MS = 5000;
const MAX_DOCUMENT_CHARS = 20_000;
const CACHE_MS = 5 * 60 * 1000;
const MAX_CACHED = 50;
const UNKNOWN_APP = 'This app cannot connect to pplCRM.';

const clientDocumentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(100),
  redirect_uris: z.array(z.string().max(2048)).min(1).max(20),
});

export type ClientDocument = z.infer<typeof clientDocumentSchema>;

const cache = new Map<string, { document: ClientDocument; until: number }>();

/**
 * Who is asking to connect. An AI app names itself with the https address of a JSON document about
 * itself (OAuth Client ID Metadata Documents), so there is no registration step.
 *
 * Only documents on an approved host are read: a look-alike app cannot ask staff for access, and the
 * address cannot be used to make this server call somewhere else. Redirects are refused for the same
 * reason.
 */
export async function loadClientDocument(clientId: string): Promise<ClientDocument> {
  const url = assertSafeOutboundUrl(clientId);
  if (url.port !== '' || !env.aiConnectorClientHosts.includes(url.hostname)) throw new BadRequestError(UNKNOWN_APP);

  const cached = cache.get(clientId);
  if (cached && cached.until > Date.now()) return cached.document;

  const document = await fetchDocument(url);
  // The document must be about the address it was read from.
  if (document?.client_id !== clientId) throw new BadRequestError(UNKNOWN_APP);

  if (cache.size >= MAX_CACHED) cache.clear();
  cache.set(clientId, { document, until: Date.now() + CACHE_MS });
  return document;
}

async function fetchDocument(url: URL): Promise<ClientDocument | null> {
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const text = await response.text();
    if (text.length > MAX_DOCUMENT_CHARS) return null;
    return clientDocumentSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    // Unreachable, too slow or not JSON: the app cannot be identified.
    return null;
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLoopback(url: URL): boolean {
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Whether the answer may be sent to `requested`. It must be listed exactly. The one exception is an app
 * on the person's own computer, such as Claude Code, which listens on a different port each time
 * (RFC 8252 section 7.3).
 */
export function isRegisteredRedirect(document: ClientDocument, requested: string): boolean {
  if (!URL.canParse(requested)) return false;
  const url = new URL(requested);
  if (!isLoopback(url)) return url.protocol === 'https:' && document.redirect_uris.includes(requested);

  return document.redirect_uris.some((listed) => {
    if (!URL.canParse(listed)) return false;
    const candidate = new URL(listed);
    return (
      isLoopback(candidate) &&
      candidate.hostname === url.hostname &&
      candidate.pathname === url.pathname &&
      candidate.search === url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  });
}
