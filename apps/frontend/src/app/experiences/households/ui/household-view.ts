import { Location } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { APPROXIMATE_ADDRESS, type IAuthUser, type InteractionType } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@icons/icon';
import { PcMap } from '@uxcommon/components/map/map';
import type { PcMapMarker } from '@uxcommon/components/map/map-types';
import { GeocodeRetry, type GeocodeRetryResult } from './geocode-retry';
import { HouseholdDoNotContact } from './household-do-not-contact';
import { GeocodeChip } from '@uxcommon/components/geocode-chip/geocode-chip';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { LogInteraction } from '@experiences/activity/ui/log-interaction/log-interaction';
import { LogInteractionWindow } from '@experiences/activity/ui/log-interaction/log-interaction-window';
import { PeopleInHousehold } from '../../persons/ui/people-in-household';
import { AuthService } from '../../../auth/auth-service';
import { addressLookupTiming } from '../../../auth/workspace-access';
import { UserService } from '../../../services/user.service';
import type { Selectable } from 'kysely';
import { HouseholdsService } from '../services/households-service';
import {
  electoralAreaSuffix,
  readHouseholdAreas,
  readPrimaryElectoralArea,
  seatStatusLabelFor,
  isWaitingForDailyLimit,
} from '../services/household-areas';
import { Households } from '../../../../../../../libs/common/src/lib/kysely.models';
import { replaceAddress } from '../../../routing/replace-address';
import { RecordListsService } from '../../../services/record-lists.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { YardSignStanding } from '../../deliveries/ui/yard-sign-standing';
import { Tabs as PcTabs, TabPanel, PcTabOption } from '@uxcommon/components/tabs/tabs';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { deleteTitle } from '@frontend/shared/delete-title';
import { CAN_WRITE, CanWriteDirective, ReadOnlyDirective } from '@uxcommon/write-access';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';

type LastCanvass = { knocked_at: Date; canvasser_name: string | null; outcome: string } | null;

/** How long to wait before each look whether the address of this household was found. Normally it takes seconds. */
const LOOKUP_CHECKS_MS = [2_000, 3_000, 5_000, 10_000, 20_000, 40_000];

const NO_ADDRESS = 'No Address Assigned';

/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-household-view',
  imports: [
    StatusBadge,
    EmptyState,
    DetailItem,
    Section,
    RecordColumns,
    CanWriteDirective,
    ReadOnlyDirective,
    RouterModule,
    PeopleInHousehold,
    Icon,
    RecordActivities,
    LogInteraction,
    LogInteractionWindow,
    DetailLayout,
    PcTabs,
    TabPanel,
    PcMap,
    GeocodeChip,
    GeocodeRetry,
    HouseholdDoNotContact,
    YardSignStanding,
    PcDatePipe,
  ],
  templateUrl: './household-view.html',
})
export class HouseholdView {
  readonly id = input.required<string>();

  protected readonly recordNav = injectRecordNavigation('household', this.id);
  protected readonly activityFeed = viewChild(RecordActivities);
  private readonly interactionWindow = viewChild(LogInteractionWindow);

  private readonly dates = inject(DateFormatService);
  private readonly alertSvc = inject(AlertService);
  private readonly userService = inject(UserService);
  private readonly householdsSvc = inject(HouseholdsService);
  private readonly personsSvc = inject(PersonsService);
  private readonly recordLists = inject(RecordListsService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly user = inject(AuthService).getUserSignal();
  private readonly canWrite = inject(CAN_WRITE);
  private readonly dialogSvc = inject(ConfirmDialogService);
  protected readonly campaignContext = inject(CampaignContextService);
  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard(inject(DestroyRef));
  protected readonly household = signal<Selectable<Households> | null>(null);

  /** The household on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.household();
    return record?.id == null ? null : String(record.id);
  });

  protected readonly waitingForDailyLimit = computed(() => isWaitingForDailyLimit(this.household()));
  protected readonly approximate = computed(() => this.household()?.type === APPROXIMATE_ADDRESS);
  protected readonly hasUnconfirmedArea = computed(() =>
    readHouseholdAreas(this.household()).some((a) => a.unconfirmed),
  );

  /** Show the new location status; nothing else on the page changes, so unsaved edits stay. */
  protected onLookupQueued(result: GeocodeRetryResult): void {
    this.household.update((h) => (h ? { ...h, ...result } : h));
  }

  /** The mark is gone. The page may show another household by now, which keeps its own. */
  protected onDoNotContactCleared(id: string): void {
    if (this.recordId() !== id) return;
    this.household.update((h) =>
      h ? { ...h, do_not_contact: false, do_not_contact_at: null, do_not_contact_by: null } : h,
    );
    this.activityFeed()?.loadActivities();
  }

  protected readonly users = signal<IAuthUser[]>([]);
  private usersById = new Map<string, IAuthUser>();

  /** Null until the count of the household on screen is known. */
  protected readonly peopleCount = signal<number | null>(null);
  protected readonly lastCanvass = signal<LastCanvass>(null);

  /** Real record id for child lookups — the route param may be a slug. */
  protected readonly householdRecordId = computed(() => {
    const h = this.household();
    return h && !h.is_placeholder ? String(h.id) : null;
  });

  // Tabbed right column (matches person view): Members is the default tab.
  /** The open tab, kept in the address. */
  protected readonly tabs = injectTabInAddress(['members', 'activity']);
  protected readonly householdTabs = computed<PcTabOption[]>(() => [
    { id: 'members', label: 'Members', badge: this.peopleCount() || undefined },
    { id: 'activity', label: 'Activity' },
  ]);

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Households', route: '/households' },
    { label: this.streetLine() },
  ]);

  // Address
  protected readonly addressString = computed(() => {
    const raw = this.household();
    if (!raw) return '';
    if (raw.is_placeholder) return 'People with no addresses';
    if (raw.formatted_address) return raw.formatted_address;

    const parts: string[] = [];
    const streetParts = [raw.apt ? `Apt ${raw.apt}` : null, raw.street_num, raw.street1, raw.street2].filter(Boolean);

    const locationParts = [raw.city, raw.state, raw.zip, raw.country].filter(Boolean);

    if (streetParts.length) parts.push(streetParts.join(' ').trim());
    if (locationParts.length) parts.push(locationParts.join(', ').trim());

    return parts.join(', ').trim() || NO_ADDRESS;
  });

  /**
   * The street part of the address ("160 Cooper Street", "Apt 4 12 Main Street"). It is the page
   * title and the breadcrumb, matching how the Households grid names the record. Falls back to the
   * full address when the record has no structured street fields, and to "Household" while no record
   * is on screen, because nothing is known about the address then.
   */
  protected readonly streetLine = computed(() => {
    const raw = this.household();
    if (!raw) return 'Household';
    if (raw.is_placeholder) return this.addressString();
    const street = [raw.apt ? `Apt ${raw.apt}` : null, raw.street_num, raw.street1, raw.street2]
      .filter(Boolean)
      .join(' ')
      .trim();
    return street || this.addressString();
  });

  /** "Ottawa, ON K2P 0E8": the rest of the address, which leads the header subtitle. */
  protected readonly localityLine = computed(() => {
    const h = this.household();
    if (!h || h.is_placeholder) return '';
    const region = [h.state, h.zip].filter(Boolean).join(' ');
    return [h.city, region].filter(Boolean).join(', ');
  });

  /** Short "City, State" for the map address chip. */
  protected readonly cityLine = computed(() => {
    const h = this.household();
    if (!h) return '';
    return [h.city, h.state].filter(Boolean).join(', ');
  });

  protected readonly hasMap = computed(() => {
    const h = this.household();
    return !!(h && h.lat && h.lng && !h.is_placeholder);
  });

  /** One static, deep-linkable marker for the household's verified location (§6 map card). */
  protected readonly mapMarkers = computed<PcMapMarker[]>(() => {
    const h = this.household();
    if (!h || !h.lat || !h.lng || h.is_placeholder) return [];
    return [{ position: { lat: Number(h.lat), lng: Number(h.lng) }, tooltip: this.addressString() }];
  });

  /**
   * The household's area on the active campaign's own boundary map, e.g. "Ward 4" or
   * "Ottawa Centre", or null when this address has not been placed on a map.
   */
  protected readonly electoralArea = computed<string | null>(() => readPrimaryElectoralArea(this.household()));

  /**
   * The area with the campaign's own word in front of it, unless the area name already says it.
   * "Ward 4" stays as it is; "Ottawa Centre" becomes "Riding Ottawa Centre". Used for the map badge
   * and the header subtitle.
   */
  protected readonly electoralAreaLabel = computed<string | null>(() =>
    electoralAreaSuffix(this.household(), this.campaignContext.seatLabel()),
  );

  /**
   * Whether this address is in the campaign's own territory, in that campaign's own word.
   *
   * Distinct from the area badge, which names the area. This answers the question a candidate
   * actually asks of it. Fetched rather than read off the household record, because the answer
   * depends on which campaign is in context and the record fetch is not campaign-aware.
   */
  protected readonly seatStatus = signal<string | null>(null);
  protected readonly seatStatusLabel = computed<string | null>(() =>
    seatStatusLabelFor(this.seatStatus(), this.campaignContext.seatLabel()),
  );
  protected readonly inSeatTerritory = computed<boolean>(() => this.seatStatus() === 'in');

  /** Quiet on failure: a missing badge is better than an error over a page that otherwise works. */
  private async loadSeatStatus(householdId: string, isCurrent: () => boolean): Promise<void> {
    this.seatStatus.set(null); // never the previous household's answer
    try {
      const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
      const status = await this.householdsSvc.getSeatStatus(householdId, campaignId ?? null);
      if (isCurrent()) this.seatStatus.set(status);
    } catch {
      // Already null.
    }
  }

  /**
   * Header subtitle: "Ottawa, ON K2P 0E8 · Ward 4 · 3 people · Canvassed May 2 by Dana: home" (§6).
   * Parts drop out when absent. The locality is only added when the title is the short street line,
   * so the address is never printed twice.
   */
  protected readonly subtitle = computed(() => {
    const h = this.household();
    if (!h || h.is_placeholder) return null;
    const parts: string[] = [];
    const locality = this.localityLine();
    if (locality && this.streetLine() !== this.addressString()) parts.push(locality);
    const area = this.electoralAreaLabel();
    if (area) parts.push(area);
    const n = this.peopleCount();
    if (n !== null) parts.push(`${n} ${n === 1 ? 'person' : 'people'}`);
    const canvass = this.lastCanvass();
    if (canvass) {
      // The endpoint already returns outcome and canvasser; showing only the date threw them away.
      let line = `Canvassed ${this.formatCanvassDate(canvass.knocked_at)}`;
      if (canvass.canvasser_name) line += ` by ${canvass.canvasser_name}`;
      const outcome = this.knockOutcomeLabel(canvass.outcome);
      if (outcome) line += `: ${outcome}`;
      parts.push(line);
    }
    return parts.join(' · ');
  });

  /** "conversation" reads as "spoke" in a subtitle; other outcomes just drop the underscore. */
  private knockOutcomeLabel(outcome: string | null | undefined): string | null {
    if (!outcome) return null;
    return outcome === 'conversation' ? 'spoke' : outcome.replace(/_/g, ' ');
  }

  constructor() {
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.loadAllData(currentId));
    });

    // Load users for addedby/updatedby display names
    this.userService
      .getUsers()
      .then((u) => {
        this.users.set(u);
        this.usersById = new Map(u.map((x) => [x.id, x]));
      })
      .catch(() => void 0);
  }

  protected retry(): void {
    void this.loadAllData(this.id());
  }

  protected async loadAllData(id: string) {
    const isCurrent = this._requestGuard.begin();
    using _ = this._loading.begin();
    try {
      // 1. Load household details
      const householdData = (await this.householdsSvc.getById(id, QUIET)) as Selectable<Households>;
      if (!isCurrent()) return; // superseded — do not land stale data
      if (this.recordId() !== id) this.clearHeaderFacts();
      this.household.set(householdData);
      void this.loadSeatStatus(id, isCurrent);
      void this.lookUpOpened(id, isCurrent);
      // Spec §1: the address bar shows the record slug, never the internal id.
      // Cosmetic swap only — route param, record-nav pager and breadcrumbs keep the numeric id.
      if (typeof householdData?.slug === 'string' && householdData.slug.length > 0) {
        replaceAddress(this.location, `/households/${householdData.slug}`);
      }

      // 2. Load people count and last-canvass in parallel (both feed the header subtitle).
      const [count, canvass] = await Promise.all([
        this.householdsSvc.getPeopleCount(id),
        this.householdsSvc.getLastCanvass(id).catch(() => null),
      ]);
      if (!isCurrent()) return;
      this.peopleCount.set(count);
      this.lastCanvass.set((canvass as LastCanvass) ?? null);
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this record, so the previous one must not stay on screen.
      if (this.recordId() !== id) {
        this.household.set(null);
        this.clearHeaderFacts();
      }
      if (this.household()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t refresh this household. Try again.'));
      } else if (getServerErrorCode(err) !== 'NOT_FOUND') {
        // With nothing on screen the page itself says it, with a way to try again.
        this._loading.fail(loadFailureReason(err));
      }
    }
  }

  /**
   * On Movement without the Campaign add-on, opening a household is what looks its address up. The pin
   * then appears on this page without a reload. Quiet on failure: the next visit asks again.
   */
  private async lookUpOpened(id: string, isCurrent: () => boolean): Promise<void> {
    const record = this.household();
    const status = record?.geocoding_status;
    const improvable = status === 'success' && this.approximate();
    if (!record || record.is_placeholder || (status !== 'skipped' && status !== 'pending' && !improvable)) return;
    if (!this.canWrite() || addressLookupTiming(this.user()) !== 'when_opened') return;
    try {
      const result = await this.householdsSvc.lookUpOpened(id);
      if (!isCurrent()) return;
      this.onLookupQueued(result);
      // Also over the limit: an official address file may have it, which needs no lookup.
      if (result.geocoding_status === 'pending') await this.awaitPin(id, isCurrent);
    } catch (err) {
      console.error('Failed to look up the address of the open household', err);
    }
  }

  private async awaitPin(id: string, isCurrent: () => boolean): Promise<void> {
    for (const wait of LOOKUP_CHECKS_MS) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (!isCurrent()) return;
      const fresh = (await this.householdsSvc.getById(id, QUIET)) as Selectable<Households>;
      if (!isCurrent()) return;
      if (fresh.geocoding_status === 'pending') {
        this.onLookupQueued({
          geocoding_status: fresh.geocoding_status,
          geocoding_over_limit: isWaitingForDailyLimit(fresh),
        });
        continue;
      }
      this.household.set(fresh);
      void this.loadSeatStatus(id, isCurrent);
      return;
    }
  }

  /** What the header says about one household must not stay for the next. */
  private clearHeaderFacts(): void {
    this.peopleCount.set(null);
    this.lastCanvass.set(null);
  }

  protected logInteraction(type: InteractionType): void {
    this.interactionWindow()?.open(type);
  }

  /** Refresh the "Activity at this door" feed after a logged interaction. */
  protected onInteractionLogged(): void {
    this.activityFeed()?.loadActivities();
  }

  protected editHousehold() {
    this.recordNav.openEdit(this.recordId());
  }

  protected async deleteHousehold() {
    // Read before the question: the page can move to another household while it is open.
    const id = this.recordId();
    if (!id) return;
    const street = this.streetLine();
    const title = deleteTitle('household', street === NO_ADDRESS ? null : street, 'an address');
    using _ = this._loading.begin();
    try {
      // Fetch people belonging to this household
      const people = (await this.personsSvc.getByHouseholdId(id, { columns: ['id'] })) as Array<{ id: string }>;
      const personIds = people.map((p) => p.id);
      const peopleCount = personIds.length;

      if (peopleCount > 0) {
        // Show the 3-option warning dialog
        const choice = await this.dialogSvc.choose<'delete-people' | 'keep-people'>({
          title,
          message:
            peopleCount === 1
              ? '1 person lives in this household.\nWhat would you like to do with this person?'
              : `${peopleCount} people live in this household.\nWhat would you like to do with these people?`,
          variant: 'warning',
          choices: [
            { label: 'Delete people too', value: 'delete-people', variant: 'danger' },
            { label: 'Keep people, just remove their address', value: 'keep-people', variant: 'warning' },
          ],
          cancelText: 'Cancel',
        });

        if (!choice) return; // Handled (user clicked Cancel, so do nothing)

        if (choice === 'keep-people') {
          for (const pid of personIds) {
            await this.personsSvc.removeHousehold(pid);
          }
        } else if (choice === 'delete-people') {
          await this.personsSvc.deleteMany(personIds);
        }
      } else {
        const confirmed = await this.dialogSvc.confirm({
          title,
          message: 'Are you sure you want to delete this household? This action cannot be undone.',
          variant: 'danger',
          confirmText: 'Delete',
        });
        if (!confirmed) return;
      }

      await this.householdsSvc.delete(id);
      this.recordLists.reload('households');
      this.alertSvc.showSuccess('Household deleted');
      await this.router.navigate(['/households']);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the household. Try again.');
      this.alertSvc.showError(message);
    }
  }

  /** Compact "Canvassed May 2" style date for the header subtitle. */
  private formatCanvassDate(value: Date | string): string {
    return this.dates.format(value, 'short');
  }

  protected getUserName(id: string | null | undefined): string {
    if (!id) return '?';
    return this.usersById.get(String(id))?.first_name ?? '?';
  }
}
