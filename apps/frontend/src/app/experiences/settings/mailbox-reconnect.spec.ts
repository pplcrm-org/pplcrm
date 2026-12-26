import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../services/campaign-context.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { GoogleSyncSettings } from './google-sync/google-sync-settings';
import { MsSyncSettings } from './ms-sync/ms-sync-settings';

const STATUS = {
  configured: true,
  connected: true,
  googleEmail: 'office@example.com',
  lastSyncError: 'Reconnect required',
  msEmail: 'office@example.com',
  syncedAt: null,
  syncing: false,
};

describe.each([
  { component: GoogleSyncSettings, router: 'googleSync' },
  { component: MsSyncSettings, router: 'msSync' },
])('$router settings', ({ component, router }) => {
  async function render(readStatus: () => Promise<unknown>): Promise<string> {
    TestBed.configureTestingModule({
      imports: [component],
      providers: [
        { provide: Router, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: {} },
        {
          provide: CampaignContextService,
          useValue: {
            activeCampaignId: () => '1',
            campaigns: () => [],
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent<GoogleSyncSettings | MsSyncSettings>(component);
    (fixture.componentInstance as any).api = {
      [router]: { getConnectionStatus: { query: vi.fn(readStatus) } },
    };
    const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text()).not.toContain('Loading connection status');
    });
    return text();
  }

  it('offers Reconnect instead of Sync now when the mailbox must be reconnected', async () => {
    const text = await render(async () => ({ ...STATUS, needsReconnect: true }));
    expect(text).toContain('Reconnect this mailbox');
    expect(text).not.toContain('Sync now');
    expect(text).not.toContain('support');
  });

  it('keeps the normal connected view otherwise', async () => {
    const text = await render(async () => ({ ...STATUS, needsReconnect: false }));
    expect(text).toContain('Sync now');
    expect(text).not.toContain('Reconnect this mailbox');
  });

  it('offers to connect a mailbox when the campaign has none', async () => {
    const text = await render(async () => ({ ...STATUS, connected: false }));
    expect(text).toMatch(/account to automatically sync incoming/);
    expect(text).not.toContain('Sync now');
  });

  // KNOWN DEFECT TR-A7-2: a failed read of the status is shown as "no mailbox connected", with the
  // offer to connect one, although the campaign may have a mailbox.
  it.fails('does not offer to connect a mailbox when the status could not be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const text = await render(() => Promise.reject(new Error('The server did not answer.')));
    expect(text).not.toMatch(/account to automatically sync incoming/);
  });
});
