import type { WritableSignal } from '@angular/core';
import { Component, computed, effect, inject, input, linkedSignal, output, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createRequestGuard } from '@uxcommon/request-guard';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import {
  ORG_MODE_IS_ELECTORAL,
  SUPPORT_LEVELS,
  SUPPORT_LEVEL_LABELS,
  VOTING_STATUSES,
  VOTING_STATUS_LABELS,
  VOLUNTEER_STATUSES,
  VOLUNTEER_STATUS_LABELS,
  STAFF_STATUSES,
  STAFF_STATUS_LABELS,
  isPrivilegedRole,
} from '../../../../../../../libs/common/src';
import { AuthService } from '../../../auth/auth-service';
import type { SupportLevel, VotingStatus, VolunteerStatus, StaffStatus } from '../../../../../../../libs/common/src';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { OrgModeService } from '../../../services/org-mode.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { YardSignStanding } from '../../deliveries/ui/yard-sign-standing';
import {
  CampaignsService,
  PersonCampaignFact,
  PersonSubscriptionsPayload,
} from '../../campaigns/services/campaigns-service';
import { PersonsService } from '../services/persons-service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { Notice } from '@uxcommon/components/notice/notice';
import { StatusBadge, type PcStatusType } from '@uxcommon/components/status-badge/status-badge';
import { supportDotClass } from './support-level-tone';

/**
 * Standing card (Campaigns §15): this person's support level and voting status in the ACTIVE
 * context, their history across every campaign, their volunteer/staff standing, email consent,
 * and the global do-not-contact override. Unknown = no stored value, on purpose.
 *
 * Half of it is electoral and half of it is universal, which is why the card gates BLOCKS rather
 * than gating itself. A church and a charity have no support level and no voting status — but
 * they very much have volunteers, and email consent is the most load-bearing control on the page.
 * Hiding the whole card for them would take the unsubscribe button with it.
 */
/** A change to a person's own standing that has been saved. */
export interface SavedStanding {
  personId: string;
  change: {
    do_not_contact?: boolean;
    volunteer_status?: VolunteerStatus | null;
    staff_status?: StaffStatus | null;
    senior?: boolean | null;
  };
}

@Component({
  selector: 'pc-person-campaign-facts',
  imports: [StatusBadge, Notice, CanWriteDirective, RouterLink, YardSignStanding, PcDatePipe],
  templateUrl: './person-campaign-facts.html',
})
export class PersonCampaignFacts {
  /** False for a Viewer, who sees the values but may not change them. */
  protected readonly canWrite = inject(CAN_WRITE);
  readonly personId = input.required<string>();
  readonly dncFlag = input<boolean>(false);
  /** Seed values for the global volunteer/staff status selects (§15). */
  readonly volunteerStatus = input<string | null>(null);
  readonly staffStatus = input<string | null>(null);
  /**
   * Facts a canvasser can record at a door (§13). Both live here rather than on the edit
   * form because both are standing rather than contact detail — and `deceased_at` in
   * particular belongs next to do-not-contact, which it sets.
   *
   * These two and the household are required: a page that left them out showed a deceased person
   * as living, and offered to record the death again with today's date.
   */
  readonly deceasedAt = input.required<Date | string | null>();
  readonly senior = input.required<boolean | null>();
  /** The person's household (null = no address) — drives the yard-sign standing control. */
  readonly householdId = input.required<string | null>();

  protected readonly context = inject(CampaignContextService);
  private readonly orgMode = inject(OrgModeService);
  private readonly auth = inject(AuthService);

  /** Campaign pages live under role-guarded /workspace — Editors/Viewers get plain text instead
   *  of a link that silently bounces to the dashboard (REVIEW7 D5). */
  protected readonly canOpenCampaign = computed(() => isPrivilegedRole(this.auth.getUserSignal()()?.role));

  /**
   * Support level, voting status and the cross-campaign history only mean something to an
   * organization that runs elections. Keyed on the org TYPE rather than a module toggle: whether
   * you canvass for votes is not a preference you flip.
   */
  protected readonly isElectoral = computed<boolean>(() => ORG_MODE_IS_ELECTORAL[this.orgMode.mode()]);

  /**
   * Yard signs are the Deliveries feature surfaced on a person, so they follow that module rather
   * than the org type — a congregation that turns Drop-offs on to run meal boxes gets the control
   * back, which is the whole point of modes setting defaults instead of hard limits.
   */
  protected readonly showYardSign = computed<boolean>(() => this.orgMode.isEnabled('deliveries'));
  private readonly campaignsSvc = inject(CampaignsService);
  private readonly personsSvc = inject(PersonsService);
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);

  protected readonly supportDot = computed(() => supportDotClass(this.activeFact()?.support_level));
  protected readonly supportLevels = SUPPORT_LEVELS;
  protected readonly supportLabels = SUPPORT_LEVEL_LABELS;
  protected readonly votingStatuses = VOTING_STATUSES;
  protected readonly votingLabels = VOTING_STATUS_LABELS;
  protected readonly volunteerStatuses = VOLUNTEER_STATUSES;
  protected readonly volunteerLabels = VOLUNTEER_STATUS_LABELS;
  protected readonly staffStatuses = STAFF_STATUSES;
  protected readonly staffLabels = STAFF_STATUS_LABELS;

  /** A do-not-contact, volunteer, staff or age change reached the server. The page updates its own copy. */
  public readonly standingSaved = output<SavedStanding>();

  private readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  protected readonly saving = signal(false);
  protected readonly facts = signal<PersonCampaignFact[]>([]);

  // These five signals take the stored value until the user changes it here. Each also follows
  // personId(): moving to a person whose stored value is the same does not change the input, and a
  // choice just saved for the first person would stay on the card.
  protected readonly doNotContact = linkedSignal({
    source: () => ({ personId: this.personId(), stored: this.dncFlag() }),
    computation: ({ stored }) => stored,
  });
  /** Global volunteer/staff standing ('' = not one). Seeded from the person row. */
  protected readonly volunteerSel = linkedSignal({
    source: () => ({ personId: this.personId(), stored: this.volunteerStatus() }),
    computation: ({ stored }) => stored ?? '',
  });
  protected readonly staffSel = linkedSignal({
    source: () => ({ personId: this.personId(), stored: this.staffStatus() }),
    computation: ({ stored }) => stored ?? '',
  });
  protected readonly deceased = linkedSignal({
    source: () => ({ personId: this.personId(), stored: this.deceasedAt() }),
    computation: ({ stored }) => stored != null,
  });
  /** '' = never asked, 'true' = 65+, 'false' = under 65. Three states, three values. */
  protected readonly seniorSel = linkedSignal({
    source: () => ({ personId: this.personId(), stored: this.senior() }),
    // '' is "never asked", which is a different answer from "no" — see the migration.
    computation: ({ stored }) => (stored == null ? '' : String(stored)),
  });
  protected readonly consent = signal<PersonSubscriptionsPayload | null>(null);
  /**
   * True when the last load threw. Everything on this card is read in one call, so a failure left
   * the selects reading "Unknown" and the send state reading "No email address" — statements about
   * the person that nothing had actually been read to support.
   */
  protected readonly loadFailed = signal(false);

  protected readonly activeCampaign = this.context.activeCampaign;
  protected readonly readonlyContext = this.context.isArchivedContext;

  /** The fact row for the active context (undefined = everything Unknown). */
  protected readonly activeFact = computed(() => {
    const id = this.context.activeCampaignId();
    return id ? this.facts().find((f) => String(f.campaign_id) === id) : undefined;
  });

  /** History rows for campaigns other than the active one. */
  protected readonly otherFacts = computed(() => {
    const id = this.context.activeCampaignId();
    return this.facts().filter((f) => String(f.campaign_id) !== id);
  });

  /** Subscription row for the active context (undefined = never asked). */
  protected readonly activeSubscription = computed(() => {
    const id = this.context.activeCampaignId();
    return id ? this.consent()?.subscriptions.find((s) => String(s.campaign_id) === id) : undefined;
  });

  protected readonly hasEmail = computed(() => !!this.consent()?.email);
  protected readonly suppressed = computed(() => (this.consent()?.suppressions.length ?? 0) > 0);

  /**
   * When the person unsubscribed from all email of the organization, or null. It outweighs the status in
   * every campaign, and only the person can end it.
   */
  protected readonly optedOutAt = computed(() => this.consent()?.opted_out_at ?? null);

  /**
   * One honest, derived sendability state for the active context (§15):
   * not unsubscribed from all email ∧ subscribed in this campaign ∧ address healthy ∧ not DNC(email).
   */
  protected readonly sendState = computed<{ label: string; type: PcStatusType }>(() => {
    if (this.loadFailed()) return { label: 'Could not be loaded', type: 'warning' };
    if (!this.hasEmail()) return { label: 'No email address', type: 'ghost' };
    if (this.doNotContact()) return { label: 'Do not contact', type: 'warning' };
    if (this.optedOutAt()) return { label: 'Unsubscribed from all email', type: 'warning' };
    const sub = this.activeSubscription();
    if (!sub) return { label: 'Never asked', type: 'ghost' };
    if (sub.status === 'pending') return { label: 'Awaiting opt-in confirmation', type: 'ghost' };
    if (sub.status === 'unsubscribed') return { label: 'Unsubscribed', type: 'warning' };
    if (this.suppressed()) return { label: 'Subscribed, address bouncing', type: 'warning' };
    return { label: 'Subscribed', type: 'success' };
  });

  constructor() {
    effect(() => {
      const personId = this.personId();
      void untracked(() => this.load(personId));
    });
  }

  protected supportBadgeType(level: string | null): PcStatusType {
    switch (level) {
      case 'strong':
        return 'success';
      case 'leaning':
        return 'info';
      case 'leaning_against':
        return 'warning';
      case 'against':
        return 'error';
      case 'neutral':
      case 'undecided':
        return 'neutral';
      default:
        return 'ghost';
    }
  }

  protected supportLabel(level: string | null): string {
    return level ? (this.supportLabels[level as SupportLevel] ?? level) : 'Unknown';
  }

  protected votingLabel(status: string | null): string {
    return status ? (this.votingLabels[status as VotingStatus] ?? status) : 'Unknown';
  }

  protected async onSupportChange(event: Event): Promise<void> {
    const control = event.target as HTMLSelectElement;
    const value = control.value;
    await this.saveFact({ support_level: value === '' ? null : (value as SupportLevel) });
    this.showSaved(control, this.activeFact()?.support_level);
  }

  protected async onVotingChange(event: Event): Promise<void> {
    const control = event.target as HTMLSelectElement;
    const value = control.value;
    await this.saveFact({ voting_status: value === '' ? null : (value as VotingStatus) });
    this.showSaved(control, this.activeFact()?.voting_status);
  }

  /**
   * Make a dropdown show the stored value. After a save that failed, the value it is bound to has
   * not changed, so Angular does not write to it again and it would keep the choice.
   */
  private showSaved(control: HTMLSelectElement, value: string | null | undefined): void {
    control.value = value ?? '';
  }

  protected async setSubscription(status: 'subscribed' | 'unsubscribed'): Promise<void> {
    const campaignId = this.context.activeCampaignId();
    if (!campaignId) return;
    this.saving.set(true);
    try {
      await this.campaignsSvc.setSubscription({ campaign_id: campaignId, person_id: this.personId(), status });
      this.personsSvc.triggerRefresh();
      await this.load(this.personId());
      this.alerts.showSuccess(status === 'subscribed' ? 'Subscribed' : 'Unsubscribed');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t change the subscription. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async toggleDnc(): Promise<void> {
    const personId = this.personId();
    const next = !this.doNotContact();
    if (next) {
      const confirmed = await this.dialogs.confirm({
        title: 'Mark as do-not-contact',
        message:
          'This stops all outreach to this person (email, calls, and door knocks) in the office and every campaign. It is a global override, not a per-campaign preference.',
        variant: 'danger',
        confirmText: 'Stop all contact',
      });
      if (!confirmed) return;
    }
    this.saving.set(true);
    try {
      await this.personsSvc.update(personId, { do_not_contact: next });
      this.standingSaved.emit({ personId, change: { do_not_contact: next } });
      this.personsSvc.triggerRefresh();
      // The card may show another person by now; leave that one alone.
      if (this.personId() === personId) this.doNotContact.set(next);
      this.alerts.showSuccess(next ? 'Marked as do-not-contact' : 'Do-not-contact removed');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t change the do-not-contact mark. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * Mark (or un-mark) someone as deceased.
   *
   * Marking also sets do-not-contact, in the same call, because the harm this flag exists
   * to prevent is one more letter — and a flag that records the fact without stopping the
   * mail would be decoration. Un-marking deliberately does NOT lift the do-not-contact: it
   * corrects one mistake, and guessing that the suppression was part of the same mistake
   * is not ours to make.
   */
  protected async toggleDeceased(): Promise<void> {
    const personId = this.personId();
    const next = !this.deceased();
    if (next) {
      const confirmed = await this.dialogs.confirm({
        title: 'Mark as deceased',
        message:
          'This records the date and stops all outreach to this person, in the office and every campaign. Undoing it later restores the record but leaves do-not-contact in place.',
        variant: 'danger',
        confirmText: 'Mark as deceased',
      });
      if (!confirmed) return;
    }
    this.saving.set(true);
    try {
      await this.personsSvc.update(personId, {
        deceased_at: next ? new Date() : null,
        ...(next ? { do_not_contact: true } : {}),
      });
      if (next) this.standingSaved.emit({ personId, change: { do_not_contact: true } });
      this.personsSvc.triggerRefresh();
      if (this.personId() === personId) {
        this.deceased.set(next);
        if (next) this.doNotContact.set(true);
      }
      this.alerts.showSuccess(next ? 'Recorded as deceased' : 'Deceased mark removed');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save that change. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async onSeniorChange(event: Event): Promise<void> {
    const control = event.target as HTMLSelectElement;
    const value = control.value;
    const next = value === '' ? null : value === 'true';
    await this.saveGlobalStatus({ senior: next }, this.seniorSel, control, 'age band');
  }

  protected async onVolunteerStatusChange(event: Event): Promise<void> {
    const control = event.target as HTMLSelectElement;
    const value = control.value;
    const next = value === '' ? null : (value as VolunteerStatus);
    await this.saveGlobalStatus({ volunteer_status: next }, this.volunteerSel, control, 'volunteer status');
  }

  protected async onStaffStatusChange(event: Event): Promise<void> {
    const control = event.target as HTMLSelectElement;
    const value = control.value;
    const next = value === '' ? null : (value as StaffStatus);
    await this.saveGlobalStatus({ staff_status: next }, this.staffSel, control, 'staff status');
  }

  /**
   * Persist a global person status (volunteer/staff, §15). The choice is stored in the signal at
   * once, so moving to another person while it saves resets the dropdown, and it is taken back if
   * the save fails. Another person's value is never touched.
   */
  private async saveGlobalStatus(
    change: {
      volunteer_status?: VolunteerStatus | null;
      staff_status?: StaffStatus | null;
      senior?: boolean | null;
    },
    target: WritableSignal<string>,
    control: HTMLSelectElement,
    label: string,
  ): Promise<void> {
    const personId = this.personId();
    const previous = target();
    target.set(control.value);
    this.saving.set(true);
    try {
      await this.personsSvc.update(personId, change);
      this.standingSaved.emit({ personId, change });
      this.personsSvc.triggerRefresh();
      this.alerts.showSuccess('Saved');
    } catch (err) {
      if (this.personId() === personId) {
        target.set(previous);
        this.showSaved(control, previous);
      }
      this.alerts.showError(getUserErrorMessage(err, `We couldn’t change the ${label}. Try again.`));
    } finally {
      this.saving.set(false);
    }
  }

  private async saveFact(change: {
    support_level?: SupportLevel | null;
    voting_status?: VotingStatus | null;
  }): Promise<void> {
    const campaignId = this.context.activeCampaignId();
    if (!campaignId) return;
    this.saving.set(true);
    try {
      await this.campaignsSvc.upsertPersonFact({
        campaign_id: campaignId,
        person_id: this.personId(),
        ...change,
      });
      this.personsSvc.triggerRefresh();
      await this.load(this.personId());
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save that change. Try again.'));
      await this.load(this.personId());
    } finally {
      this.saving.set(false);
    }
  }

  private readonly loadGuard = createRequestGuard();

  private async load(personId: string): Promise<void> {
    const isCurrent = this.loadGuard.begin();
    using _ = this._loading.begin();
    try {
      const [facts, consent] = await Promise.all([
        this.campaignsSvc.getPersonFacts(personId),
        this.campaignsSvc.getPersonSubscriptions(personId),
        this.context.ensureLoaded(),
      ]);
      if (!isCurrent()) return; // the user has moved to another person
      this.facts.set(facts);
      this.consent.set(consent);
      this.doNotContact.set(!!consent.do_not_contact);
      this.loadFailed.set(false);
    } catch {
      // The card stays up rather than blocking the person page, but it says it read nothing —
      // "Unknown" on its own is a claim about the person, not about the request.
      if (isCurrent()) this.loadFailed.set(true);
    }
  }
}
