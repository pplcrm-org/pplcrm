import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { stripeDisconnectBlockedMessage } from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Notice } from '@uxcommon/components/notice/notice';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';

import { DonationsService } from '../../../../services/api/donations-service';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { openPendingWindow } from '../../../../shared/pending-window';
import { DonationsSettingsState } from '../donations-settings.state';
import { getUserErrorMessage } from '../../../../services/api/user-message';

/**
 * The Stripe card of the donations settings page: the connection badge, where donations are
 * processed, the explanation and country picker shown before connecting, the prompt to finish an
 * unfinished onboarding, and the buttons to open the Stripe dashboard and to remove the connection.
 *
 * None of this is part of the page's Save: connecting, opening the dashboard and disconnecting
 * each make their own request.
 *
 * The connection status and the chosen country are in `DonationsSettingsState`, because the
 * page's first load fetches the status and picks the default country. This card reloads the
 * status through the same state after a disconnect.
 *
 * The host element is a block with no styling of its own, so it takes the place of the card as a
 * child of the page's `space-y-8` container and receives the same spacing the card had.
 */
@Component({
  selector: 'pc-donations-stripe-card',
  imports: [Icon, LoadFailed, LoadingBlock, Notice, RouterLink, StatusBadge],
  templateUrl: './donations-stripe-card.html',
  host: { class: 'block' },
})
export class DonationsStripeCardComponent {
  private readonly alerts = inject(AlertService);
  private readonly donationsSvc = inject(DonationsService);
  private readonly dialogs = inject(ConfirmDialogService);
  protected readonly state = inject(DonationsSettingsState);

  protected readonly stripeStatus = this.state.stripeStatus;
  protected readonly isConnectingStripe = signal(false);
  protected readonly isOpeningStripeDashboard = signal(false);
  protected readonly stripeConnectCountries = this.state.stripeConnectCountries;
  protected readonly stripeCountry = this.state.stripeCountry;

  // "Configured" reflects what is actually persisted: a connected account exists (mock mode
  // doesn't count).
  protected readonly stripeConfigured = computed(() => {
    const status = this.stripeStatus();
    return !!status?.connected && !status.isMockMode;
  });

  /** Start (or resume) Stripe-hosted Connect onboarding — redirect-and-return, like the mailbox
   * connects. Stripe brings the user back to this page with ?stripe_connected / ?stripe_refresh. */
  protected async connectStripe() {
    this.isConnectingStripe.set(true);
    try {
      const { url } = await this.donationsSvc.startStripeOnboarding(this.stripeCountry());
      window.location.href = url;
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t start the Stripe setup. Try again.'));
      this.isConnectingStripe.set(false);
    }
  }

  /** Open the campaign's Stripe Express dashboard (login links are single-use, so fetch fresh). */
  protected async openStripeDashboard() {
    const tab = openPendingWindow();
    this.isOpeningStripeDashboard.set(true);
    try {
      const { url } = await this.donationsSvc.createStripeLoginLink();
      tab.go(url);
    } catch (err) {
      tab.close();
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t open the Stripe dashboard. Try again.'));
    } finally {
      this.isOpeningStripeDashboard.set(false);
    }
  }

  /** Why the connection cannot be removed yet, shown beside the disabled button. */
  protected readonly disconnectBlocked = computed(() => {
    const gifts = this.stripeStatus()?.chargeableMonthlyGifts ?? 0;
    return this.stripeConfigured() && gifts > 0 ? stripeDisconnectBlockedMessage(gifts) : null;
  });

  /** Forget the Stripe connection. The campaign's Stripe account itself is theirs and is not
   * deleted. */
  protected async removeStripeConfig() {
    const confirmed = await this.dialogs.confirm({
      title: 'Remove Stripe connection?',
      message:
        'Donations will stop until you reconnect Stripe. Your Stripe account is not deleted. If you connect again later, the setup starts from the beginning.',
      confirmText: 'Remove connection',
      cancelText: 'Cancel',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await this.donationsSvc.disconnectStripe();
      // Out of date now, also when the new status cannot be read.
      this.state.stripeStatus.set(null);
      await this.state.loadStripeStatus();
      this.alerts.showSuccess('Stripe connection removed.');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t remove the Stripe connection. Try again.'));
    }
  }
}
