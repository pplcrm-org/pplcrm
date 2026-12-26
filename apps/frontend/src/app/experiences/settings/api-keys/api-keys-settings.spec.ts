import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { ApiKeysSettingsComponent } from './api-keys-settings';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { SettingsService } from '../services/settings-service';

const KEY_ONE = { slot: 1, preview: 'ws_aaaa', createdAt: '2026-07-01T00:00:00.000Z', lastUsedAt: null };
const KEY_TWO = {
  slot: 2,
  preview: 'ws_bbbb',
  createdAt: '2026-07-20T00:00:00.000Z',
  lastUsedAt: '2026-07-26T09:00:00.000Z',
};

describe('ApiKeysSettingsComponent', () => {
  let component: ApiKeysSettingsComponent;
  let fixture: ComponentFixture<ApiKeysSettingsComponent>;
  // Hand-rolled test doubles. `any` needs no disable comment here: the root config turns
  // `no-explicit-any` off for **/*.spec.ts, and `nx lint frontend` does not even register the
  // rule — so naming it in a disable directive is itself the error.
  let mockSettingsSvc: any;
  let mockAlertSvc: any;
  let mockDialogSvc: any;

  async function build(keys: unknown[] = [], firstReadFails?: Error): Promise<void> {
    // Some tests rebuild with a different key set; TestBed refuses a second configure after a
    // component exists, so reset here rather than only in beforeEach.
    TestBed.resetTestingModule();
    mockSettingsSvc = {
      snapshotSignal: signal({}), // read by the date format
      listApiKeys: vi.fn().mockResolvedValue(keys),
      createApiKey: vi.fn().mockResolvedValue({ key: 'ws_secret_full_value', preview: 'ws_secr', slot: 1 }),
      revokeApiKey: vi.fn().mockResolvedValue(undefined),
    };
    if (firstReadFails) mockSettingsSvc.listApiKeys.mockRejectedValueOnce(firstReadFails);
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };
    mockDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };

    await TestBed.configureTestingModule({
      imports: [ApiKeysSettingsComponent],
      providers: [
        { provide: SettingsService, useValue: mockSettingsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ApiKeysSettingsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
  });

  /** The component's protected surface, reachable in a spec without loosening its real modifiers. */
  const api = (): any => component as any;

  /** What is on screen now. */
  function page(): string {
    fixture.detectChanges();
    return fixture.nativeElement.textContent;
  }

  it('loads existing keys on init', async () => {
    await build([KEY_ONE, KEY_TWO]);

    expect(mockSettingsSvc.listApiKeys).toHaveBeenCalledOnce();
    expect(api().keys()).toHaveLength(2);
  });

  it('allows a second key but not a third', async () => {
    await build([KEY_ONE]);
    expect(api().canCreate()).toBe(true);

    await build([KEY_ONE, KEY_TWO]);
    // Two is the whole rotation window; a third would be another live credential nobody watches.
    expect(api().canCreate()).toBe(false);
  });

  it('shows the raw key once after creating, and refreshes the list', async () => {
    await build([]);

    await api().onCreate();

    expect(page()).toContain('ws_secret_full_value');
    expect(mockSettingsSvc.listApiKeys).toHaveBeenCalledTimes(2); // init + post-create refresh
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('API key created');
  });

  it('does NOT toast its own error message when a call fails', async () => {
    await build([]);
    mockSettingsSvc.createApiKey.mockRejectedValue(new Error('API access requires the Grassroots plan'));

    await api().onCreate();

    // The tRPC error link already surfaced the server's message. A second showError here produced
    // two alerts for one failure — the exact regression this pins.
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    expect(api().creating()).toBe(false); // and the button is not left spinning
  });

  it('warns differently for a key in active service than for one never used', async () => {
    await build([KEY_ONE, KEY_TWO]);

    await api().onRevoke(KEY_TWO); // lastUsedAt set
    expect(mockDialogSvc.confirm.mock.calls[0][0].message).toMatch(/used recently/i);

    mockDialogSvc.confirm.mockClear();
    await api().onRevoke(KEY_ONE); // lastUsedAt null
    expect(mockDialogSvc.confirm.mock.calls[0][0].message).toMatch(/never been used/i);
  });

  it('revokes the chosen slot only after confirmation', async () => {
    await build([KEY_ONE, KEY_TWO]);
    mockDialogSvc.confirm.mockResolvedValue(false);

    await api().onRevoke(KEY_ONE);
    expect(mockSettingsSvc.revokeApiKey).not.toHaveBeenCalled();

    mockDialogSvc.confirm.mockResolvedValue(true);
    await api().onRevoke(KEY_ONE);
    expect(mockSettingsSvc.revokeApiKey).toHaveBeenCalledWith(1);
  });

  it('clears the displayed raw key on revoke so it cannot outlive the credential', async () => {
    await build([]);
    await api().onCreate();
    expect(page()).toContain('ws_secret_full_value');

    await api().onRevoke(KEY_ONE);
    expect(page()).not.toContain('ws_secret_full_value');
  });

  it('keeps a new key on screen when a different key is revoked', async () => {
    await build([KEY_TWO]);
    await api().onCreate(); // goes into slot 1

    await api().onRevoke(KEY_TWO);
    expect(page()).toContain('ws_secret_full_value');
  });

  it('keeps the first new key on screen when a second one is made', async () => {
    await build([]);
    await api().onCreate();
    mockSettingsSvc.createApiKey.mockResolvedValue({ key: 'ws_second_full_value', preview: 'ws_seco', slot: 2 });

    await api().onCreate();
    expect(page()).toContain('ws_secret_full_value');
    expect(page()).toContain('ws_second_full_value');
  });

  it('does not claim that there are no keys when they cannot be read, and reads them on Try again', async () => {
    await build([KEY_ONE], new Error('offline'));
    expect(page()).toContain('We couldn’t load your API keys.');
    expect(page()).not.toContain('No API keys yet');
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();

    const retry = [...fixture.nativeElement.querySelectorAll('button')].find(
      (button: HTMLButtonElement) => button.textContent?.trim() === 'Try again',
    );
    retry.click();
    await fixture.whenStable();
    expect(page()).toContain('ws_aaaa');
  });

  it('shows the new key even when the key list cannot be read afterwards', async () => {
    await build([]);
    mockSettingsSvc.listApiKeys.mockRejectedValue(new Error('offline'));

    await component['onCreate']();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('ws_secret_full_value');
  });
});
