import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import worker from './index';

/**
 * The public pages of every organization pass through this Worker. The organization is the one in
 * the hostname, whatever the address asks for: when a visitor could choose it with `?t=`, a page
 * under a trusted organization's name could collect donations for another one.
 */

const BACKEND = 'https://backend.example.com';
const ORG = 'https://maple.pplforms.com';

const backend = vi.fn<(target: string, init: RequestInit) => Promise<Response>>();
const assets = vi.fn<(request: Request) => Promise<Response>>();

const visit = (url: string, init?: RequestInit, secret?: string): Promise<Response> =>
  worker.fetch(new Request(url, init), {
    ASSETS: { fetch: assets },
    BACKEND_ORIGIN: BACKEND,
    EDGE_PROXY_SECRET: secret,
  });

function call(): { url: URL; init: RequestInit; headers: Headers } {
  expect(backend).toHaveBeenCalledTimes(1);
  const [target, init] = backend.mock.calls[0] ?? ['', {}];
  return { url: new URL(target), init, headers: new Headers(init.headers) };
}

beforeEach(() => {
  backend.mockReset().mockImplementation(() => Promise.resolve(new Response('from the backend')));
  assets.mockReset().mockImplementation(() => Promise.resolve(new Response('page file')));
  vi.stubGlobal('fetch', backend);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('which organization a request belongs to', () => {
  it.each([
    ['no organization', '/d/spring'],
    ['another organization', '/d/spring?t=attacker'],
    ['another organization, twice', '/d/spring?t=attacker&t=other'],
    ['its own organization and another', '/d/spring?t=maple&t=attacker'],
    ['another organization, percent-encoded', '/d/spring?%74=attacker'],
    ['another organization, on a submit address', '/api/forms/submit/spring?t=attacker'],
    ['an empty organization', '/api/event-pages/rally?t='],
  ])('is the one in the hostname when the address names %s', async (_case, path) => {
    await visit(`${ORG}${path}`);
    expect(call().url.searchParams.getAll('t')).toEqual(['maple']);
  });

  it('holds for a POST, and passes the body on unchanged', async () => {
    await visit(`${ORG}/api/forms/submit/spring?t=attacker`, { method: 'POST', body: 'email=dana%40example.com' });
    const { url, init } = call();
    expect(url.searchParams.getAll('t')).toEqual(['maple']);
    expect(init.method).toBe('POST');
    expect(await new Response(init.body).text()).toBe('email=dana%40example.com');
  });

  it('keeps the rest of the address', async () => {
    await visit(`${ORG}/api/forms/success?session=cs_1&t=attacker&name=A%20B`);
    const { url } = call();
    expect(url.origin + url.pathname).toBe(`${BACKEND}/api/forms/success`);
    expect(url.searchParams.get('session')).toBe('cs_1');
    expect(url.searchParams.get('name')).toBe('A B');
  });

  it('reads the hostname without regard to capitals', async () => {
    await visit('https://MAPLE.pplforms.com/d/spring');
    expect(call().url.searchParams.getAll('t')).toEqual(['maple']);
  });

  it.each(['https://pplforms.com', 'https://www.pplforms.com'])(
    '%s names no organization, so the address is passed on as sent',
    async (origin) => {
      await visit(`${origin}/api/forms/x?t=maple&a=1`);
      expect(call().url.search).toBe('?t=maple&a=1');
    },
  );
});

describe('an organization on its own domain', () => {
  const OWN = 'https://www.riversidechurch.org';

  it('names the organization by the host name, not by a subdomain', async () => {
    await visit(`${OWN}/api/site`);
    expect(call().url.href).toBe(`${BACKEND}/api/site?h=www.riversidechurch.org`);
  });

  it('lets the visitor choose neither name', async () => {
    await visit(`${OWN}/d/spring?t=attacker&h=attacker.org&a=1`);
    const { url } = call();
    expect(url.pathname).toBe('/api/forms/d/spring');
    expect(url.searchParams.getAll('h')).toEqual(['www.riversidechurch.org']);
    expect(url.searchParams.has('t')).toBe(false);
    expect(url.searchParams.get('a')).toBe('1');
  });

  it('reads the host name without regard to capitals', async () => {
    await visit('https://WWW.RiversideChurch.org/api/site');
    expect(call().url.searchParams.get('h')).toBe('www.riversidechurch.org');
  });

  it('takes no domain name from the visitor on a subdomain of ours', async () => {
    await visit(`${ORG}/api/site?h=www.riversidechurch.org`);
    const { url } = call();
    expect(url.searchParams.has('h')).toBe(false);
    expect(url.searchParams.getAll('t')).toEqual(['maple']);
  });

  it('serves the page files there too', async () => {
    const res = await visit(`${OWN}/f/join`);
    expect(await res.text()).toBe('page file');
    expect(backend).not.toHaveBeenCalled();
  });

  it.each(['https://pplforms-edge.example.workers.dev', 'http://localhost'])(
    '%s is not an organization’s domain',
    async (origin) => {
      await visit(`${origin}/api/forms/x?a=1`);
      expect(call().url.searchParams.has('h')).toBe(false);
    },
  );
});

describe('the front page, for search engines', () => {
  const SHELL =
    '<html><head><title>People CRM</title><meta name="robots" content="noindex, follow" /></head><body></body></html>';
  const SITE = { orgName: 'Maple', canonicalUrl: 'https://maple.pplforms.com/', content: { name: 'Maple Chapel' } };
  const shell = (): Promise<Response> =>
    Promise.resolve(new Response(SHELL, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
  const site = (): Promise<Response> => Promise.resolve(Response.json(SITE));
  const none = (): Promise<Response> => Promise.resolve(Response.json({ error: 'none' }, { status: 404 }));

  beforeEach(() => {
    assets.mockImplementation(shell);
  });

  it('may be listed when the organization has published a website', async () => {
    backend.mockImplementation(site);
    const html = await (await visit(`${ORG}/?t=attacker`)).text();
    expect(html).toContain('<meta name="robots" content="index, follow" />');
    expect(html).toContain('<title>Maple Chapel</title>');
    expect(html).toContain('<link rel="canonical" href="https://maple.pplforms.com/" />');
    // The site asked for is the one of the organization in the hostname.
    const { url } = call();
    expect(url.pathname).toBe('/api/site');
    expect(url.searchParams.getAll('t')).toEqual(['maple']);
  });

  it('asks for the site of the domain, on an organization’s own domain', async () => {
    backend.mockImplementation(site);
    await visit('https://www.maplechapel.example/');
    const { url } = call();
    expect(url.searchParams.get('h')).toBe('www.maplechapel.example');
    expect(url.searchParams.has('t')).toBe(false);
  });

  it.each([
    ['the organization has no published website', none],
    ['the backend is down', (): Promise<Response> => Promise.reject(new TypeError('fetch failed'))],
    [
      'the backend answers with something that is not a site',
      (): Promise<Response> => Promise.resolve(Response.json({})),
    ],
  ])('stays hidden, and still opens, when %s', async (_case, answer) => {
    backend.mockImplementation(answer);
    const res = await visit(`${ORG}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SHELL);
  });

  it.each(['/f/join', '/e/rally', '/v/door-knocking', '/website'])(
    'leaves %s hidden and asks the backend nothing',
    async (path) => {
      backend.mockImplementation(site);
      expect(await (await visit(`${ORG}${path}`)).text()).toBe(SHELL);
      expect(backend).not.toHaveBeenCalled();
    },
  );

  it('serves a private preview link as the plain page, which is not for search engines', async () => {
    backend.mockImplementation(site);
    const html = await (await visit(`${ORG}/?preview=a-secret-word`)).text();
    expect(html).toBe(SHELL);
    expect(backend).not.toHaveBeenCalled();
  });

  it('leaves the front page of an address that names no organization as it is', async () => {
    backend.mockImplementation(site);
    expect(await (await visit('https://pplforms.com/')).text()).toBe(SHELL);
    expect(backend).not.toHaveBeenCalled();
  });

  it('answers robots.txt with the sitemap’s address and asks the backend nothing', async () => {
    const res = await visit(`${ORG}/robots.txt`);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toContain('Sitemap: https://maple.pplforms.com/sitemap.xml');
    expect(backend).not.toHaveBeenCalled();
  });

  it('lists the front page in the sitemap only when there is a website', async () => {
    backend.mockImplementation(site);
    const listed = await visit(`${ORG}/sitemap.xml`);
    expect(listed.headers.get('content-type')).toContain('application/xml');
    expect(await listed.text()).toContain('<loc>https://maple.pplforms.com/</loc>');
    backend.mockImplementation(none);
    expect(await (await visit(`${ORG}/sitemap.xml`)).text()).not.toContain('<loc>');
  });
});

describe('where a request goes', () => {
  it('sends a donation page to the backend address that renders it', async () => {
    const res = await visit(`${ORG}/d/spring`);
    expect(call().url.href).toBe(`${BACKEND}/api/forms/d/spring?t=maple`);
    expect(await res.text()).toBe('from the backend');
    expect(assets).not.toHaveBeenCalled();
  });

  // The front page asks the backend for the website: see 'the front page, for search engines'.
  it.each(['/f/join', '/e/rally', '/v/shift', '/donate', '/apifoo'])(
    'serves %s from the page files, without the backend',
    async (path) => {
      const res = await visit(`${ORG}${path}`);
      expect(await res.text()).toBe('page file');
      expect(backend).not.toHaveBeenCalled();
    },
  );

  it('tells the backend which public address was visited, whatever the visitor claims', async () => {
    await visit(`${ORG}/d/spring`, {
      headers: { 'x-forwarded-host': 'attacker.pplforms.com', 'x-forwarded-proto': 'http' },
    });
    const { headers } = call();
    expect(headers.get('x-forwarded-host')).toBe('maple.pplforms.com');
    expect(headers.get('x-forwarded-proto')).toBe('https');
    expect(headers.has('host')).toBe(false);
  });
});

describe('what the visitor gets back', () => {
  it('a redirect from the backend is passed to the browser, not followed', async () => {
    backend.mockResolvedValue(new Response(null, { status: 303, headers: { location: 'https://checkout.example/1' } }));
    const res = await visit(`${ORG}/api/forms/submit/spring`, { method: 'POST', body: 'a=1' });
    expect(call().init.redirect).toBe('manual');
    expect([res.status, res.headers.get('location')]).toEqual([303, 'https://checkout.example/1']);
  });

  it('an error answered by the backend is passed on unchanged', async () => {
    backend.mockResolvedValue(new Response('{"error":"Not found"}', { status: 404 }));
    const res = await visit(`${ORG}/api/forms/nope`);
    expect([res.status, await res.text()]).toEqual([404, '{"error":"Not found"}']);
  });

  it.each([
    ['/d/spring', 'text/html; charset=utf-8'],
    // The link in an organization's email: a person opens it, so it gets a page too.
    ['/api/unsubscribe/abc.def', 'text/html; charset=utf-8'],
    ['/api/forms/spring', 'application/json'],
  ])('when the backend cannot be reached, %s answers 503 as %s without the cause', async (path, type) => {
    backend.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.4'));
    const res = await visit(`${ORG}${path}`);
    expect([res.status, res.headers.get('content-type'), res.headers.get('retry-after')]).toEqual([503, type, '30']);
    const body = await res.text();
    expect(body).toContain('temporarily unreachable');
    expect(body).not.toContain('10.0.0.4');
  });

  it('gives up on a backend that never answers, after 30 seconds', async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    backend.mockImplementation(
      (_target, init) =>
        new Promise((_answer, fail) => init.signal?.addEventListener('abort', () => fail(new Error('too slow')))),
    );
    const answer = visit(`${ORG}/api/forms/spring`);
    expect(timeout).toHaveBeenCalledWith(30_000);
    limit.abort();
    expect((await answer).status).toBe(503);
  });
});

describe('the address the visitor came from', () => {
  const claimed = {
    'cf-connecting-ip': '203.0.113.7',
    'x-pplcrm-visitor-ip': '198.51.100.1',
    'x-pplcrm-edge-secret': 'guess',
  };
  const sent = async (headers: Record<string, string>, secret?: string): Promise<(string | null)[]> => {
    await visit(`${ORG}/d/spring`, { headers }, secret);
    const got = new Headers(backend.mock.calls[0]?.[1].headers);
    return [got.get('x-pplcrm-visitor-ip'), got.get('x-pplcrm-edge-secret')];
  };

  it('is the one Cloudflare saw, whatever the visitor claims, and carries the shared secret', async () => {
    expect(await sent(claimed, 'shared')).toEqual(['203.0.113.7', 'shared']);
  });

  it('is not sent without the shared secret, and what the visitor claims is removed', async () => {
    expect(await sent(claimed)).toEqual([null, null]);
  });

  it('is not sent when Cloudflare gives none, and what the visitor claims is removed', async () => {
    expect(await sent({ 'x-pplcrm-visitor-ip': '198.51.100.1', 'x-pplcrm-edge-secret': 'guess' }, 'shared')).toEqual([
      null,
      null,
    ]);
  });
});
