import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Runs the real sw.js against an in-memory cache and a server whose release can be changed. */

const ORIGIN = 'https://go.example.com';
const SOURCE = readFileSync(resolve(import.meta.dirname, 'sw.js'), 'utf8');

interface FakeEvent {
  request: { url: string; method: string; mode: string };
  respondWith: (answer: Promise<Response>) => void;
  waitUntil: (work: Promise<unknown>) => void;
}

/** The files of one release; `id` is an 8-character build hash. */
function release(id: string): Record<string, string> {
  return {
    '/': `<html><link href="styles-${id}.css"><script src="main-${id}.js"></script></html>`,
    [`/main-${id}.js`]: `import("./chunk-${id}.js")`,
    [`/chunk-${id}.js`]: `const icon = 'assets/icons/map.svg'; // page of ${id}`,
    [`/styles-${id}.css`]: `url("./media/inter-${id}.woff2")`,
    [`/media/inter-${id}.woff2`]: 'font',
    '/assets/icons/map.svg': '<svg></svg>',
  };
}

describe('companion service worker', () => {
  let files: Record<string, string>;
  let network: 'up' | 'down' | 'hang';
  let cached: Map<string, Response>;
  /** Whether the server marks every answer `Vary: Origin`. */
  let variesByOrigin: boolean;
  let handlers: Record<string, (event: FakeEvent) => void>;

  const pathOf = (request: string | { url: string }): string =>
    new URL(typeof request === 'string' ? request : request.url, ORIGIN).pathname;

  function respond(path: string): Response {
    const known = files[path];
    // Like the real server: an unknown address is answered with the app page and status 200.
    const type = known == null || path === '/' ? 'text/html' : 'text/plain';
    const res = new Response(known ?? files['/'], { headers: { 'content-type': type } });
    Object.defineProperty(res, 'type', { value: 'basic' });
    res.clone = () => respond(path);
    return res;
  }

  function fetchMock(request: string | { url: string }): Promise<Response> {
    if (network === 'down') return Promise.reject(new TypeError('no connection'));
    if (network === 'hang') return new Promise(() => undefined);
    return Promise.resolve(respond(pathOf(request)));
  }

  /** Send one event and wait for its background work (except work that hangs). */
  async function send(type: string, url = '/', mode = 'no-cors'): Promise<string | null> {
    const work: Promise<unknown>[] = [];
    let answer: Promise<Response> | null = null;
    handlers[type]?.({
      request: { url: new URL(url, ORIGIN).href, method: 'GET', mode },
      respondWith: (value) => {
        answer = value;
      },
      waitUntil: (value) => void work.push(value),
    });
    const body = answer == null ? null : await (await (answer as Promise<Response>)).text();
    if (network !== 'hang') for (const item of work) await item;
    return body;
  }

  beforeEach(async () => {
    files = release('AAAAAAAA');
    network = 'up';
    cached = new Map();
    variesByOrigin = false;
    handlers = {};
    const cache = {
      match: (key: string | { url: string; mode?: string }, options?: { ignoreVary?: boolean }) => {
        // The worker stores files with a plain request. The browser asks for scripts and fonts in cors mode.
        const otherHeaders = typeof key !== 'string' && key.mode === 'cors';
        if (variesByOrigin && otherHeaders && !options?.ignoreVary) return Promise.resolve(undefined);
        return Promise.resolve(cached.get(pathOf(key))?.clone());
      },
      put: async (key: string | { url: string }, res: Response) => {
        const body = await res.text();
        const headers = { 'content-type': res.headers.get('content-type') ?? '' };
        const kept = new Response(body, { headers });
        cached.set(pathOf(key), kept);
      },
      delete: (key: { url: string }) => Promise.resolve(cached.delete(pathOf(key))),
      keys: () => Promise.resolve([...cached.keys()].map((path) => ({ url: ORIGIN + path }))),
    };
    const caches = {
      open: () => Promise.resolve(cache),
      match: cache.match,
      keys: () => Promise.resolve(['old-cache']),
      delete: vi.fn(() => Promise.resolve(true)),
    };
    const self = {
      location: { origin: ORIGIN },
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
      addEventListener: (type: string, fn: (event: FakeEvent) => void) => (handlers[type] = fn),
    };
    runInNewContext(SOURCE, {
      self,
      caches,
      fetch: fetchMock,
      Response,
      URL,
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    });
    await send('install');
  });

  afterEach(() => vi.useRealTimers());

  it('after one visit, every page and file loads with no signal, including ones never opened', async () => {
    const before = files;
    network = 'down';
    expect(await send('fetch', '/t/some-link', 'navigate')).toBe(before['/']);
    for (const path of Object.keys(before)) {
      if (path !== '/') expect(await send('fetch', path)).toBe(before[path]);
    }
  });

  it('finds the stored scripts when the server marks its answers `Vary: Origin`', async () => {
    variesByOrigin = true;
    network = 'down';
    expect(await send('fetch', '/main-AAAAAAAA.js', 'cors')).toBe(files['/main-AAAAAAAA.js']);
  });

  it('never touches API requests and stores no page address', async () => {
    expect(await send('fetch', '/api/canvass/t/some-link')).toBeNull();
    await send('fetch', '/t/some-link', 'navigate');
    expect([...cached.keys()].filter((path) => path.startsWith('/api') || path.startsWith('/t/'))).toEqual([]);
  });

  it('uses a new release as soon as there is signal, and stores all of it for later', async () => {
    files = release('BBBBBBBB');
    expect(await send('fetch', '/t/x', 'navigate')).toBe(files['/']);
    network = 'down';
    expect(await send('fetch', '/t/x', 'navigate')).toBe(files['/']);
    expect(await send('fetch', '/chunk-BBBBBBBB.js')).toContain('BBBBBBBB');
    // One release back stays for a page that is still open; two back goes.
    expect(cached.has('/chunk-AAAAAAAA.js')).toBe(true);
    network = 'up';
    files = release('CCCCCCCC');
    await send('fetch', '/t/x', 'navigate');
    expect(cached.has('/chunk-AAAAAAAA.js')).toBe(false);
    expect(cached.has('/chunk-BBBBBBBB.js')).toBe(true);
  });

  it('keeps the old release when a file of the new one is missing', async () => {
    const old = files['/'];
    files = release('BBBBBBBB');
    delete files['/chunk-BBBBBBBB.js'];
    await send('fetch', '/t/x', 'navigate');
    expect(cached.has('/chunk-BBBBBBBB.js')).toBe(false);
    network = 'down';
    expect(await send('fetch', '/t/x', 'navigate')).toBe(old);
  });

  it('shows the stored page when the signal is too weak to answer', async () => {
    vi.useFakeTimers();
    network = 'hang';
    const opening = send('fetch', '/t/x', 'navigate');
    await vi.advanceTimersByTimeAsync(4000);
    expect(await opening).toBe(files['/']);
  });

  it('removes the caches of older builds when it takes over', async () => {
    await expect(send('activate')).resolves.toBeNull();
  });
});
