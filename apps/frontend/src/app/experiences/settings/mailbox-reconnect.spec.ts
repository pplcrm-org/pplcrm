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
  async function render(needsReconnect: boolean): Promise<string> {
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
      [router]: { getConnectionStatus: { query: vi.fn().mockResolvedValue({ ...STATUS, needsReconnect }) } },
    };
    const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text()).not.toContain('Loading connection status');
    });
    return text();
  }

  it('offers Reconnect instead of Sync now when the mailbox must be reconnected', async () => {
    const text = await render(true);
    expect(text).toContain('Reconnect this mailbox');
    expect(text).not.toContain('Sync now');
    expect(text).not.toContain('support');
  });

  it('keeps the normal connected view otherwise', async () => {
    const text = await render(false);
    expect(text).toContain('Sync now');
    expect(text).not.toContain('Reconnect this mailbox');
  });
});
