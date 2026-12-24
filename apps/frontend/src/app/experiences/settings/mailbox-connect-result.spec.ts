import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../services/campaign-context.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { GoogleSyncSettings } from './google-sync/google-sync-settings';
import { MsSyncSettings } from './ms-sync/ms-sync-settings';

const REFUSED = 'sign-in was cancelled, or access was not granted';

/**
 * The sign-in callback adds its result to the address the user started from. That address can still hold
 * the result of an earlier sign-in (G4-3).
 */
describe.each([
  { component: GoogleSyncSettings, router: 'googleSync', prefix: 'google' },
  { component: MsSyncSettings, router: 'msSync', prefix: 'ms' },
])('$router: result of a mailbox sign-in', ({ component, router, prefix }) => {
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const getAuthUrl = vi.fn();

  beforeEach(() => vi.resetAllMocks());

  async function open(params: Record<string, string>) {
    TestBed.configureTestingModule({
      imports: [component],
      providers: [
        { provide: Router, useValue: {} },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(params) } } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: () => Promise.resolve(), activeCampaignId: () => '1', campaigns: () => [] },
        },
      ],
    });
    const fixture = TestBed.createComponent<GoogleSyncSettings | MsSyncSettings>(component);
    const getConnectionStatus = { query: () => Promise.resolve({ configured: true, connected: false }) };
    Object.assign(fixture.componentInstance, {
      api: { [router]: { getConnectionStatus, getAuthUrl: { query: getAuthUrl } } },
    });
    const page: HTMLElement = fixture.nativeElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.textContent).not.toContain('Loading connection status');
    });
    return page;
  }

  it('control: a success is announced', async () => {
    const page = await open({ [`${prefix}_connected`]: '1' });
    expect(alerts.showSuccess).toHaveBeenCalledTimes(1);
    expect(page.textContent).not.toContain(REFUSED);
  });

  it('control: a refusal is shown as an error', async () => {
    const page = await open({ [`${prefix}_error`]: 'access_denied' });
    expect(page.textContent).toContain(REFUSED);
    expect(alerts.showSuccess).not.toHaveBeenCalled();
  });

  it('a refusal is shown as an error also when an earlier sign-in succeeded', async () => {
    const page = await open({ [`${prefix}_connected`]: '1', [`${prefix}_error`]: 'access_denied' });
    expect(page.textContent).toContain(REFUSED);
    expect(alerts.showSuccess).not.toHaveBeenCalled();
  });

  it('a sign-in starts from the address without the result of an earlier one', async () => {
    const before = window.location.href;
    window.history.replaceState(
      null,
      '',
      '/workspace/email-sync?campaign=2&google_connected=1&ms_error=access_denied&ms_connected=1&google_error=x',
    );
    try {
      getAuthUrl.mockRejectedValue(new Error('stop before leaving the page'));
      const page = await open({});
      page.querySelector<HTMLButtonElement>('button.btn-primary')?.click();
      await vi.waitFor(() =>
        expect(getAuthUrl).toHaveBeenCalledWith({ campaignId: '1', returnTo: '/workspace/email-sync?campaign=2' }),
      );
    } finally {
      window.history.replaceState(null, '', before);
    }
  });
});
