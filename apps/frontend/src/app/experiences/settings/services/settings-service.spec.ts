import { signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { SettingsService } from './settings-service';

describe('SettingsService loading', () => {
  function create(query: ReturnType<typeof vi.fn>, mutate?: ReturnType<typeof vi.fn>): SettingsService {
    const service = Object.create(SettingsService.prototype) as SettingsService;
    // Object.create skips field initializers, so the ones that loading uses are set here.
    Object.assign(service, {
      api: { settings: { getSnapshot: { query }, upsert: { mutate } } },
      snapshotSignal: signal({}),
      isPendingSignal: signal(false),
      requestsStarted: 0,
      newestAnswer: 0,
    });
    return service;
  }

  // frontend2-3: the shell asks for the settings, and so does the page that opens inside it.
  it('sends one request when two places ask at the same time', async () => {
    const query = vi.fn().mockResolvedValue({ 'organization.currency': 'GBP' });
    const service = create(query);

    const [, forPage] = await Promise.all([service.loadOptional(), service.load()]);

    expect(query).toHaveBeenCalledTimes(1);
    expect(forPage).toEqual({ 'organization.currency': 'GBP' });
    expect(service.pending()).toBe(false);
    await service.load();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('asks again for a page that needs the settings when the optional request failed', async () => {
    const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const query = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ a: 1 });
    const service = create(query);

    const [, forPage] = await Promise.all([service.loadOptional(), service.load()]);

    expect(forPage).toEqual({ a: 1 });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]?.[1]).toEqual({ context: undefined });
    reported.mockRestore();
  });

  it('asks again when a fresh copy is wanted', async () => {
    const query = vi.fn().mockResolvedValue({ a: 1 });
    const service = create(query);
    await Promise.all([service.load(), service.load(true)]);
    expect(query).toHaveBeenCalledTimes(2);
  });

  // F1:ADM-19: a page that opens must not show what this browser read hours ago.
  it('refresh reads again, but joins a read that is already under way', async () => {
    const query = vi.fn().mockResolvedValueOnce({ a: 1 }).mockResolvedValue({ a: 2 });
    const service = create(query);

    const [, opened] = await Promise.all([service.loadOptional(), service.refresh()]);
    expect(opened).toEqual({ a: 1 });
    expect(query).toHaveBeenCalledTimes(1);

    expect(await service.refresh()).toEqual({ a: 2 });
    expect(service.snapshot()).toEqual({ a: 2 });
  });

  it('refresh asks for itself when the read it joined fails', async () => {
    const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const query = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ a: 1 });
    const service = create(query);
    const [, opened] = await Promise.all([service.loadOptional(), service.refresh()]);
    expect(opened).toEqual({ a: 1 });
    reported.mockRestore();
  });

  it('leaves the message about a refused save to the page, so that it is shown once', async () => {
    const mutate = vi.fn().mockResolvedValue({});
    await create(vi.fn(), mutate).upsert([{ key: 'organization.currency', value: 'USD' }]);
    expect(mutate.mock.calls[0]?.[1]).toEqual({ context: { skipErrorHandler: true } });
  });

  // F1:ADM-19: more reads mean that one can be under way while a save is answered.
  it('does not let a read that began before a save put the old value back', async () => {
    let answer: (stored: unknown) => void = () => undefined;
    const query = vi.fn().mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const service = create(query, vi.fn().mockResolvedValue({ a: 'saved' }));

    const reading = service.refresh();
    await service.upsert([{ key: 'a', value: 'saved' }]);
    answer({ a: 'old' });

    expect(await reading).toEqual({ a: 'saved' });
    expect(service.snapshot()).toEqual({ a: 'saved' });
  });

  it.each([
    ['addVerifiedDomain', ['a.org', 'links'], { domain: 'a.org', linkSubdomain: 'links' }],
    ['setLinkSubdomain', ['a.org', 'links'], { domain: 'a.org', subdomain: 'links' }],
    ['verifyVerifiedDomain', ['a.org'], { domain: 'a.org' }],
    ['deleteVerifiedDomain', ['a.org'], { domain: 'a.org' }],
  ] as const)('%s shows the domains that the server answered with, and leaves the rest', async (name, args, sent) => {
    const service = create(vi.fn().mockResolvedValue({ other: 1, 'communications.verified_domains': [] }));
    await service.load();
    const mutate = vi.fn().mockResolvedValue([{ domain: 'b.org' }]);
    Object.assign(service['api'].settings, { [name]: { mutate } });
    await (service[name] as (...values: readonly string[]) => Promise<unknown>).apply(service, [...args]);
    expect(mutate.mock.calls).toEqual([[sent]]);
    expect(service.snapshot()).toEqual({ other: 1, 'communications.verified_domains': [{ domain: 'b.org' }] });
  });
});
