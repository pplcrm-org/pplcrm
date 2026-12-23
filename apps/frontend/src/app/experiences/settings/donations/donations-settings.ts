import { Component, OnInit, computed, inject } from '@angular/core';
import { Icon } from '@icons/icon';

import { TokenService } from '../../../services/api/token-service';
import { DonationsSettingsState } from './donations-settings.state';
import { DonationsPeriodsCardComponent } from './parts/donations-periods-card';
import { DonationsReceiptsCardComponent } from './parts/donations-receipts-card';
import { DonationsResidencyCardComponent } from './parts/donations-residency-card';
import { DonationsStripeCardComponent } from './parts/donations-stripe-card';
import { DonationsTiersCardComponent } from './parts/donations-tiers-card';

export type {
  DonationPeriod,
  ProcessingNotice,
  ResidencyContext,
  StripeConnectStatus,
  TaxCreditTier,
} from './donations-settings.model';

/**
 * Workspace settings → Donations.
 *
 * This component is the shell around five card components (`parts/`): Stripe, donation limit
 * periods, residency restrictions, tax credit tiers and donation receipts. It keeps what belongs to
 * the page as a whole: the compliance notice, the "Donations are paused" banner, and the footer
 * with the one Reset and the one Save.
 *
 * The settings values, the first load, `reset()` and `save()` are in `DonationsSettingsState`, which
 * this component provides so that the page and its cards share one instance.
 */
@Component({
  selector: 'pc-donations-settings',
  imports: [
    Icon,
    DonationsPeriodsCardComponent,
    DonationsReceiptsCardComponent,
    DonationsResidencyCardComponent,
    DonationsStripeCardComponent,
    DonationsTiersCardComponent,
  ],
  providers: [DonationsSettingsState],
  templateUrl: './donations-settings.html',
})
export class DonationsSettingsComponent implements OnInit {
  private readonly tokenSvc = inject(TokenService);
  private readonly state = inject(DonationsSettingsState);

  /** False until the residency card's confirm control has been used; the paused banner shows meanwhile. */
  protected readonly residencyAcknowledged = this.state.residencyAcknowledged;

  protected readonly isSaving = this.state.isSaving;

  protected readonly tenantId = computed(() => {
    const token = this.tokenSvc.getAuthToken();
    if (!token) return '';
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(atob(parts[1]!));
        return String(payload.tenant_id || '');
      }
    } catch (e) {
      console.error('Failed to parse auth token payload', e);
    }
    return '';
  });

  ngOnInit(): void {
    void this.state.loadOnInit();
  }

  /** The browser would resolve the link's `#` address against `<base href="/">` and leave this page. */
  protected showResidencyCard(event: Event): void {
    event.preventDefault();
    const card = document.getElementById('residency-restrictions-card');
    card?.focus({ preventScroll: true });
    card?.scrollIntoView();
  }

  protected reset(): void {
    this.state.reset();
  }

  /** Read by the settings page before it lets the user leave. */
  public hasUnsavedChanges(): boolean {
    return this.state.hasUnsavedChanges();
  }

  public discardChanges(): void {
    this.state.discardChanges();
  }

  protected save(): Promise<void> {
    return this.state.save();
  }
}
