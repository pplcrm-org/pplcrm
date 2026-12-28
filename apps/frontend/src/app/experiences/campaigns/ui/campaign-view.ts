import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormField, form } from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { Icon } from '@icons/icon';
import { Notice } from '@uxcommon/components/notice/notice';
import { Select } from '@uxcommon/components/select/select';
import { Toggle } from '@uxcommon/components/toggle/toggle';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf } from '@uxcommon/number-text';
import { createRequestGuard } from '@uxcommon/request-guard';

import {
  CHAMBER_LABELS,
  JURISDICTIONS,
  RECEIPT_REGIMES,
  isJurisdictionId,
  receiptRegimeHintForCampaign,
  regionsForCountry,
  seatLabelFor,
} from '../../../../../../../libs/common/src';
import type { CampaignReceiptRegimeHint, JurisdictionId } from '../../../../../../../libs/common/src';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { CampaignDetail, CampaignsService } from '../services/campaigns-service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { PcDayPipe } from '../../../shared/pipes/pc-day.pipe';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { HelpLink } from '@uxcommon/directives/help-link.directive';

/** How many scheduled newsletters the archive confirmation names before it only counts the rest. */
const MAX_NAMED_NEWSLETTERS = 5;

function newsletterCount(count: number): string {
  return countOf(count, 'scheduled newsletter');
}

/** Everything archiving stops, for the confirmation. The newsletters come first: mail that does not go out cannot wait. */
function archiveMessage(scheduled: readonly string[]): string {
  const paragraphs = [
    'Its public forms, donation pages and event registration pages close. Visitors see that they are closed. Monthly gifts that already exist continue.',
    'The campaign becomes read-only: its supporter data, consent and outreach history stay viewable, but nothing new can be recorded in it. Users assigned to it move back to the office context. Its open yard-sign requests are declined and its delivery outings are retired.',
    'You can unarchive it later. Its forms and pages then open again.',
  ];
  if (scheduled.length > 0) {
    paragraphs.push(
      'The newsletters stay drafts, also after you unarchive the campaign, until you schedule them again.',
    );
    const named = scheduled.slice(0, MAX_NAMED_NEWSLETTERS).map((name) => `• ${name}`);
    const rest = scheduled.length - named.length;
    if (rest > 0) named.push(`• and ${rest} more`);
    const heading = `${newsletterCount(scheduled.length)} will not be sent and will return to draft:`;
    paragraphs.unshift([heading, ...named].join('\n'));
  }
  return paragraphs.join('\n\n');
}

/**
 * Campaigns §15 — campaign detail. Elections can be archived (read-only history)
 * and unarchived; the office context is permanent and shows neither action.
 */
@Component({
  selector: 'pc-campaign-view',
  imports: [
    DetailItem,
    DetailLayout,
    FormField,
    Icon,
    Notice,
    PcDayPipe,
    RecordActivities,
    RecordColumns,
    HelpLink,
    RouterModule,
    Section,
    Select,
    StatusBadge,
    Toggle,
  ],
  templateUrl: './campaign-view.html',
})
export class CampaignViewComponent {
  readonly id = input.required<string>();

  private readonly alerts = inject(AlertService);
  private readonly campaignsSvc = inject(CampaignsService);
  private readonly context = inject(CampaignContextService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly dialogs = inject(ConfirmDialogService);

  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard();
  protected readonly campaign = signal<Record<string, unknown> | null>(null);

  // Full trail from the root down, matching /workspace/campaigns/:id segment for segment.
  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Workspace', route: '/workspace' },
    { label: 'Campaigns', route: '/workspace/campaigns' },
    { label: this.name() || 'Campaign' },
  ]);

  protected readonly name = computed(() => this.str('name'));
  protected readonly description = computed(() => this.str('description'));
  protected readonly notes = computed(() => this.str('notes'));
  protected readonly kind = computed(() => this.str('kind') || 'election');
  protected readonly status = computed(() => this.str('status') || 'active');
  protected readonly startdate = computed(() => this.str('startdate'));
  protected readonly enddate = computed(() => this.str('enddate'));
  protected readonly isOffice = computed(() => this.kind() === 'office');
  protected readonly isArchived = computed(() => this.status() === 'archived');
  protected readonly isCurrentContext = computed(() => this.context.activeCampaignId() === this.id());

  // ---------------------------------------------------------------------------------------------
  // The office this campaign contests. Everything below is read back in the jurisdiction's own
  // words, never in the stored identifiers: a campaign that recorded `ca_provincial` + `AB` reads
  // "Canada — provincial or territorial" and "Constituency", not "ca_provincial" and "seat_name".
  // ---------------------------------------------------------------------------------------------

  protected readonly jurisdiction = computed<JurisdictionId>(() => {
    const value = this.campaign()?.['jurisdiction'];
    return isJurisdictionId(value) ? value : 'other';
  });
  protected readonly spec = computed(() => JURISDICTIONS[this.jurisdiction()]);
  protected readonly officeRegion = computed(() => this.str('office_region') || null);
  protected readonly officeLocality = computed(() => this.str('office_locality'));
  protected readonly seatName = computed(() => this.str('seat_name'));
  protected readonly seatPosition = computed(() => this.str('seat_position'));
  protected readonly officeTitle = computed(() => this.str('office_title'));
  protected readonly isAtLarge = computed(() => this.str('seat_type') === 'at_large');

  /** "Alberta", "Ohio", or the stored code if this build does not know the name. */
  protected readonly regionName = computed(() => {
    const code = this.officeRegion();
    if (!code) return '';
    return regionsForCountry(this.spec().country).find((r) => r.code === code)?.name ?? code;
  });

  protected readonly chamberLabel = computed(() => {
    const chamber = this.str('chamber');
    if (chamber === 'upper' || chamber === 'lower') return CHAMBER_LABELS[chamber];
    return '';
  });

  /** This campaign's own word for a seat area: override, then regional exception, then default. */
  protected readonly seatWord = computed(() =>
    seatLabelFor(this.jurisdiction(), this.officeRegion(), this.str('seat_label_override') || null),
  );

  /** True once the campaign has said anything at all about the office it is contesting. */
  protected readonly hasOffice = computed(
    () => this.jurisdiction() !== 'other' || !!this.seatName() || !!this.officeTitle(),
  );

  /** Where the campaign runs, most specific first: "Toronto, Ontario". */
  protected readonly officePlace = computed(() =>
    [this.officeLocality(), this.regionName()].filter((part) => part.length > 0).join(', '),
  );

  /**
   * One plain sentence naming what is being contested. An at-large seat says so and names the area
   * it covers, because "at large" on its own tells a first-time reader nothing.
   */
  protected readonly officeSummary = computed(() => {
    const title = this.officeTitle();
    const seatWord = this.seatWord().toLowerCase();

    if (this.isAtLarge()) {
      const area = this.officeLocality() || this.regionName() || 'the whole area';
      const opening = title ? `${title}, elected at large across ${area}.` : `Elected at large across ${area}.`;
      return `${opening} There is no ${seatWord} for this seat.`;
    }

    const seat = this.seatName();
    if (!seat) {
      return title
        ? `${title}. The ${seatWord} it contests has not been recorded yet.`
        : `The ${seatWord} this campaign contests has not been recorded yet.`;
    }
    return title ? `${title} for the ${seatWord} of ${seat}.` : `Contesting the ${seatWord} of ${seat}.`;
  });

  /**
   * What the declared office can say about receipting. It is a hint shown beside a link to the
   * donation settings, and it never selects anything: which regime a workspace may issue under
   * depends on how the organization is registered, which the campaign record cannot know. For a US
   * campaign it explains that political contributions are not receipted at all.
   */
  protected readonly receiptHint = computed<CampaignReceiptRegimeHint | null>(() =>
    receiptRegimeHintForCampaign(this.jurisdiction(), this.officeRegion()),
  );

  /** The suggested regime's own display name, for the hint text. */
  protected readonly suggestedRegimeLabel = computed(() => {
    const hint = this.receiptHint();
    return hint?.kind === 'suggested' ? RECEIPT_REGIMES[hint.regime].label : '';
  });

  // Carry-over (§15): seed this campaign from a prior one.
  protected readonly carrySourceId = signal('');
  protected readonly carryCopySupport = signal(true);
  protected readonly carryCopySubscriptions = signal(false);
  protected readonly carrySourceField = form(this.carrySourceId);
  protected readonly carrySupportField = form(this.carryCopySupport);
  protected readonly carrySubscriptionsField = form(this.carryCopySubscriptions);
  protected readonly carryRunning = signal(false);
  protected readonly carrySources = computed(() => this.context.campaigns().filter((c) => c.id !== this.id()));

  constructor() {
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.load(currentId));
    });
  }

  protected editCampaign() {
    void this.router.navigate(['edit'], { relativeTo: this.route });
  }

  protected async workInThis(): Promise<void> {
    try {
      await this.context.setActive(this.id());
      this.alerts.showSuccess(`Now working in ${this.name()}`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t switch campaign. Try again.'));
    }
  }

  protected async runCarryOver(): Promise<void> {
    const sourceId = this.carrySourceId();
    if (!sourceId) return;
    // Taken before the question: another campaign can be open by the time it is answered.
    const targetId = this.id();
    const copySupport = this.carryCopySupport();
    const copySubscriptions = this.carryCopySubscriptions();
    if (copySubscriptions) {
      const confirmed = await this.dialogs.confirm({
        title: 'Copy email subscriptions?',
        message:
          'Consent collected by one campaign or the office does not automatically extend to another. Copying subscription lists across contexts is your compliance call. Confirm only if you are satisfied the consent carries over.',
        variant: 'danger',
        confirmText: 'I understand, copy subscriptions',
      });
      if (!confirmed) return;
    }
    this.carryRunning.set(true);
    try {
      const result = await this.campaignsSvc.carryOver({
        source_campaign_id: sourceId,
        target_campaign_id: targetId,
        copy_support: copySupport,
        copy_subscriptions: copySubscriptions,
      });
      const r = result as { support_copied?: number; subscriptions_copied?: number };
      this.alerts.showSuccess(
        `Carried over ${countOf(r.support_copied ?? 0, 'support level')} and ${countOf(r.subscriptions_copied ?? 0, 'subscription')}`,
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t carry over from that campaign. Try again.'));
    } finally {
      this.carryRunning.set(false);
    }
  }

  protected async archive(): Promise<void> {
    // The dialog opens only after the server has answered: a second click meanwhile would open it again.
    if (this._loading.active()) return;
    const id = this.id();
    const scheduled = await this.loadScheduledNewsletters(id);
    // Another campaign may have been opened while the server was asked.
    if (!scheduled || id !== this.id()) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Archive campaign',
      message: archiveMessage(scheduled),
      confirmText: 'Archive',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      const { newsletters_returned_to_draft: stopped } = await this.campaignsSvc.archive(id);
      await Promise.all([this.load(this.id()), this.refreshCampaignContext()]);
      this.alerts.showSuccess(
        stopped > 0 ? `Campaign archived. ${newsletterCount(stopped)} returned to draft.` : 'Campaign archived',
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t archive the campaign. Try again.'));
    }
  }

  /** The scheduled newsletters that archiving would stop, or null, after an error message, when it is not known. */
  private async loadScheduledNewsletters(id: string): Promise<readonly string[] | null> {
    using _ = this._loading.begin();
    try {
      return (await this.campaignsSvc.getArchivePreview(id)).scheduled_newsletters;
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t check what archiving would stop. Try again.'));
      return null;
    }
  }

  protected async unarchive(): Promise<void> {
    using _ = this._loading.begin();
    try {
      await this.campaignsSvc.unarchive(this.id());
      await Promise.all([this.load(this.id()), this.refreshCampaignContext()]);
      this.alerts.showSuccess('Campaign unarchived');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t unarchive the campaign. Try again.'));
    }
  }

  /**
   * Read the campaign list again for the switcher and the labels. The change is already stored by then,
   * so a failure must not be reported as a refused change; the app-wide error message reports it.
   */
  private async refreshCampaignContext(): Promise<void> {
    try {
      await this.context.refresh();
    } catch {
      // Reported by the app-wide error message; see above.
    }
  }

  protected async load(id: string): Promise<void> {
    const isCurrent = this._requestGuard.begin();
    using _ = this._loading.begin();
    try {
      const data: CampaignDetail = await this.campaignsSvc.getById(id);
      if (!isCurrent()) return;
      this.campaign.set((data ?? null) as Record<string, unknown> | null);
    } catch (err) {
      if (!isCurrent()) return;
      const missing = getServerErrorCode(err) === 'NOT_FOUND';
      // The page then says that there is no such campaign, which trying again would not change.
      if (!missing) this._loading.fail(loadFailureReason(err));
      // Another campaign must not stand under this address. The same one stays when a refresh fails.
      if (missing || this.str('id') !== id) this.campaign.set(null);
      else this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh the campaign. Try again.'));
    }
  }

  private str(key: string): string {
    const value = this.campaign()?.[key];
    return typeof value === 'string' ? value : '';
  }
}
