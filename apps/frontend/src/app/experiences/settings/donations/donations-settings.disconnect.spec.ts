import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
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
  async function render(chargeableMonthlyGifts: number): Promise<HTMLElement> {
    await TestBed.configureTestingModule({
      imports: [DonationsSettingsComponent],
      providers: [
        provideRouter([]),
        {
          provide: DonationsService,
          useValue: {
            getStripeConnectStatus: vi.fn().mockResolvedValue({
              connected: true,
              accountId: 'acct_1',
              detailsSubmitted: true,
              chargesEnabled: true,
              requirementsDue: [],
              chargeableMonthlyGifts,
              isMockMode: false,
            }),
            getDonationPeriods: vi.fn().mockResolvedValue([]),
            getResidencyContext: vi.fn().mockResolvedValue({ country: 'CA', residencyAcknowledged: true }),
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
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        {
          provide: CampaignContextService,
          useValue: {
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
            activeCampaign: () => null,
            activeCampaignId: () => null,
            campaigns: () => [],
          },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(DonationsSettingsComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance['state'].stripeStatus()).not.toBeNull());
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const disconnectButton = (page: HTMLElement): HTMLButtonElement | undefined =>
    Array.from(page.querySelectorAll('button')).find((b) => b.textContent?.includes('Remove connection'));

  it('is blocked, with the reason and a link to the gifts, while donors give monthly', async () => {
    const page = await render(2);
    expect(disconnectButton(page)?.disabled).toBe(true);
    const reason = page.querySelector('#stripe_disconnect_blocked');
    expect(reason?.textContent).toContain('Stripe cannot be disconnected yet.');
    expect(reason?.textContent).toContain('2 monthly gifts');
    expect(reason?.querySelector('a')?.getAttribute('href')).toBe('/donations/pledges');
  });

  it('is available when there are none', async () => {
    const page = await render(0);
    expect(disconnectButton(page)?.disabled).toBe(false);
    expect(page.querySelector('#stripe_disconnect_blocked')).toBeNull();
  });
});
