import { afterEach, describe, expect, it, vi } from 'vitest';

import { SendGridWhitelabelService } from './sendgrid-whitelabel.service';

const KEY = `SG.${'k'.repeat(30)}`;

/**
 * mail2-2: when a call with a real key failed, the service returned simulated records with a random
 * id. pplCRM saved them, and the domain could never be verified.
 */
describe('SendGridWhitelabelService when SendGrid refuses', () => {
  const service = new SendGridWhitelabelService();

  afterEach(() => vi.unstubAllGlobals());

  const calls = [
    ['createDomainAuthentication', (key?: string) => service.createDomainAuthentication('vote-jane.org', key)],
    ['createLinkBranding', (key?: string) => service.createLinkBranding('vote-jane.org', key)],
  ] as const;

  it.each(calls)('%s fails with a message for the user and without SendGrid’s own text', async (_name, call) => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response('internal detail', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);

    const error = await call(KEY).then(
      () => null,
      (err: unknown) => err,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('Nothing was saved');
    expect((error as Error).message).not.toContain('internal detail');
  });

  it.each(calls)('%s still gives simulated records when there is no key', async (_name, call) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect(await call()).toMatchObject({ id: expect.any(Number), domain: 'vote-jane.org' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
