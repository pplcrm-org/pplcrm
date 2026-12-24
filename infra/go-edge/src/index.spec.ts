import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import worker from './index';

/** The volunteer app: its API calls go to the backend unchanged, everything else is a page file. */

const BACKEND = 'https://backend.example.com';
const APP = 'https://go.pplcrm.com';

const backend = vi.fn<(target: string, init: RequestInit) => Promise<Response>>();
const assets = vi.fn<(request: Request) => Promise<Response>>();

const visit = (path: string, init?: RequestInit): Promise<Response> =>
  worker.fetch(new Request(`${APP}${path}`, init), { ASSETS: { fetch: assets }, BACKEND_ORIGIN: BACKEND });

beforeEach(() => {
  backend.mockReset().mockImplementation(() => Promise.resolve(new Response('from the backend')));
  assets.mockReset().mockImplementation(() => Promise.resolve(new Response('page file')));
  vi.stubGlobal('fetch', backend);
});
afterEach(() => vi.unstubAllGlobals());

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
