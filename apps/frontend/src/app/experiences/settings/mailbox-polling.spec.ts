import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../services/campaign-context.service';
import { ConfirmDialogService } from '../../services/shared-dialog.service';
import { GoogleSyncSettings } from './google-sync/google-sync-settings';
import { MsSyncSettings } from './ms-sync/ms-sync-settings';

const SYNCING = {
  connected: true,
  googleEmail: 'a@example.com',
  msEmail: 'a@example.com',
  syncedAt: null,
  syncing: true,
};
const ONE_MINUTE = 60_000;

/** Both pages ask for the state of a running sync every few seconds. That must end when the page is left. */
describe.each([
  { component: GoogleSyncSettings, router: 'googleSync' },
  { component: MsSyncSettings, router: 'msSync' },
])('$router status requests', ({ component, router }) => {
  const query = vi.fn();
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };

  beforeEach(() => {
    vi.useFakeTimers();
    query.mockReset();
    alerts.showSuccess.mockReset();
    TestBed.configureTestingModule({
      imports: [component],
      providers: [
        { provide: Router, useValue: {} },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: () => Promise.resolve(), activeCampaignId: () => '1', campaigns: () => [] },
        },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  function open() {
    const fixture = TestBed.createComponent<GoogleSyncSettings | MsSyncSettings>(component);
    Object.defineProperty(fixture.componentInstance, 'api', {
      value: { [router]: { getConnectionStatus: { query } } },
    });
    fixture.detectChanges(); // runs ngOnInit, once
    return fixture;
  }

  it('control: continue while the page is open, and end when it is left', async () => {
    query.mockResolvedValue(SYNCING);
    const fixture = open();
    await vi.advanceTimersByTimeAsync(ONE_MINUTE);
    const asked = query.mock.calls.length;
    expect(asked).toBeGreaterThan(1);
    fixture.destroy();
    await vi.advanceTimersByTimeAsync(ONE_MINUTE);
    expect(query).toHaveBeenCalledTimes(asked);
  });

  // P1:FE-5
  it('do not start when the page is left before the first answer', async () => {
    let answer: (status: unknown) => void = () => undefined;
    query.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue(SYNCING);
    const fixture = open();
    await vi.advanceTimersByTimeAsync(0);
    fixture.destroy();
    answer(SYNCING);
    await vi.advanceTimersByTimeAsync(ONE_MINUTE);
    expect(query).toHaveBeenCalledTimes(1);
  });

  // P1:FE-5
  it('say nothing on the next page when the last answer comes after the page is left', async () => {
    query.mockResolvedValueOnce(SYNCING);
    const fixture = open();
    await vi.advanceTimersByTimeAsync(0);
    let answer: (status: unknown) => void = () => undefined;
    query.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(4000);
    expect(query).toHaveBeenCalledTimes(2);
    fixture.destroy();
    answer({ ...SYNCING, syncing: false });
    await vi.advanceTimersByTimeAsync(ONE_MINUTE);
    expect(query).toHaveBeenCalledTimes(2);
    expect(alerts.showSuccess).not.toHaveBeenCalled();
  });
});
