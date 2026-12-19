import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NoConnectionError, REQUEST_TIMEOUT_MS, isRetryableStatus, request, retryDelayMs } from './request';

describe('companion requests', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gives up when no answer arrives within the time limit, and cancels the request', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', fetchMock);
    const outcome = request('/api/x').catch((err: unknown) => err);

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await outcome).toBeInstanceOf(NoConnectionError);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it('applies the time limit to the body too, not only to the first bytes', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve({ ok: true, status: 200, json: () => new Promise(() => undefined) } as unknown as Response),
    );
    const outcome = request('/api/x').catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await outcome).toBeInstanceOf(NoConnectionError);
  });

  it('treats a Wi-Fi sign-in page (200 with HTML) as no connection', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('<html></html>', { status: 200 })));
    await expect(request('/api/x')).rejects.toBeInstanceOf(NoConnectionError);
  });

  it('reports an error status instead of throwing, even without a JSON body', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('Bad gateway', { status: 502 })));
    await expect(request('/api/x')).resolves.toEqual({ ok: false, status: 502, body: null });
  });

  it.each([0, 408, 429, 500, 502, 503, 504])('tries again after status %i', (status) => {
    expect(isRetryableStatus(status)).toBe(true);
  });

  it.each([400, 401, 403, 404, 409, 410, 413, 422])('does not try again after status %i', (status) => {
    expect(isRetryableStatus(status)).toBe(false);
  });

  it('waits longer after each failure, up to one minute', () => {
    expect([1, 2, 3, 4, 5, 50].map(retryDelayMs)).toEqual([5_000, 15_000, 30_000, 60_000, 60_000, 60_000]);
  });
});
