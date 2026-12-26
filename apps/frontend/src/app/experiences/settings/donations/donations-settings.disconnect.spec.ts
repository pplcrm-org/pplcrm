import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DonationReceiptsService } from '../../../services/api/donation-receipts-service';
import { DonationsService } from '../../../services/api/donations-service';
import { TokenService } from '../../../services/api/token-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { FilesService } from '../../files/services/files.service';
import { SettingsService } from '../services/settings-service';
import { DonationsSettingsComponent } from './donations-settings';

describe('DonationsSettings: disconnecting Stripe', () => {
  const connected = (chargeableMonthlyGifts: number) => ({
    connected: true,
    accountId: 'acct_1',
    detailsSubmitted: true,
    chargesEnabled: true,
    requirementsDue: [],
    chargeableMonthlyGifts,
    isMockMode: false,
  });

  const disconnectStripe = vi.fn();
  const confirm = vi.fn();
  const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
  beforeEach(() => vi.resetAllMocks());

  async function render(readStatus: () => Promise<unknown>): Promise<HTMLElement> {
    const getStripeConnectStatus = vi.fn(readStatus);
    const getResidencyContext = vi.fn().mockResolvedValue({ country: 'CA', residencyAcknowledged: true });
    await TestBed.configureTestingModule({
      imports: [DonationsSettingsComponent],
      providers: [
        provideRouter([]),
        {
          provide: DonationsService,
          useValue: {
            getStripeConnectStatus,
            disconnectStripe,
            getDonationPeriods: vi.fn().mockResolvedValue([]),
            getResidencyContext,
          },
        },
        {
          provide: SettingsService,
          useValue: {
            load: vi.fn().mockResolvedValue(undefined),
            getValue: (_key: string, fallback: unknown) => fallback,
            snapshotSignal: () => ({}),
          },
        },
        { provide: DonationReceiptsService, useValue: {} },
        { provide: FilesService, useValue: {} },
        { provide: TokenService, useValue: { getAuthToken: () => null } },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: AlertService, useValue: alerts },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: vi.fn().mockResolvedValue(undefined), activeCampaign: () => null },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(DonationsSettingsComponent);
    fixture.detectChanges();
    // The page reads the residency context last, after the Stripe status.
    await vi.waitFor(() => expect(getResidencyContext).toHaveBeenCalledOnce());
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const disconnectButton = (page: HTMLElement): HTMLButtonElement | undefined =>
    Array.from(page.querySelectorAll('button')).find((b) => b.textContent?.includes('Remove connection'));

  it('is blocked, with the reason and a link to the gifts, while donors give monthly', async () => {
    const page = await render(async () => connected(2));
    expect(disconnectButton(page)?.disabled).toBe(true);
    const reason = page.querySelector('#stripe_disconnect_blocked');
    expect(reason?.textContent).toContain('Stripe cannot be disconnected yet.');
    expect(reason?.textContent).toContain('2 monthly gifts');
    expect(reason?.querySelector('a')?.getAttribute('href')).toBe('/donations/pledges');
  });

  it('is available when there are none', async () => {
    const page = await render(async () => connected(0));
    expect(disconnectButton(page)?.disabled).toBe(false);
    expect(page.querySelector('#stripe_disconnect_blocked')).toBeNull();
  });

  it('is done only after the question, and claims nothing when the server refuses it', async () => {
    const page = await render(async () => connected(0));
    const press = async (): Promise<void> => {
      disconnectButton(page)?.click();
      await new Promise((resolve) => setTimeout(resolve));
    };
    confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    await press();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(disconnectStripe).not.toHaveBeenCalled();

    disconnectStripe.mockRejectedValueOnce(new Error('offline'));
    await press();
    expect(disconnectStripe).toHaveBeenCalledTimes(1);
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(alerts.showError).toHaveBeenCalledTimes(1);

    await press();
    expect(alerts.showSuccess).toHaveBeenCalledTimes(1);
  });

  it('is not offered while no account is connected', async () => {
    const page = await render(async () => ({ ...connected(0), connected: false, chargesEnabled: false }));
    expect(disconnectButton(page)).toBeUndefined();
    expect(page.querySelector('pc-donations-stripe-card')?.textContent).toContain('Not connected');
  });

  // KNOWN DEFECT TR-A7-3: a failed read of the Stripe status is shown as "Not connected", with the
  // offer to connect an account, although the workspace may have one.
  it.fails('does not say "Not connected" when the status could not be read', async () => {
    const page = await render(() => Promise.reject(new Error('The server did not answer.')));
    expect(page.querySelector('pc-donations-stripe-card')?.textContent).not.toContain('Not connected');
  });
});
