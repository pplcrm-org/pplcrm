import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../env';
import {
  createCustomHostname,
  deleteCustomHostname,
  deleteCustomHostnameQuietly,
  DuplicateHostnameError,
  findCustomHostname,
  getCustomHostname,
  isCloudflareConfigured,
} from './cloudflare-custom-hostnames';

/** The calls to Cloudflare for SaaS that register, read and remove a customer's domain. */
describe('Cloudflare custom hostnames', () => {
  const saved = { token: env.cloudflareApiToken, zone: env.cloudflareZoneId };
  const fetchMock = vi.fn();
  const answer = (status: number, body: object): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const hostname = (extra: object = {}) => ({
    id: 'ch_1',
    hostname: 'www.example.org',
    status: 'pending',
    ssl: { status: 'pending_validation' },
    ...extra,
  });
  const lastCall = (): { url: string; init: RequestInit } => {
    const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
    return { url: String(url), init: init as RequestInit };
  };

  beforeEach(() => {
    env.cloudflareApiToken = 'not-a-real-token';
    env.cloudflareZoneId = 'zone123';
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    env.cloudflareApiToken = saved.token;
    env.cloudflareZoneId = saved.zone;
    vi.unstubAllGlobals();
  });

  it('is configured only with both the token and the zone', () => {
    expect(isCloudflareConfigured()).toBe(true);
    env.cloudflareZoneId = undefined;
    expect(isCloudflareConfigured()).toBe(false);
  });

  it('registers a host name with a certificate checked over HTTP, so the customer adds one record only', async () => {
    fetchMock.mockResolvedValue(answer(201, { success: true, result: hostname() }));
    expect(await createCustomHostname('www.example.org')).toEqual({
      id: 'ch_1',
      hostname: 'www.example.org',
      active: false,
      problem: null,
    });
    const { url, init } = lastCall();
    expect(url).toBe('https://api.cloudflare.com/client/v4/zones/zone123/custom_hostnames');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ hostname: 'www.example.org', ssl: { method: 'http', type: 'dv' } });
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer not-a-real-token');
  });

  it('is active only when both the host name and its certificate are', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, result: hostname({ status: 'active' }) }));
    expect((await getCustomHostname('ch_1'))?.active).toBe(false);
    fetchMock.mockResolvedValue(
      answer(200, { success: true, result: hostname({ status: 'active', ssl: { status: 'active' } }) }),
    );
    expect((await getCustomHostname('ch_1'))?.active).toBe(true);
  });

  it('passes on what Cloudflare says is wrong', async () => {
    fetchMock.mockResolvedValue(
      answer(200, { success: true, result: hostname({ verification_errors: ['No CNAME record was found.'] }) }),
    );
    expect((await getCustomHostname('ch_1'))?.problem).toBe('No CNAME record was found.');
  });

  it('answers null for a host name that Cloudflare no longer has', async () => {
    fetchMock.mockResolvedValue(answer(404, { success: false, errors: [{ code: 1436, message: 'not found' }] }));
    expect(await getCustomHostname('ch_gone')).toBeNull();
  });

  it('tells a host name that is already registered from any other refusal', async () => {
    fetchMock.mockResolvedValue(answer(409, { success: false, errors: [{ code: 1406, message: 'Duplicate' }] }));
    await expect(createCustomHostname('www.example.org')).rejects.toBeInstanceOf(DuplicateHostnameError);
    fetchMock.mockResolvedValue(answer(400, { success: false, errors: [{ code: 1411, message: 'Invalid' }] }));
    const refusal = createCustomHostname('www.example.org');
    await expect(refusal).rejects.toThrow();
    await expect(refusal).rejects.not.toBeInstanceOf(DuplicateHostnameError);
  });

  it('finds a host name by its name', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, result: [hostname()] }));
    expect(await findCustomHostname('www.example.org')).toMatchObject({ id: 'ch_1' });
    expect(lastCall().url).toContain('custom_hostnames?hostname=www.example.org');
    fetchMock.mockResolvedValue(answer(200, { success: true, result: [] }));
    expect(await findCustomHostname('www.example.org')).toBeNull();
  });

  it('removes a host name, and treats one that is already gone as removed', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, result: { id: 'ch_1' } }));
    await deleteCustomHostname('ch_1');
    expect(lastCall().init.method).toBe('DELETE');
    fetchMock.mockResolvedValue(answer(404, { success: false, errors: [] }));
    await expect(deleteCustomHostname('ch_1')).resolves.toBeUndefined();
  });

  it('the quiet removal never throws, and does nothing without an id or without Cloudflare', async () => {
    fetchMock.mockRejectedValue(new Error('network'));
    await expect(deleteCustomHostnameQuietly('ch_1', 'spec')).resolves.toBeUndefined();
    fetchMock.mockClear();
    await deleteCustomHostnameQuietly(null, 'spec');
    env.cloudflareApiToken = undefined;
    await deleteCustomHostnameQuietly('ch_1', 'spec');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
