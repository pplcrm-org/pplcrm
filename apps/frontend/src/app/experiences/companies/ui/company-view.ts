import type { RouterOutputs } from '../../../services/api/trpc-types';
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
import { Router, RouterModule } from '@angular/router';
import type { InteractionType } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@icons/icon';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { LogInteraction } from '@experiences/activity/ui/log-interaction/log-interaction';
import { LogInteractionWindow } from '@experiences/activity/ui/log-interaction/log-interaction-window';
import { PeopleInCompany } from './people-in-company';
import { CompaniesService } from '../services/companies-service';
import { AuthService } from '../../../auth/auth-service';
import { workspaceLooksUpCompanies } from '../../../auth/workspace-access';
import { PlanNotice } from '../../../shared/components/plan-notice';
import { UserService } from '../../../services/user.service';
import { PersonsService } from '../../persons/services/persons-service';
import { replaceAddress } from '../../../routing/replace-address';
import { RecordListsService } from '../../../services/record-lists.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { Tabs as PcTabs, TabPanel, PcTabOption } from '@uxcommon/components/tabs/tabs';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { SystemMetadata } from '@uxcommon/components/system-metadata/system-metadata';
import { CanWriteDirective, ReadOnlyDirective } from '@uxcommon/write-access';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { deleteTitle } from '@frontend/shared/delete-title';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { countOf } from '@uxcommon/number-text';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Section } from '@uxcommon/components/section/section';

/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-company-view',
  imports: [
    PlanNotice,
    LoadingBlock,
    Section,
    RecordColumns,
    PcDatePipe,
    ReadOnlyDirective,
    CanWriteDirective,
    RouterModule,
    PeopleInCompany,
    RecordActivities,
    LogInteraction,
    LogInteractionWindow,
    DetailLayout,
    PcTabs,
    TabPanel,
    DetailItem,
    SystemMetadata,
    Icon,
    StatusBadge,
  ],
  templateUrl: './company-view.html',
})
export class CompanyView {
  readonly id = input.required<string>();

  protected readonly recordNav = injectRecordNavigation('company', this.id);
  protected readonly activityFeed = viewChild(RecordActivities);
  private readonly interactionWindow = viewChild(LogInteractionWindow);

  private readonly auth = inject(AuthService);
  private readonly alertSvc = inject(AlertService);
  private readonly companiesSvc = inject(CompaniesService);
  private readonly personsSvc = inject(PersonsService);
  private readonly recordLists = inject(RecordListsService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly userService = inject(UserService);
  private readonly dialogs = inject(ConfirmDialogService);

  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard(inject(DestroyRef));

  protected readonly company = signal<RouterOutputs['companies']['getById'] | null>(null);

  /** The company on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.company();
    return record?.id == null ? null : String(record.id);
  });

  /** Null until the count of the company on screen is known. */
  protected readonly employeeCount = signal<number | null>(null);

  // Tabbed right column (matches person view): People is the default tab.
  /** The open tab, kept in the address. */
  protected readonly tabs = injectTabInAddress(['people', 'about', 'activity']);
  protected readonly companyTabs = computed<PcTabOption[]>(() => [
    { id: 'people', label: 'People', badge: this.employeeCount() || undefined },
    { id: 'about', label: 'About' },
    // Activity is the record's history — last tab in every view.
    { id: 'activity', label: 'Activity' },
  ]);

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Companies', route: '/companies' },
    { label: this.company()?.name || 'Company' },
  ]);

  private readonly usersResource = resource({
    loader: () => this.userService.getUsers(),
  });
  // hasValue(): reading the value of a failed request throws, and that stops the whole page from being drawn.
  private readonly usersById = computed(
    () => new Map((this.usersResource.hasValue() ? this.usersResource.value() : []).map((x) => [x.id, x])),
  );

  /** Up-to-two-letter initials for the header avatar (e.g. "HC" for Harborview Clinic). */
  protected readonly initials = computed(() => {
    const name = this.company()?.name || '';
    if (!name) return '?';
    return name
      .split(' ')
      .slice(0, 2)
      .map((w: string) => w[0] ?? '')
      .join('')
      .toUpperCase();
  });

  protected readonly enriching = signal(false);

  protected readonly isEnriched = computed(() => {
    const rawEnrichment = this.company()?.enrichment;
    if (!rawEnrichment) return false;

    let enrichment: { google_enriched?: unknown } | null;

    try {
      enrichment = typeof rawEnrichment === 'string' ? JSON.parse(rawEnrichment) : rawEnrichment;
    } catch {
      return false;
    }
    return !!enrichment?.google_enriched;
  });

  /** Header subtitle — industry · people count (§7). Parts drop out honestly when absent. */
  protected readonly subtitle = computed(() => {
    const parts: string[] = [];
    const industry = this.company()?.industry;
    if (industry) parts.push(industry);
    const n = this.employeeCount();
    if (n !== null) parts.push(countOf(n, 'person', 'people'));
    return parts.join(' · ');
  });

  /** The plan includes company lookups. Without them the page offers none: the server would refuse. */
  protected readonly canLookUp = computed(() => workspaceLooksUpCompanies(this.auth.getUserSignal()()));

  /** §7 header button label: "Re-check Google" once enriched, else "Enrich". */
  protected readonly enrichLabel = computed(() => (this.isEnriched() ? 'Re-check Google' : 'Enrich'));

  constructor() {
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.loadAllData(currentId));
    });
  }

  protected retry(): void {
    void this.loadAllData(this.id());
  }

  protected async loadAllData(id: string) {
    const isCurrent = this._requestGuard.begin();
    using _ = this._loading.begin();
    try {
      // 1. Load company details (triggers Google enrichment job on backend)
      const data = await this.companiesSvc.getById(id, QUIET);
      if (!isCurrent()) return;
      if (this.recordId() !== id) this.employeeCount.set(null);
      this.company.set(data);
      // Spec §1: the address bar shows the record slug, never the internal id.
      // Cosmetic swap only — route param, record-nav pager and breadcrumbs keep the numeric id.
      if (typeof data?.slug === 'string' && data.slug.length > 0) {
        replaceAddress(this.location, `/companies/${data.slug}`);
      }

      // 2. Load employee count via dedicated count endpoint (no row data fetched)
      const count = await this.personsSvc.countByCompanyId(id);
      if (!isCurrent()) return;
      this.employeeCount.set(count);
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this record, so the previous one must not stay on screen.
      if (this.recordId() !== id) {
        this.company.set(null);
        this.employeeCount.set(null);
      }
      if (this.company()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t refresh this company. Try again.'));
      } else if (getServerErrorCode(err) !== 'NOT_FOUND') {
        // With nothing on screen the page itself says it, with a way to try again.
        this._loading.fail(loadFailureReason(err));
      }
    }
  }

  protected logInteraction(type: InteractionType): void {
    this.interactionWindow()?.open(type);
  }

  /** Refresh the activity feed after a logged interaction. */
  protected onInteractionLogged(): void {
    this.activityFeed()?.loadActivities();
  }

  protected editCompany() {
    this.recordNav.openEdit(this.recordId());
  }

  /** §7 Enrich / Re-check Google — queues the Places lookup background job. */
  protected async enrichCompany() {
    const id = this.recordId();
    if (!id || this.enriching()) return;
    this.enriching.set(true);
    try {
      await this.companiesSvc.enrich(id, this.isEnriched());
      this.alertSvc.showSuccess('Enrichment queued. Fields fill in the background.');
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t start the enrichment. Try again.'));
    } finally {
      this.enriching.set(false);
    }
  }

  protected async deleteCompany() {
    // Read before the question: the page can move to another company while it is open.
    const id = this.recordId();
    if (!id) return;
    const confirmed = await this.dialogs.confirm({
      title: deleteTitle('company', this.company()?.name),
      message: 'Employees keep their person records. Only the employer grouping clears.',
      variant: 'danger',
      confirmText: 'Delete company',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      await this.companiesSvc.delete(id);
      this.recordLists.reload('companies');
      this.alertSvc.showSuccess('Company deleted');
      await this.router.navigate(['/companies']);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the company. Try again.');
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
}
