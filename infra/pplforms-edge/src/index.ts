/**
 * pplforms-edge — the reverse proxy for `*.pplforms.com` (public tenant surfaces).
 *
 * Runs at the Cloudflare edge in place of a VM. Three jobs:
 *   1. Serve the built Angular SPA (public form `/f/:slug`, event RSVP `/e/:slug`, volunteer
 *      `/v/:slug`) as static assets, with SPA fallback to index.html.
 *   2. Forward the backend's public REST surface (`/api/*`) to the CRM backend.
 *   3. Serve the server-rendered donation page: rewrite `/d/:slug` → the backend's
 *      `/api/forms/d/:slug`.
 *
 * On both proxied paths the request hostname decides the tenant: `?t=<org>` is set from the
 * subdomain, overwriting anything the caller sent (see `forwardedSearch`).
 * On an organization's own domain (the Custom domain add-on, routed here by Cloudflare for SaaS) it is
 * `?h=<host name>` instead, which the visitor cannot choose either.
 *
 * All of this makes every public call **same-origin** on `<org>.pplforms.com`, which is why backend
 * CORS stays locked to the CRM origin (do NOT widen it). See
 * apps/frontend/src/app/shared/public-pages.ts (`apiBase()` returns '' in production;
 * `donationPageUrl()` builds `<org>.pplforms.com/d/:slug`) and
 * apps/backend/src/app/lib/public-tenant.ts (tenant resolves from `?t=` first).
 *
 * The donation page's own links are relative with `?t=` baked in (form action
 * `/api/forms/submit/:slug?t=…`, success redirect `/api/forms/success`), so once it's served here
 * the submit POST and redirect ride the `/api/*` proxy above.
 */

import { readSiteSummary, robotsTxt, siteHead, sitemapXml, type SiteSummary } from './site-page';

interface Env {
  /** Static-assets binding — the built `dist/apps/frontend/browser` bundle (see wrangler.toml). */
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  /** Backend origin bound on the Container App, e.g. `https://api.pplcrm.com`. */
  BACKEND_ORIGIN: string;
  /**
   * Worker secret shared with the backend (its `EDGE_PROXY_SECRET`). Proves that the visitor address
   * below was written here. Unset = the address is not sent and the backend sees a Cloudflare one.
   */
  EDGE_PROXY_SECRET?: string;
  /** The domain whose subdomains name organizations. Unset = `pplforms.com`. Any other host is a customer's own domain. */
  PUBLIC_BASE_DOMAIN?: string;
}

/**
 * Tell the backend which address the visitor came from. `cf-connecting-ip` is set by Cloudflare on
 * the way in, so a visitor cannot choose it. The two headers are removed first in every case: what
 * the visitor sent under these names must never reach the backend. Names are read by
 * apps/backend/src/app/lib/edge-visitor.ts.
 */
function setVisitorAddress(headers: Headers, env: Env): void {
  headers.delete('x-pplcrm-edge-secret');
  headers.delete('x-pplcrm-visitor-ip');
  const secret = env.EDGE_PROXY_SECRET?.trim();
  const address = headers.get('cf-connecting-ip');
  if (!secret || !address) return;
  headers.set('x-pplcrm-edge-secret', secret);
  headers.set('x-pplcrm-visitor-ip', address);
}

/** The org for `<org>.pplforms.com`, or null for the apex / an unexpected host shape. */
function orgFromHost(hostname: string): string | null {
  const parts = hostname.toLowerCase().split('.');
  // `<org>.pplforms.com` → 3+ labels; the left-most label is the org.
  if (parts.length < 3) return null;
  const label = parts[0];
  return label && label !== 'www' ? label : null;
}

/**
 * The query string to forward to the backend, with `t` forced to the org in the request hostname.
 *
 * The subdomain is the authority on which tenant a public page belongs to, not a default. The
 * backend prefers `?t=` over the Host header (apps/backend/src/app/lib/public-tenant.ts,
 * `resolveTenantFromRequest`), so while this Worker only filled `t` in when the caller had omitted
 * it, `https://trusted-org.pplforms.com/d/x?t=attacker-org` rendered the attacker's donation page
 * under the trusted org's hostname — and its Stripe Connect direct charge collected the money into
 * the attacker's connected account. Overwriting `t` closes that: on an org subdomain, every proxied
 * request resolves to that org and nothing else.
 *
 * Hosts that name no org (the apex, `www`, anything under three labels) keep the caller's query
 * byte-for-byte, exactly as before — they have no subdomain to assert.
 */
function forwardedSearch(url: URL, env: Env): string {
  const ownDomain = customDomainOf(url.hostname, env);
  const org = ownDomain ? null : orgFromHost(url.hostname);
  if (!ownDomain && !org) return url.search;
  const params = new URLSearchParams(url.search);
  // Exactly one of the two names the organization, and the visitor chooses neither.
  if (ownDomain) {
    params.delete('t');
    params.set('h', ownDomain);
  } else if (org) {
    params.delete('h');
    params.set('t', org);
  }
  // Non-empty by construction: one of the two was just set.
  return `?${params.toString()}`;
}

/** The domain of `*.pplforms.com` itself, where `PUBLIC_BASE_DOMAIN` is not set. */
const DEFAULT_BASE_DOMAIN = 'pplforms.com';

/**
 * The host name when the request arrived on an organization's own domain (`www.example.org`, which
 * Cloudflare for SaaS routes here), or null on our own domain. The backend finds the organization that
 * connected it (`?h=`, apps/backend/src/app/lib/public-tenant.ts), as it finds one by `?t=` on a
 * subdomain of ours. Cloudflare sends a domain here only after its owner pointed it at us, so the host
 * name is as trustworthy as a subdomain.
 */
function customDomainOf(hostname: string, env: Env): string | null {
  const host = hostname.toLowerCase();
  const base = (env.PUBLIC_BASE_DOMAIN?.trim() || DEFAULT_BASE_DOMAIN).toLowerCase();
  if (host === base || host.endsWith(`.${base}`)) return null;
  // Previews of this Worker, and a local run.
  if (host.endsWith('.workers.dev') || host === 'localhost' || !host.includes('.')) return null;
  return host;
}

/**
 * Map a public request URL to its backend target, or null when it should be served as a static
 * asset instead.
 */
function backendTarget(url: URL, env: Env): string | null {
  const isDonationPage = url.pathname.startsWith('/d/');
  if (!isDonationPage && !url.pathname.startsWith('/api/')) return null;
  // Both proxied paths get the subdomain's `t`: on `<org>.pplforms.com` every legitimate API call
  // (form config, submit, event RSVP) originates from that org's own page.
  const search = forwardedSearch(url, env);
  // Donation page: /d/:slug → /api/forms/d/:slug. Everything else under /api/* keeps its path.
  return isDonationPage
    ? `${env.BACKEND_ORIGIN}/api/forms/d/${url.pathname.slice('/d/'.length)}${search}`
    : `${env.BACKEND_ORIGIN}${url.pathname}${search}`;
}

async function proxyToBackend(request: Request, target: string, env: Env): Promise<Response> {
  const originalHost = new URL(request.url).host;
  const headers = new Headers(request.headers);
  // Drop the inbound Host (`<org>.pplforms.com`) so fetch sets it from the target — the Container
  // App only routes its own bound hostname.
  headers.delete('host');
  headers.set('x-forwarded-host', originalHost); // original public host, for backend logging
  headers.set('x-forwarded-proto', 'https');
  setVisitorAddress(headers, env);

  const init: RequestInit = {
    method: request.method,
    headers,
    // Preserve backend 3xx (e.g. donation redirects to the payment provider) verbatim.
    redirect: 'manual',
    // Bound how long a dead/hung backend can hold the request open. Note this also aborts
    // slow response *bodies* — acceptable on this thin surface.
    signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
    // Required by the Streams spec when a request body is a ReadableStream.
    (init as RequestInit & { duplex: 'half' }).duplex = 'half';
  }

  return fetch(target, init);
}

const BACKEND_TIMEOUT_MS = 30_000;

const UNAVAILABLE_MESSAGE = 'pplCRM is temporarily unreachable. Please try again in a minute.';

/**
 * The proxied addresses that a person opens in a browser: the donation page, and the unsubscribe page
 * that the links in an organization's email open.
 */
function isPageForPeople(url: URL): boolean {
  return url.pathname.startsWith('/d/') || url.pathname.startsWith('/api/unsubscribe/');
}

/** The backend is down/unreachable — a browser navigation (see `isPageForPeople`) gets a tiny page. */
function unavailableHtml(): Response {
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Temporarily unavailable</title>
<style>
  body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #f6f6f7; color: #1f2328; }
  main { text-align: center; padding: 2rem; }
  h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 .5rem; }
  p { margin: 0; color: #57606a; }
</style>
<main>
  <h1>Temporarily unavailable</h1>
  <p>${UNAVAILABLE_MESSAGE}</p>
</main>
</html>`;
  return new Response(html, {
    status: 503,
    headers: { 'content-type': 'text/html; charset=utf-8', 'retry-after': '30' },
  });
}

/** API callers get JSON in the backend's jsend-ish error shape. */
function unavailableJson(): Response {
  return new Response(JSON.stringify({ status: 'unavailable', message: UNAVAILABLE_MESSAGE }), {
    status: 503,
    headers: { 'content-type': 'application/json', 'retry-after': '30' },
  });
}

/** How long the front page waits for the backend before it is served as the plain shell. */
const SITE_LOOKUP_TIMEOUT_MS = 4_000;

/** Whether the request is for an organization's address: a subdomain of ours, or its own domain. */
function isOrganizationHost(url: URL, env: Env): boolean {
  return customDomainOf(url.hostname, env) !== null || orgFromHost(url.hostname) !== null;
}

/** The organization's published website, as its page head needs it, or null without one. */
async function lookUpSite(request: Request, url: URL, env: Env): Promise<SiteSummary | null> {
  const target = backendTarget(new URL('/api/site', url), env);
  if (target == null) return null;
  try {
    const headers = new Headers({
      accept: 'application/json',
      'x-forwarded-host': url.host,
      'x-forwarded-proto': 'https',
    });
    const visitor = request.headers.get('cf-connecting-ip');
    if (visitor) headers.set('cf-connecting-ip', visitor);
    setVisitorAddress(headers, env);
    const res = await fetch(target, { headers, signal: AbortSignal.timeout(SITE_LOOKUP_TIMEOUT_MS) });
    return res.ok ? readSiteSummary(await res.json()) : null;
  } catch {
    // Backend down or slow: the page is served as the plain shell, which still opens.
    return null;
  }
}

/** The name a private preview link carries its word under: SITE_PREVIEW_PARAM in libs/common/src/lib/sites.ts. */
const SITE_PREVIEW_PARAM = 'preview';

/**
 * What search engines ask of an organization's address (site-page.ts): its front page with the
 * website's own head, `robots.txt` and the sitemap. Null for everything else, which is served from the
 * page files as it is.
 */
async function searchPage(request: Request, url: URL, env: Env): Promise<Response | null> {
  if (request.method !== 'GET' || !isOrganizationHost(url, env)) return null;
  if (url.pathname === '/robots.txt') {
    return new Response(robotsTxt(url.origin), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  if (url.pathname === '/sitemap.xml') {
    const xml = sitemapXml(url.origin, await lookUpSite(request, url, env));
    return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
  }
  if (url.pathname !== '/') return null;
  // A private preview link (`?preview=`) is served as the plain page, which tells search engines to
  // stay away: the page behind it may not be public.
  if (url.searchParams.has(SITE_PREVIEW_PARAM)) return null;

  const site = await lookUpSite(request, url, env);
  if (!site) return null;
  const shell = await env.ASSETS.fetch(request);
  if (!shell.ok || !(shell.headers.get('content-type') ?? '').includes('text/html')) return shell;
  const html = siteHead(await shell.text(), site);
  if (html == null) return env.ASSETS.fetch(request);
  const headers = new Headers(shell.headers);
  headers.delete('content-length');
  headers.delete('etag');
  return new Response(html, { status: shell.status, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const target = backendTarget(url, env);

    // No backend target → the static SPA. `not_found_handling` in wrangler.toml serves index.html
    // for unmatched client routes.
    if (target == null) {
      return (await searchPage(request, url, env)) ?? env.ASSETS.fetch(request);
    }

    // The await matters: without it the rejected promise escapes the try.
    try {
      return await proxyToBackend(request, target, env);
    } catch {
      // fetch only *throws* on network-level failure (backend down, DNS, timeout) — backend 5xx
      // responses pass through above untouched.
      return isPageForPeople(url) ? unavailableHtml() : unavailableJson();
    }
  },
};
