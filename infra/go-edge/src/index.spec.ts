import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import worker from './index';

/** The volunteer app: its API calls go to the backend unchanged, everything else is a page file. */

const BACKEND = 'https://backend.example.com';
const APP = 'https://go.pplcrm.com';

const backend = vi.fn<(target: string, init: RequestInit) => Promise<Response>>();
const assets = vi.fn<(request: Request) => Promise<Response>>();

const visit = (path: string, init?: RequestInit, secret?: string): Promise<Response> =>
  worker.fetch(new Request(`${APP}${path}`, init), {
    ASSETS: { fetch: assets },
    BACKEND_ORIGIN: BACKEND,
    EDGE_PROXY_SECRET: secret,
  });

beforeEach(() => {
  backend.mockReset().mockImplementation(() => Promise.resolve(new Response('from the backend')));
  assets.mockReset().mockImplementation(() => Promise.resolve(new Response('page file')));
  vi.stubGlobal('fetch', backend);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('passes an API call on with its address, body and device session', async () => {
  await visit('/api/canvass/turf/9/location?x=a%20b', {
    method: 'POST',
    body: '{"denied":true}',
    headers: { 'x-companion-session': 'device-1', 'x-forwarded-host': 'elsewhere.example' },
  });
  expect(backend).toHaveBeenCalledTimes(1);
  const [target, init] = backend.mock.calls[0] ?? ['', {}];
  const headers = new Headers(init.headers);
  expect(target).toBe(`${BACKEND}/api/canvass/turf/9/location?x=a%20b`);
  expect(init.method).toBe('POST');
  expect(init.redirect).toBe('manual');
  expect(await new Response(init.body).text()).toBe('{"denied":true}');
  expect(headers.get('x-companion-session')).toBe('device-1');
  expect(headers.get('x-forwarded-host')).toBe('go.pplcrm.com');
});

it.each(['/t/some-link-code', '/j/ABC123', '/a/some-link-code', '/canvass', '/apifoo'])(
  'serves %s from the page files, so a link code in it never reaches the backend this way',
  async (path) => {
    expect(await (await visit(path)).text()).toBe('page file');
    expect(backend).not.toHaveBeenCalled();
  },
);

it('passes on an error the backend answered', async () => {
  backend.mockResolvedValue(new Response('{"error":"Verify this device first."}', { status: 401 }));
  const res = await visit('/api/canvass/my-turfs');
  expect([res.status, await res.text()]).toEqual([401, '{"error":"Verify this device first."}']);
});

it('answers 503 without the cause when the backend cannot be reached', async () => {
  backend.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.4'));
  const res = await visit('/api/canvass/my-turfs');
  expect([res.status, res.headers.get('retry-after')]).toEqual([503, '30']);
  const body = await res.text();
  expect(JSON.parse(body)).toMatchObject({ status: 'unavailable' });
  expect(body).not.toContain('10.0.0.4');
});

it('gives up on a backend that never answers, after 30 seconds', async () => {
  const limit = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
  backend.mockImplementation(
    (_target, init) =>
      new Promise((_answer, fail) => init.signal?.addEventListener('abort', () => fail(new Error('too slow')))),
  );
  const answer = visit('/api/canvass/my-turfs');
  expect(timeout).toHaveBeenCalledWith(30_000);
  limit.abort();
  expect((await answer).status).toBe(503);
});

describe('the address the visitor came from', () => {
  const claimed = {
    'cf-connecting-ip': '203.0.113.7',
    'x-pplcrm-visitor-ip': '198.51.100.1',
    'x-pplcrm-edge-secret': 'guess',
  };
  const sent = async (headers: Record<string, string>, secret?: string): Promise<(string | null)[]> => {
    await visit('/api/canvass/my-turfs', { headers }, secret);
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
