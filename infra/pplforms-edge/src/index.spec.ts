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

const visit = (url: string, init?: RequestInit): Promise<Response> =>
  worker.fetch(new Request(url, init), { ASSETS: { fetch: assets }, BACKEND_ORIGIN: BACKEND });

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
afterEach(() => vi.unstubAllGlobals());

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

describe('where a request goes', () => {
  it('sends a donation page to the backend address that renders it', async () => {
    const res = await visit(`${ORG}/d/spring`);
    expect(call().url.href).toBe(`${BACKEND}/api/forms/d/spring?t=maple`);
    expect(await res.text()).toBe('from the backend');
    expect(assets).not.toHaveBeenCalled();
  });

  it.each(['/f/join', '/e/rally', '/v/shift', '/', '/donate', '/apifoo'])(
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
    ['/api/forms/spring', 'application/json'],
  ])('when the backend cannot be reached, %s answers 503 as %s without the cause', async (path, type) => {
    backend.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.4'));
    const res = await visit(`${ORG}${path}`);
    expect([res.status, res.headers.get('content-type'), res.headers.get('retry-after')]).toEqual([503, type, '30']);
    const body = await res.text();
    expect(body).toContain('temporarily unreachable');
    expect(body).not.toContain('10.0.0.4');
  });
});
