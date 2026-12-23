import { signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { SettingsService } from './settings-service';

describe('SettingsService loading', () => {
  function create(query: ReturnType<typeof vi.fn>): SettingsService {
    const service = Object.create(SettingsService.prototype) as SettingsService;
    // Object.create skips field initializers, so the ones that loading uses are set here.
    Object.assign(service, {
      api: { settings: { getSnapshot: { query } } },
      snapshotSignal: signal({}),
      isPendingSignal: signal(false),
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
});
