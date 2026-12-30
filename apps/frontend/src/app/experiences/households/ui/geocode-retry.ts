import { Component, computed, inject, input, output, signal } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';

import { getUserErrorMessage } from '../../../services/api/user-message';
import type { RouterOutputs } from '../../../services/api/trpc-types';
import { HouseholdsService } from '../services/households-service';

/** The location status of a household after a lookup was queued, named as on the household record. */
export type GeocodeRetryResult = RouterOutputs['households']['retryGeocoding'];

/**
 * "Try again" beside an address whose lookup failed. Shows nothing for any other status, or to a
 * Viewer, who may not change households. The parent puts the returned status on screen.
 */
@Component({
  selector: 'pc-geocode-retry',
  template: `
    @if (visible()) {
      <button
        type="button"
        class="btn btn-outline btn-primary btn-xs whitespace-nowrap"
        [disabled]="sending()"
        (click)="retry()"
      >
        Try again
      </button>
    }
  `,
})
export class GeocodeRetry {
  private readonly households = inject(HouseholdsService);
  private readonly alerts = inject(AlertService);
  private readonly canWrite = inject(CAN_WRITE);

  public readonly householdId = input.required<string>();
  public readonly status = input<string | null | undefined>(null);
  public readonly queued = output<GeocodeRetryResult>();

  protected readonly sending = signal(false);
  protected readonly visible = computed(() => this.status() === 'failed' && this.canWrite());

  protected async retry(): Promise<void> {
    if (this.sending()) return;
    const id = this.householdId();
    this.sending.set(true);
    try {
      const result = await this.households.retryGeocoding(id);
      if (result.geocoding_status === 'skipped') {
        this.alerts.showWarn('Address lookups need Movement or the Campaign add-on.');
      } else if (result.geocoding_over_limit) {
        this.alerts.showSuccess('Your address lookups are used up for now. This address is looked up on a later day.');
      } else {
        this.alerts.showSuccess('Looking up the address again.');
      }
      // The page may show another household by now, which keeps its own status.
      if (this.householdId() === id) this.queued.emit(result);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t look up the address again. Try again in a minute.'));
    } finally {
      this.sending.set(false);
    }
  }
}
