import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { createRequestGuard } from '@uxcommon/request-guard';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { CAN_WRITE } from '@uxcommon/write-access';
import { DELIVERY_REQUEST_STATUSES, DELIVERY_REQUEST_STATUS_LABELS } from '../../../../../../../libs/common/src';
import type { DeliveryRequestStatus } from '../../../../../../../libs/common/src';

import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { requestSourceLabel } from './request-source-label';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { RouterOutputs } from '../../../services/api/trpc-types';
import { DeliveriesRequestsService } from '../services/deliveries-requests-service';
import { DateFormatService } from '../../../shared/services/date-format.service';

export type YardSignRequest = NonNullable<RouterOutputs['deliveries']['getSignStatus']['request']>;
export type YardSignOpenElsewhere = NonNullable<RouterOutputs['deliveries']['getSignStatus']['open_in_other_campaign']>;

/**
 * The yard-sign standing control (Deliveries §14): one select that reads and flips the
 * household's delivery-request status in the ACTIVE campaign context. The truth stays in
 * `delivery_requests` — "None requested" = no row, and the route line is derived from the
 * active (pending) stop, never a stored flag. Embedded in the person Campaign standing card
 * and the household view; flipping to Delivered covers signs installed without the app.
 */
@Component({
  selector: 'pc-yard-sign-standing',
  imports: [LoadFailed, RouterLink],
  templateUrl: './yard-sign-standing.html',
  host: { class: 'block min-w-0' },
})
export class YardSignStanding {
  private readonly dates = inject(DateFormatService);
  /** False for a Viewer, who sees the values but may not change them. */
  protected readonly canWrite = inject(CAN_WRITE);
  /** The household the sign belongs to; null = person without an address (muted guidance state). */
  readonly householdId = input.required<string | null>();
  /** When set (person view), a request created here is attributed to this person as requester. */
  readonly personId = input<string | null>(null);
  /** Off when the host surface already titles the section (the household card's eyebrow). */
  readonly showLabel = input<boolean>(true);

  protected readonly context = inject(CampaignContextService);
  private readonly svc = inject(DeliveriesRequestsService);
  private readonly alerts = inject(AlertService);

  protected readonly statuses = DELIVERY_REQUEST_STATUSES;
  protected readonly labels = DELIVERY_REQUEST_STATUS_LABELS;

  private readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  protected readonly saving = signal(false);
  protected readonly request = signal<YardSignRequest | null>(null);
  /** Set when ANOTHER campaign holds the household's one open request — creating here can only 409. */
  protected readonly openElsewhere = signal<YardSignOpenElsewhere | null>(null);
  /**
   * Non-null when the last read failed. Without it the control rendered every failure — and
   * every plan-gate refusal below Movement — as the authoritative answer "None requested".
   */
  protected readonly loadError = signal<string | null>(null);

  protected readonly readonlyContext = this.context.isArchivedContext;
  /** No local open request to manage and another campaign holds the slot: the select is a dead end. */
  protected readonly blockedByOtherCampaign = computed(() => !this.request() && this.openElsewhere() !== null);

  /** "Requested by Jane · web form · Jun 12" — parts drop out honestly when absent. */
  protected readonly metaLine = computed(() => {
    const r = this.request();
    if (!r) return '';
    const parts: string[] = [];
    if (r.person_name) parts.push(`Requested by ${r.person_name}`);
    parts.push(this.sourceLabel(r.source));
    const date = this.formatDate(r.updated_at);
    if (date) parts.push(date);
    return parts.join(' · ');
  });

  /** Shared with the requests grid so the two surfaces cannot disagree on a source's name. */
  private readonly sourceLabel = requestSourceLabel;

  constructor() {
    effect(() => {
      const householdId = this.householdId();
      const campaignId = this.context.activeCampaignId();
      void untracked(() => this.load(householdId, campaignId));
    });
    // Degrade quietly if the context can't load — the control shows "None requested".
    this.context.ensureLoaded().catch(() => void 0);
  }

  protected async onStatusChange(event: Event): Promise<void> {
    const control = event.target as HTMLSelectElement;
    const value = control.value as DeliveryRequestStatus | '';
    const householdId = this.householdId();
    if (!value || !householdId) return;
    this.saving.set(true);
    try {
      const existing = this.request();
      if (existing) {
        await this.svc.setStatus([existing.id], value);
        this.alerts.showSuccess('Yard sign updated');
      } else {
        const created = await this.svc.add({
          household_id: householdId,
          person_id: this.personId(),
          campaign_id: this.context.activeCampaignId() ?? undefined,
        });
        if (value !== 'new') await this.svc.setStatus([created.id], value);
        this.alerts.showSuccess('Yard sign recorded');
      }
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t update the yard sign. Try again.'));
    } finally {
      this.saving.set(false);
      // Read the household again: another record may have been opened while the save was running.
      await this.load(this.householdId(), this.context.activeCampaignId());
      // After a save that failed, the bound value has not changed, so Angular does not write it to
      // the dropdown again and it would keep the refused choice.
      control.value = this.request()?.status ?? '';
    }
  }

  /** Retry after a failed read, without reloading the surrounding page. */
  protected retry(): void {
    void this.load(this.householdId(), this.context.activeCampaignId());
  }

  private readonly loadGuard = createRequestGuard();

  private async load(householdId: string | null, campaignId: string | null): Promise<void> {
    const isCurrent = this.loadGuard.begin();
    if (!householdId || !campaignId) {
      this.request.set(null);
      this.openElsewhere.set(null);
      this.loadError.set(null);
      return;
    }
    using _ = this._loading.begin();
    try {
      const res = await this.svc.getSignStatus(householdId, campaignId);
      if (!isCurrent()) return; // another household or campaign is shown now
      this.request.set(res.request);
      this.openElsewhere.set(res.open_in_other_campaign ?? null);
      this.loadError.set(null);
    } catch (err) {
      if (!isCurrent()) return;
      // Say the read failed instead of asserting "None requested", which is a claim about
      // the data that a failed read cannot support.
      this.request.set(null);
      this.openElsewhere.set(null);
      this.loadError.set(
        getUserErrorMessage(err, 'We couldn’t load the yard sign status. Refresh the page to try again.'),
      );
    }
  }

  private formatDate(value: Date | string | null): string {
    return this.dates.format(value, 'short');
  }
}
