import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';
import { Location } from '@angular/common';
import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  resource,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { type InteractionType, readCustomFieldValues } from '@common';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { customFieldDisplay } from '../services/custom-field-display';
import type { AddressType, Households } from '../../../../../../../libs/common/src/lib/kysely.models';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@uxcommon/components/icons/icon';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { NewTaskDialog } from '@experiences/tasks/ui/new-task-dialog';
import { PersonTasks, toPersonTask, type PersonTask } from '@experiences/tasks/ui/person-tasks';
import { LogInteraction } from '@experiences/activity/ui/log-interaction/log-interaction';
import { LogInteractionWindow } from '@experiences/activity/ui/log-interaction/log-interaction-window';
import { PeopleInHousehold } from './people-in-household';
import { UserService } from '../../../services/user.service';
import { HouseholdsService } from '../../households/services/households-service';
import { electoralAreaSuffix, seatStatusLabelFor } from '../../households/services/household-areas';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';
import type { RouterOutputs } from '../../../services/api/trpc-types';
import { CompaniesService } from '../../companies/services/companies-service';
import { PersonsService } from '../services/persons-service';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { DonationsService } from '../../../services/api/donations-service';
import { type DonationBadge, giftStatusBadge, receiptStateBadge } from '../../donations/ui/donation-badges';
import { DonorPortalPanel } from '../../donations/ui/donor-portal-panel';
import { RecordDonationDialog } from '../../donations/ui/record-donation-dialog';
import { EventsService } from '../../../services/api/events-service';
import { ConnectionsService } from '../../../services/api/connections-service';
import { PersonCampaignFacts, type SavedStanding } from './person-campaign-facts';
import { PersonCanvassLiveCard } from './person-canvass-live';
import { PersonConnections } from './person-connections';
import { replaceAddress } from '../../../routing/replace-address';
import { RecordListsService } from '../../../services/record-lists.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { avatarStatusOf } from '@uxcommon/components/user-avatar/user-avatar';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { Section } from '@uxcommon/components/section/section';
import { Tabs as PcTabs, TabPanel, PcTabOption } from '@uxcommon/components/tabs/tabs';
import { StatusBadge, type PcStatusType } from '@uxcommon/components/status-badge/status-badge';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';
import { SystemMetadata } from '@uxcommon/components/system-metadata/system-metadata';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { Tags } from '@experiences/tags/ui/tags';
import { injectRecordTagSaver } from '../../tags/services/record-tag-saver';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { deleteTitle } from '@frontend/shared/delete-title';
import { dollarsToCents } from '@frontend/shared/dollars-to-cents';
import { PcDatePipe } from '@frontend/shared/pipes/pc-date.pipe';
import { PcDateTimePipe } from '@frontend/shared/pipes/pc-date-time.pipe';
import { WorkspaceCurrencyService } from '@frontend/shared/services/currency.service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadMore } from '@uxcommon/components/load-more/load-more';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Notice } from '@uxcommon/components/notice/notice';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { countOf } from '@uxcommon/number-text';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { ProgressBar } from '@uxcommon/components/progress-bar/progress-bar';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';

type PersonDetail = NonNullable<RouterOutputs['persons']['getById']>;
type PersonShift = RouterOutputs['volunteer']['getHistoryForPerson'][number];
type PersonGift = RouterOutputs['donations']['getPersonDonationHistory'][number];
type PersonPledge = RouterOutputs['donations']['getPersonPledges'][number];
type PersonEvent = RouterOutputs['events']['getHistoryForPerson'][number];
type PersonActivity = RouterOutputs['persons']['getActivity'];

/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };

/** The parts of the page that load by themselves after the person's record. */
const PERSON_SECTIONS = [
  'tags',
  'issues',
  'volunteer',
  'donationStats',
  'donations',
  'pledges',
  'events',
  'connectionCount',
  'tasks',
  'activity',
] as const;
type PersonSection = (typeof PERSON_SECTIONS)[number];

@Component({
  selector: 'pc-person-view',
  imports: [
    RecordColumns,
    ProgressBar,
    CanWriteDirective,
    SentenceLabelPipe,
    PcDatePipe,
    PcDateTimePipe,
    RouterModule,
    PeopleInHousehold,
    Icon,
    RecordActivities,
    LogInteraction,
    LogInteractionWindow,
    NewTaskDialog,
    PersonTasks,
    DetailLayout,
    Section,
    PcTabs,
    TabPanel,
    StatusBadge,
    DetailItem,
    SystemMetadata,
    Tags,
    PersonCampaignFacts,
    PersonCanvassLiveCard,
    PersonConnections,
    LoadFailed,
    LoadMore,
    LoadingBlock,
    Notice,
    StatCard,
    ModalShell,
    EmptyState,
    DonorPortalPanel,
    RecordDonationDialog,
  ],
  templateUrl: './person-view.html',
})
export class PersonView {
  readonly id = input.required<string>();

  protected readonly recordNav = injectRecordNavigation('person', this.id);
  protected readonly activityFeed = viewChild(RecordActivities);
  private readonly interactionWindow = viewChild(LogInteractionWindow);
  private readonly taskForm = viewChild(NewTaskDialog);
  private readonly giftDialog = viewChild(RecordDonationDialog);

  private readonly alertSvc = inject(AlertService);
  private readonly userService = inject(UserService);
  private readonly householdsSvc = inject(HouseholdsService);
  /** Supplies the campaign's own word for the area shown after the address (Ward, Riding, …). */
  private readonly campaignContext = inject(CampaignContextService);
  private readonly personsSvc = inject(PersonsService);
  private readonly companiesSvc = inject(CompaniesService);
  private readonly recordLists = inject(RecordListsService);
  protected readonly donationsSvc = inject(DonationsService);
  protected readonly money = inject(WorkspaceCurrencyService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly volunteerSvc = inject(VolunteerService);
  private readonly eventsSvc = inject(EventsService);
  private readonly connectionsSvc = inject(ConnectionsService);
  private readonly tasksSvc = inject(TasksService);

  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard(inject(DestroyRef));
  protected readonly isLoading = this._loading.visible;

  /**
   * True while the per-tab payloads (emails, donations, shifts, events, tags)
   * are in flight for the CURRENT person. The record itself paints as soon as
   * `getById` lands, so the tabs need their own signal: without it they would
   * claim "No donations yet" about a person whose donations are still loading.
   */
  protected readonly sectionsLoading = signal(false);

  /** The sections whose last load failed. An empty list there says nothing about the person. */
  protected readonly failedSections = signal<ReadonlySet<PersonSection>>(new Set());
  /** The sections being loaded again after "Try again". */
  protected readonly retryingSections = signal<ReadonlySet<PersonSection>>(new Set());

  protected readonly person = signal<PersonDetail | null>(null);

  private readonly dates = inject(DateFormatService);
  private readonly customFieldsSvc = inject(CustomFieldsService);
  protected readonly customFieldsFailed = signal(false);
  protected readonly customFieldsReading = signal(false);
  /** The custom fields this person has a value for. The edit form shows the empty ones too. */
  protected readonly customValues = computed(() => {
    const values = readCustomFieldValues(this.person()?.custom_fields);
    return this.customFieldsSvc
      .fields()
      .map((field) => ({
        id: field.id,
        name: field.name,
        text: customFieldDisplay(field, values[field.id], this.dates),
      }))
      .filter(({ text }) => text !== '');
  });

  protected async loadCustomFields(): Promise<void> {
    this.customFieldsReading.set(true);
    try {
      await this.customFieldsSvc.load();
      this.customFieldsFailed.set(false);
    } catch (err) {
      console.error('Failed to load the custom fields', err);
      this.customFieldsFailed.set(true);
    } finally {
      this.customFieldsReading.set(false);
    }
  }

  /** The person on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.person();
    return record?.id == null ? null : String(record.id);
  });

  private readonly usersResource = resource({
    loader: () => this.userService.getUsers(),
  });
  // hasValue(): reading the value of a failed request throws, and that stops the whole page from being drawn.
  protected readonly usersById = computed(
    () => new Map((this.usersResource.hasValue() ? this.usersResource.value() : []).map((x) => [String(x.id), x])),
  );

  // Analytics & Lists
  protected readonly volunteerHistory = signal<PersonShift[]>([]);
  protected readonly donationStats = signal<{
    cumulativeAmount: number;
    /** Still to be taken for this person's monthly gifts before the limit starts again. */
    scheduledAmount: number;
    limitAmount: number;
    remainingAmount: number;
  } | null>(null);
  protected readonly donationHistory = signal<PersonGift[]>([]);
  protected readonly eventHistory = signal<PersonEvent[]>([]);
  protected readonly connectionCount = signal(0);
  protected readonly personTasks = signal<PersonTask[]>([]);
  private readonly openTaskCount = computed(() => this.personTasks().filter((t) => t.status !== 'done').length);
  protected readonly activityData = signal<PersonActivity>({ emails: [], newsletters: [] });
  protected readonly tags = signal<string[]>([]);
  protected readonly issues = signal<string[]>([]);
  protected readonly canWrite = inject(CAN_WRITE);
  /** Until the stored names are here, a name added now would be overwritten by them on screen. */
  protected readonly tagsLoaded = signal(false);
  protected readonly issuesLoaded = signal(false);
  private readonly tagSaver = injectRecordTagSaver({
    service: this.personsSvc,
    recordId: this.recordId,
    tags: this.tags,
    issues: this.issues,
  });

  /** Reads each section. The answer is a function that puts what was read on the page. */
  private readonly sectionLoads: Record<PersonSection, (id: string) => Promise<() => void>> = {
    tags: async (id) => {
      const tags = await this.personsSvc.getTags(id, 'tag', QUIET);
      return () => {
        this.tags.set(tags);
        this.tagsLoaded.set(true);
      };
    },
    issues: async (id) => {
      const issues = await this.personsSvc.getTags(id, 'issue', QUIET);
      return () => {
        this.issues.set(issues);
        this.issuesLoaded.set(true);
      };
    },
    volunteer: async (id) => {
      const shifts = await this.volunteerSvc.getHistoryForPerson(id, QUIET);
      return () => this.volunteerHistory.set(shifts || []);
    },
    donationStats: async (id) => {
      const stats = await this.donationsSvc.getStats(id, QUIET);
      return () => this.donationStats.set(stats);
    },
    donations: async (id) => {
      const gifts = await this.donationsSvc.getHistory(id, QUIET);
      return () => this.donationHistory.set(gifts || []);
    },
    // Powers the "Monthly donor" chip and the monthly gift on the Donations tab.
    pledges: async (id) => {
      const pledges = await this.donationsSvc.getPersonPledges(id, QUIET);
      return () => this.personPledges.set(pledges || []);
    },
    events: async (id) => {
      const events = await this.eventsSvc.getHistoryForPerson(id, QUIET);
      return () => this.eventHistory.set(events || []);
    },
    // Only the number on the tab. The list loads inside the tab, and reports its own failure.
    connectionCount: async (id) => {
      const count = await this.connectionsSvc.countForPerson(id, QUIET);
      return () => this.connectionCount.set(count);
    },
    tasks: async (id) => {
      const { rows } = await this.tasksSvc.getForPerson(id, QUIET);
      return () => this.personTasks.set(rows.map(toPersonTask));
    },
    activity: async (id) => {
      const activity = await this.personsSvc.getActivity(id, QUIET);
      return () => this.activityData.set(activity || { emails: [], newsletters: [] });
    },
  };

  // The person's pledges, as loaded — the "Monthly donor" chip and the Donations tab both read them.
  protected readonly personPledges = signal<PersonPledge[]>([]);
  protected readonly hasActivePledge = computed(() =>
    this.personPledges().some((p) => String(p.status).toLowerCase() === 'active'),
  );

  // The totals at the top of the Donations tab. Money = succeeded gifts only, matching the ledger's
  // "money actually received" rule.
  protected readonly succeededDonations = computed(() =>
    this.donationHistory().filter((d) => String(d.status) === 'succeeded'),
  );
  protected readonly isDonor = computed(
    () =>
      !this.sectionsLoading() &&
      (this.donationHistory().length > 0 || this.personPledges().length > 0 || this.hasGivenThisYear()),
  );
  /** When the list of donations did not load, the yearly total can still show that there is a gift. */
  private readonly hasGivenThisYear = computed(
    () => this.failedSections().has('donations') && (this.donationStats()?.cumulativeAmount ?? 0) > 0,
  );
  /** True when "not a donor" would be a guess, because what would show it did not load. */
  private readonly donorUnknown = computed(
    () => !this.isDonor() && (this.failedSections().has('donations') || this.failedSections().has('pledges')),
  );
  /** Each gift keeps the currency it was charged in, so each currency is added up by itself. */
  protected readonly givingTotal = computed(() =>
    this.money.formatTotals(
      this.succeededDonations().map((d) => ({ currency: d.currency, cents: Number(d.kept_amount || 0) })),
    ),
  );
  protected readonly giftCountText = computed(() => `${countOf(this.succeededDonations().length, 'gift')} · all time`);
  protected readonly lastGift = computed(() => this.succeededDonations()[0] ?? null);
  protected readonly activePledgeMonthly = computed(() => {
    const active = this.personPledges().find((p) => String(p.status).toLowerCase() === 'active');
    return active && Number(active.monthly_amount) > 0
      ? this.money.format(Number(active.monthly_amount), active.currency)
      : null;
  });

  // Donations are truncated to the first 6 rows until the user expands (§3 "Show all N").
  protected readonly DONATION_PREVIEW_COUNT = 6;
  protected readonly showAllDonations = signal(false);
  protected readonly visibleDonations = computed(() =>
    this.showAllDonations() ? this.donationHistory() : this.donationHistory().slice(0, this.DONATION_PREVIEW_COUNT),
  );

  // Donation Dialog State
  protected readonly isCheckingEligibility = signal(false);
  protected readonly donationAmount = signal<number | null>(null);
  protected readonly showDonationModal = signal(false);
  protected readonly eligibilityError = signal<string | null>(null);

  // Address
  protected readonly householdId = computed(() => this.person()?.household_id ?? null);
  /** True when the household did not load. The person can still have an address. */
  protected readonly addressFailed = signal(false);
  protected readonly householdResource = resource({
    params: () => this.householdId(),
    loader: async ({ params: householdId }) => {
      if (!householdId) return null;
      this.addressFailed.set(false);
      try {
        return await this.householdsSvc.getById(householdId, QUIET);
      } catch (err) {
        console.error('Failed to load the address', err);
        if (this.householdId() === householdId) this.addressFailed.set(true);
        return null;
      }
    },
  });

  /** The address under the name. Nothing while there is none: the property list says so. */
  protected readonly addressLine = computed(() => {
    const address = this.addressString();
    return address === 'No Address Assigned' ? null : address;
  });

  protected readonly addressString = computed(() => {
    const hh = this.householdResource.value() as Households | null | undefined;
    // Undefined while the household record is in flight — show blank, not a wrong claim.
    if (hh === undefined && this.householdResource.isLoading()) return '';
    if (!hh && this.addressFailed()) return '';
    if (!hh || hh.is_placeholder) return 'No Address Assigned';
    return this.getFormattedAddress(hh);
  });
  protected readonly isPlaceholderHousehold = computed(() => {
    return (this.householdResource.value() as Households | null | undefined)?.is_placeholder ?? false;
  });

  /**
   * The household's area on the active campaign's own boundary map, e.g. "Ward 3" for a municipal
   * race and "Ottawa Centre" for a federal one. Shown as a chip under the address. Null when the
   * person has no address or the address has not been placed on a map.
   */
  protected readonly addressArea = computed<string | null>(() => {
    if (this.addressString() === 'No Address Assigned') return null;
    return electoralAreaSuffix(this.householdResource.value(), this.campaignContext.seatLabel()) || null;
  });

  /**
   * Whether this person's address is in the campaign's own territory, in that campaign's own word.
   *
   * Read from the person record, which the backend answers from the person's household — a person
   * has no boundaries of their own, an address does. Null when the question does not apply, so the
   * badge disappears rather than showing an empty answer: an at-large office represents no single
   * area, and a workspace with no map for this office has nothing to compare against.
   */
  protected readonly seatStatus = signal<string | null>(null);
  protected readonly seatStatusLabel = computed<string | null>(() =>
    seatStatusLabelFor(this.seatStatus(), this.campaignContext.seatLabel()),
  );
  protected readonly inSeatTerritory = computed<boolean>(() => this.seatStatus() === 'in');

  /**
   * Load the territory answer for this person's household.
   *
   * A person has no boundaries of their own — an address does — so this asks about their household
   * and shows nothing when they have none. Quiet on failure: a missing badge beats an error banner
   * over a page that otherwise works.
   */
  private async loadSeatStatus(isCurrent: () => boolean): Promise<void> {
    this.seatStatus.set(null); // never the previous person's answer
    const householdId = this.householdId();
    if (!householdId) return;
    try {
      const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
      const status = await this.householdsSvc.getSeatStatus(String(householdId), campaignId ?? null);
      if (isCurrent()) this.seatStatus.set(status);
    } catch {
      // Already null.
    }
  }

  /** The badge on the circle beside the name. */
  protected readonly avatarStatus = computed(() => avatarStatusOf(this.person()));

  protected readonly fullName = computed(() => {
    const p = this.person();
    if (!p) return '';
    return `${p.first_name || ''} ${p.middle_names || ''} ${p.last_name || ''}`.trim();
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'People', route: '/people' },
    { label: this.fullName() || 'Person' },
  ]);

  // Status chip beside the name (§3), derived honestly: an active monthly pledge
  // outranks one-off gifts; "Donor" is DERIVED from donation history (§15), not a tag.
  protected readonly statusChip = computed<string | null>(() => {
    // The standing below is derived from data that lands after the record does
    // (pledges, donations, tags). Show nothing rather than a chip we'd have to
    // correct a moment later — a "Volunteer" that flips to "Monthly donor" reads
    // as a glitch.
    if (this.sectionsLoading()) return null;
    if (this.hasActivePledge()) return 'Monthly donor';
    if (this.donationHistory().length > 0 || this.hasGivenThisYear()) return 'Donor';
    if (this.donorUnknown()) return 'Donor status unknown';
    // Volunteer/staff standing is first-class person status now (§15), not a tag.
    const volunteer = this.person()?.volunteer_status;
    if (volunteer) return volunteer === 'former' ? 'Former volunteer' : 'Volunteer';
    if (this.person()?.staff_status) return 'Staff';
    if (
      this.tags()
        .map((t) => t.toLowerCase())
        .includes('host')
    )
      return 'Host';
    return null;
  });

  // Human label for the person's preferred contact channel (§3 contact card row).
  protected readonly preferredContactLabel = computed<string | null>(() => {
    switch (this.person()?.preferred_contact) {
      case 'email':
        return 'Email';
      case 'mobile':
        return 'Mobile phone';
      case 'home_phone':
        return 'Home phone';
      default:
        return null;
    }
  });

  // Active tab state
  /** The open tab, kept in the address. */
  protected readonly tabs = injectTabInAddress([
    'household',
    'connections',
    'tasks',
    'emails',
    'donations',
    'volunteer',
    'events',
    'activity',
  ]);

  // Eight tabs (§3): Newsletters fold into Emails; Household and Connections are distinct concepts, own tabs each.
  protected readonly personTabs = computed<PcTabOption[]>(() => [
    { id: 'household', label: 'Household' },
    { id: 'connections', label: 'Connections', badge: this.tabCount('connectionCount', this.connectionCount()) },
    { id: 'tasks', label: 'Tasks', badge: this.tabCount('tasks', this.openTaskCount()) },
    { id: 'emails', label: 'Emails', badge: this.tabCount('activity', this.activityData().emails.length) },
    { id: 'donations', label: 'Donations', badge: this.tabCount('donations', this.donationHistory().length) },
    { id: 'volunteer', label: 'Volunteer', badge: this.tabCount('volunteer', this.volunteerHistory().length) },
    { id: 'events', label: 'Events', badge: this.tabCount('events', this.eventHistory().length) },
    // Activity is the record's history — last tab in every view.
    { id: 'activity', label: 'Activity' },
  ]);

  /** No number for a section that did not load, and none for zero. */
  private tabCount(name: PersonSection, count: number): number | undefined {
    return this.failedSections().has(name) ? undefined : count || undefined;
  }

  /** The connections tab loads its own list; null when it could not. */
  protected onConnectionCount(count: number | null): void {
    if (count === null) {
      this.failedSections.update((failed) => new Set(failed).add('connectionCount'));
      return;
    }
    this.connectionCount.set(count);
    this.failedSections.update((failed) => without(failed, 'connectionCount'));
  }

  /** Payment method label for a donation row (§3): Card / Manual, with a `· monthly` suffix for pledge-linked rows. */
  protected donationMethod(donation: PersonGift): string {
    // Trust the stored method column — the /donations grid and the donor portal both read it,
    // and inferring from stripe_session_id here made the same gift read "Card" there and
    // "Manual" on this tab. The inference survives only for legacy rows with no method.
    const method = String(donation?.method || '');
    const base = method
      ? method.charAt(0).toUpperCase() + method.slice(1).replace(/_/g, ' ')
      : donation?.stripe_session_id
        ? 'Card'
        : 'Manual';
    return donation?.pledge_id ? `${base} · monthly` : base;
  }

  /** Receipt status for a donation row — REAL receipt coverage from donation_receipts, not a
   * guess from the payment status (a succeeded gift with no issued receipt reads "Not sent"). */
  protected donationReceipt(donation: PersonGift): DonationBadge {
    const receiptStatus = String(donation?.receipt_status || '');
    const status = String(donation?.status || '').toLowerCase();
    const taxReceiptState =
      receiptStatus === 'receipted' ||
      receiptStatus === 'cancelled' ||
      (receiptStatus === 'reissue_required' && status === 'succeeded');
    if (!taxReceiptState && (status === 'refunded' || status === 'disputed')) return giftStatusBadge(status);
    return receiptStateBadge(receiptStatus, donation?.receipt_number);
  }

  protected getMailStatusType(status: string | null | undefined): PcStatusType {
    const s = String(status || '').toLowerCase();
    if (s === 'sent' || s === 'delivered') return 'success';
    if (s === 'opened') return 'info';
    if (s === 'read') return 'neutral';
    return 'ghost';
  }

  protected getEmailEventType(eventType: string | null | undefined): PcStatusType {
    const et = String(eventType || '').toLowerCase();
    if (et === 'open') return 'success';
    if (et === 'click') return 'warning';
    if (et === 'delivered' || et === 'processed') return 'info';
    if (['bounce', 'dropped', 'spamreport', 'unsubscribe'].includes(et)) return 'error';
    return 'ghost';
  }

  protected getShiftStatusType(status: string | null | undefined): PcStatusType {
    const s = String(status || '').toLowerCase();
    if (s === 'attended') return 'success';
    if (s === 'signed_up') return 'warning';
    if (s === 'no_show') return 'error';
    return 'ghost';
  }

  protected getEventStatusType(status: string | null | undefined): PcStatusType {
    const s = String(status || '').toLowerCase();
    if (s === 'attended') return 'success';
    if (s === 'registered') return 'warning';
    if (s === 'no_show') return 'error';
    if (s === 'cancelled') return 'neutral';
    return 'ghost';
  }

  constructor() {
    void this.loadCustomFields();
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.loadAllData(currentId));
    });
  }

  /**
   * Spec §1: the address bar shows the record slug, never the internal id.
   * Cosmetic swap only (replaceAddress) — the route param, record-nav
   * pager and breadcrumbs keep working on the numeric id.
   */
  private showSlugUrl(record: unknown): void {
    const slug =
      record != null && typeof record === 'object' && 'slug' in record ? (record as { slug: unknown }).slug : null;
    if (typeof slug === 'string' && slug.length > 0) {
      replaceAddress(this.location, `/people/${slug}`);
    }
  }

  protected retry(): void {
    void this.loadAllData(this.id());
  }

  protected async loadAllData(id: string) {
    const isCurrent = this._requestGuard.begin();
    using _ = this._loading.begin();
    try {
      // 1. The record itself. The previous person stays on screen until this
      //    lands, so nothing below it may still be describing them once it does.
      const personData = await this.personsSvc.getById(id, QUIET);
      if (!isCurrent()) return;
      this.resetSections();
      this.person.set(personData ?? null);
      void this.loadSeatStatus(isCurrent);
      this.showSlugUrl(personData);

      // 2. Everything the tabs need, in parallel. These used to be nine more
      //    serial round trips inside the same loading gate, which on a real
      //    network outlasted the gate's 300ms delay — so the page painted the
      //    new record and then blanked itself to a progress bar mid-navigation.
      await Promise.all(PERSON_SECTIONS.map((name) => this.loadSection(name, id, isCurrent)));
      if (!isCurrent()) return;
      this.sectionsLoading.set(false);

      await this.handleCheckoutReturn(id, personData, isCurrent);
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this person, so the previous one must not stay on screen.
      if (this.recordId() !== id) this.clearPerson();
      if (this.person()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t refresh this person. Try again.'));
      } else if (getServerErrorCode(err) !== 'NOT_FOUND') {
        // With nothing on screen the page itself says it, with a way to try again.
        this._loading.fail(loadFailureReason(err));
      }
    }
  }

  /** Back from Stripe Checkout (or its local stand-in): confirm the gift and say what is known. */
  private async handleCheckoutReturn(id: string, record: unknown, isCurrent: () => boolean): Promise<void> {
    const params = this.route.snapshot.queryParams;
    const sessionId = params['session_id'];
    const isCheckout = params['checkout_success'] === 'true';
    const isMock = params['mock_donation_success'] === 'true';
    if (!sessionId || (!isCheckout && !isMock)) return;

    // Cleared before the request, so reloading the page never repeats it, whatever the outcome.
    await this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
    if (isCurrent()) this.showSlugUrl(record);

    try {
      if (isCheckout) {
        await this.donationsSvc.confirmDonation(sessionId);
      } else {
        await this.donationsSvc.confirmMockDonation({
          personId: id,
          amountCents: dollarsToCents(Number(params['amount'] || 0)),
          sessionId,
          province: params['province'] || '',
          country: params['country'] || '',
        });
      }
    } catch (err) {
      console.error('Failed to confirm the checkout session:', err);
      this.alertSvc.showError(
        isCheckout
          ? 'We couldn’t confirm this payment. Check Stripe before taking another payment.'
          : 'We couldn’t confirm the test donation. Check the donation history before trying again.',
      );
      return;
    }

    this.alertSvc.showSuccess(isCheckout ? 'Donation recorded.' : 'Test donation recorded.');

    // The gift is recorded by now. A failure here is only about what this page shows.
    try {
      await this.reloadDonations(id, isCurrent);
    } catch (err) {
      console.error('Failed to refresh donations after a confirmed checkout:', err);
      if (isCurrent()) this.alertSvc.showInfo('Reload the page to see the latest donation totals and history.');
    }
  }

  /** Reads the gifts and totals again after one was added. Nothing is shown for a person no longer on screen. */
  private async reloadDonations(id: string, isCurrent: () => boolean): Promise<void> {
    const [stats, history] = await Promise.all([
      this.donationsSvc.getStats(id, QUIET),
      this.donationsSvc.getHistory(id, QUIET),
    ]);
    if (!isCurrent()) return;
    this.donationStats.set(stats);
    this.donationHistory.set(history || []);
    this.failedSections.update((failed) => without(without(failed, 'donations'), 'donationStats'));
  }

  /** Loads one section. Its failure is shown in its own place and never cancels another section. */
  private async loadSection(name: PersonSection, id: string, isCurrent: () => boolean): Promise<void> {
    try {
      const show = await this.sectionLoads[name](id);
      if (!isCurrent()) return;
      show();
      this.failedSections.update((failed) => without(failed, name));
    } catch (err) {
      console.error(`Failed to load ${name}`, err);
      if (isCurrent()) this.failedSections.update((failed) => new Set(failed).add(name));
    }
  }

  protected async retrySection(name: PersonSection): Promise<void> {
    const id = this.recordId();
    if (!id || this.retryingSections().has(name)) return;
    this.retryingSections.update((busy) => new Set(busy).add(name));
    try {
      await this.loadSection(name, id, () => this.recordId() === id);
    } finally {
      this.retryingSections.update((busy) => without(busy, name));
    }
  }

  /**
   * Drop the previous record's per-tab data the moment a new record lands, so a
   * person is never shown above someone else's donations, shifts or emails.
   */
  private resetSections(): void {
    this.sectionsLoading.set(true);
    this.failedSections.set(new Set());
    this.retryingSections.set(new Set());
    this.tags.set([]);
    this.issues.set([]);
    this.tagsLoaded.set(false);
    this.issuesLoaded.set(false);
    this.volunteerHistory.set([]);
    this.donationStats.set(null);
    this.donationHistory.set([]);
    this.personPledges.set([]);
    this.showAllDonations.set(false);
    this.eventHistory.set([]);
    this.connectionCount.set(0);
    this.personTasks.set([]);
    this.activityData.set({ emails: [], newsletters: [] });
    // An amount typed for the previous person must not be charged to this one.
    this.closeDonationModal();
    this.giftDialog()?.close();
  }

  /** The standing card saved a change: the chip and the badge beside the name follow it. */
  protected onStandingSaved({ personId, change }: SavedStanding): void {
    this.person.update((person) => (person && String(person.id) === personId ? { ...person, ...change } : person));
  }

  private clearPerson(): void {
    this.person.set(null);
    this.resetSections();
    this.sectionsLoading.set(false);
  }

  protected async saveName(change: 'add' | 'remove', type: 'tag' | 'issue', name: string): Promise<void> {
    if (await this.tagSaver[change](type, name)) this.activityFeed()?.loadActivities();
  }

  protected newTask(): void {
    const person = this.person();
    if (!person) return;
    const name = this.fullName().replace(/\s+/g, ' ').trim();
    this.taskForm()?.open({
      name: name ? `Follow up with ${name}` : '',
      person: { id: String(person.id), name: name || 'This person' },
      mine: true,
    });
  }

  /** A task was created for a person: list it, and open the list so it is seen. */
  protected onTaskAdded(personId: string | null): void {
    if (this.recordId() !== personId) return;
    this.tabs.open('tasks');
    void this.reloadTasks();
  }

  protected async reloadTasks(): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    try {
      const { rows } = await this.tasksSvc.getForPerson(id);
      // The person may have moved to another record while this was loading.
      if (this.recordId() !== id) return;
      this.personTasks.set(rows.map(toPersonTask));
      this.failedSections.update((failed) => without(failed, 'tasks'));
    } catch {
      // The shared request code has shown the failure. The tasks listed so far stay.
    }
  }

  protected logInteraction(type: InteractionType): void {
    this.interactionWindow()?.open(type);
  }

  /** Refresh the activity feed after a logged interaction. */
  protected onInteractionLogged(): void {
    this.activityFeed()?.loadActivities();
  }

  /** Record a gift that was not paid by card here, from this person and at their household's address. */
  protected openRecordDonation(): void {
    const id = this.recordId();
    const person = this.person();
    if (!id || !person) return;
    const { first_name, last_name, email } = person;
    const household = this.isPlaceholderHousehold()
      ? null
      : (this.householdResource.value() as Households | null | undefined);
    this.giftDialog()?.open({
      id,
      first_name,
      last_name,
      email,
      street_num: household?.street_num,
      street1: household?.street1,
      apt: household?.apt,
      city: household?.city,
      state: household?.state,
      zip: household?.zip,
      country: household?.country,
    });
  }

  protected async onDonationRecorded(): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    this.activityFeed()?.loadActivities();
    try {
      await this.reloadDonations(id, () => this.recordId() === id);
    } catch {
      this.alertSvc.showInfo('Reload the page to see the latest donation totals and history.');
    }
  }

  /** Number input mirror for the donation modal: empty/invalid input reads as null. */
  protected onDonationAmountInput(event: Event) {
    const value = (event.target as HTMLInputElement).valueAsNumber;
    this.donationAmount.set(Number.isNaN(value) ? null : value);
  }

  protected openCollectDonation() {
    this.donationAmount.set(null);
    this.eligibilityError.set(null);
    this.showDonationModal.set(true);
  }

  protected closeDonationModal() {
    this.showDonationModal.set(false);
  }

  protected async submitDonation() {
    const personId = this.recordId();
    if (!personId) return;
    const amountCents = dollarsToCents(this.donationAmount() ?? 0);
    if (amountCents <= 0) {
      this.alertSvc.showError('Enter a valid donation amount.');
      return;
    }

    this.eligibilityError.set(null);

    // Donation eligibility and contribution limits are decided by where the donor lives, so an
    // assumed country/province would run those legal checks against an address the donor never
    // gave. Ask for the real one instead of inventing Canada/Ontario (REVIEW5 Tier 2 item 27).
    const hh = this.householdResource.value() as Households | null | undefined;
    const country = hh?.country?.trim() || null;
    const state = hh?.state?.trim() || null;
    if (!country || !state) {
      this.eligibilityError.set(
        'Add this donor’s address first. The country and province or state decide whether they may give and how much.',
      );
      return;
    }
    const address = { country, state };
    // The gift joins the campaign being worked in, and that campaign's own limit applies.
    const activeCampaignId = this.campaignContext.activeCampaignId();
    const campaign = activeCampaignId ? { campaign_id: activeCampaignId } : {};

    this.isCheckingEligibility.set(true);

    try {
      const eligibility = await this.donationsSvc.checkEligibility({
        personId,
        amountCents,
        address,
        ...campaign,
      });
      // Another person may be on screen by now: this answer is not about them.
      if (this.recordId() !== personId) return;

      if (!eligibility.eligible) {
        this.eligibilityError.set(
          eligibility.reason || 'This person can’t give this amount under your donation rules.',
        );
        this.isCheckingEligibility.set(false);
        return;
      }

      this.closeDonationModal();
      this.alertSvc.showInfo('Opening the Stripe payment page.');

      // Redirect
      const session = await this.donationsSvc.createCheckout({
        personId,
        amountCents,
        address,
        ...campaign,
      });

      if (session && session.url) {
        window.location.href = session.url;
      } else {
        this.alertSvc.showError('We couldn’t open the Stripe payment page. Try again.');
      }
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t check whether this person may give. Try again.'));
    } finally {
      this.isCheckingEligibility.set(false);
    }
  }

  protected editPerson() {
    this.recordNav.openEdit(this.recordId());
  }

  protected async deletePerson() {
    // Read before the question: the page can move to another person while it is open.
    const id = this.recordId();
    const person = this.person();
    if (!id || !person) return;
    const { email, mobile, home_phone } = person;
    const confirmed = await this.dialogs.confirm({
      title: deleteTitle('person', this.fullName() || email || mobile || home_phone),
      message: 'Are you sure you want to delete this person? This action cannot be undone.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      await this.personsSvc.delete(id);
      this.recordLists.reload('persons');
      this.alertSvc.showSuccess('Person deleted');
      await this.router.navigate(['/people']);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the person. Try again.');
      this.alertSvc.showError(message);
    }
  }

  protected copyToClipboard(text: string | null | undefined, label: string) {
    if (!text) return;
    navigator.clipboard
      .writeText(text)
      .then(() => {
        this.alertSvc.showSuccess(`${label} copied to clipboard`);
      })
      .catch(() => {
        this.alertSvc.showError('We couldn’t copy that. Select the text and copy it manually.');
      });
  }

  protected getUserName(id: string | null | undefined): string {
    if (!id) return '?';
    return this.usersById().get(String(id))?.first_name ?? '?';
  }

  protected navigateToHousehold() {
    const household_id = this.householdId();
    if (household_id) {
      void this.router.navigate(['households', household_id]);
    }
  }

  /** Take the user to the People duplicates review UI (spec §5 / §9.3, Track D) to merge this
   * person into another. The pair-card comparison there is the one place merges are resolved,
   * so the safe "keep" choice always lives with the operator on that screen. */
  protected mergeIntoAnother(): void {
    void this.router.navigate(['/duplicates/people']);
  }

  /** Export the contact as a downloadable vCard (§3 overflow). */
  protected async exportVCard(): Promise<void> {
    const p = this.person();
    if (!p) return;
    // Read before the request below: the page can move to another person while it runs.
    const fullName = this.fullName();
    const addr = this.addressString();
    let companyName: unknown = null;
    if (p.company_id) {
      try {
        // The person's record holds only the company's id.
        const company: RouterOutputs['companies']['getById'] = await this.companiesSvc.getById(p.company_id, QUIET);
        companyName = company?.['name'];
      } catch (err) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t export this contact. Try again.'));
        return;
      }
    }
    const esc = (v: unknown) => String(v ?? '').replace(/([,;\\])/g, '\\$1');
    const lines = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `N:${esc(p.last_name)};${esc(p.first_name)};${esc(p.middle_names)};;`,
      `FN:${esc(fullName)}`,
    ];
    if (companyName) lines.push(`ORG:${esc(companyName)}`);
    if (p.email) lines.push(`EMAIL;TYPE=INTERNET,PREF:${esc(p.email)}`);
    if (p.email2) lines.push(`EMAIL;TYPE=INTERNET:${esc(p.email2)}`);
    if (p.mobile) lines.push(`TEL;TYPE=CELL:${esc(p.mobile)}`);
    if (p.home_phone) lines.push(`TEL;TYPE=HOME:${esc(p.home_phone)}`);
    if (addr && addr !== 'No Address Assigned') lines.push(`ADR;TYPE=HOME:;;${esc(addr)};;;;`);
    lines.push('END:VCARD');

    const blob = new Blob([lines.join('\r\n')], { type: 'text/vcard;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fullName || 'contact'}.vcf`;
    a.click();
    URL.revokeObjectURL(url);
    this.alertSvc.showSuccess(`Exported ${fullName} as a vCard.`);
  }

  private getFormattedAddress(address: AddressType): string {
    const parts: string[] = [];
    const streetParts = [
      address.apt ? `Apt ${address.apt}` : null,
      address.street_num,
      address.street1,
      address.street2,
    ].filter(Boolean);

    const locationParts = [address.city, address.state, address.zip, address.country].filter(Boolean);

    if (streetParts.length) parts.push(streetParts.join(' ').trim());
    if (locationParts.length) parts.push(locationParts.join(', ').trim());

    const formatted = parts.join(', ').trim();
    return formatted || 'No Address Assigned';
  }
}

function without(names: ReadonlySet<PersonSection>, name: PersonSection): ReadonlySet<PersonSection> {
  return new Set([...names].filter((other) => other !== name));
}
