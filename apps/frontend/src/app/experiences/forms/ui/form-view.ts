import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';
import { Component, DestroyRef, effect, inject, input, signal, computed, untracked } from '@angular/core';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@uxcommon/components/icons/icon';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { FormsService } from '../services/forms-service';
import { ListsService } from '../../lists/services/lists-service';
import { UserService } from '../../../services/user.service';
import { MAX_PAGE_SIZE, ONLINE_DONATION_MAX_CENTS, ONLINE_DONATION_MIN_CENTS, type IAuthUser } from '@common';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { Tabs, TabPanel, PcTabOption } from '@uxcommon/components/tabs/tabs';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { environment } from '../../../../environments/environment';
import { AuthService } from '../../../auth/auth-service';
import { donationPageUrl, publicPageUrl } from '../../../shared/public-pages';
import { DonationsService } from '../../../services/api/donations-service';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { injectRecordNavigation } from '@frontend/services/record-navigation.service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { deleteTitle } from '@frontend/shared/delete-title';
import { CanWriteDirective } from '@uxcommon/write-access';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';
import { SystemMetadata } from '@uxcommon/components/system-metadata/system-metadata';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { type EmbedCode, PublicLinkPanel } from '@uxcommon/components/public-link-panel/public-link-panel';
import { SettingsService } from '../../settings/services/settings-service';
import { DonationFormRenderComponent, type DonationPagePreview } from './donation-render';

/** The page shows its own message, and only while the record is still wanted. */
const QUIET = { skipErrorHandler: true };

@Component({
  selector: 'pc-form-view',
  imports: [
    CanWriteDirective,
    DonationFormRenderComponent,
    EmptyState,
    PublicLinkPanel,
    SystemMetadata,
    DetailItem,
    Section,
    RecordColumns,
    SentenceLabelPipe,
    StatusBadge,
    RouterModule,
    Icon,
    RecordActivities,
    DetailLayout,
    Tabs,
    TabPanel,
    PcDatePipe,
  ],
  templateUrl: './form-view.html',
})
export class FormViewComponent {
  private readonly alertSvc = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly donationsSvc = inject(DonationsService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly formsSvc = inject(FormsService);
  private readonly listsSvc = inject(ListsService);
  private readonly route = inject(ActivatedRoute);
  private readonly userService = inject(UserService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly settings = inject(SettingsService);

  readonly id = input.required<string>();
  protected readonly recordNav = injectRecordNavigation('form', this.id);
  protected readonly _loading = createLoadingGate();
  private readonly _requestGuard = createRequestGuard(inject(DestroyRef));
  protected readonly formRecord = signal<Awaited<ReturnType<FormsService['getById']>> | null>(null);

  /** The form on screen. While the next one loads, `id()` already names that next one. */
  protected readonly recordId = computed<string | null>(() => {
    const record = this.formRecord();
    return record?.id == null ? null : String(record.id);
  });

  /** What was given through this page. Null while it is not known. */
  protected readonly giftTotals = signal<{ gifts: string; raised: string } | null>(null);

  /** Null while it is not known. */
  protected readonly submissionsCount = signal<number | null>(null);
  /** The server deletes only a draft that nobody has answered. Every other page can be archived. */
  protected readonly canDelete = computed(() => this.formRecord()?.status === 'draft' && this.submissionsCount() === 0);
  protected readonly canArchive = computed(() => {
    const record = this.formRecord();
    return (
      record != null &&
      record.status !== 'archived' &&
      // Until the number of responses has arrived, it is not known which of the two a draft gets.
      !(record.status === 'draft' && (this._loading.active() || this.submissionsCount() === 0))
    );
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Donations', route: '/donations' },
    { label: 'Donation pages', route: '/donations/pages' },
    { label: this.formRecord()?.name || 'Donation page' },
  ]);
  protected readonly availableLists = signal<Array<{ id: string; name: string }>>([]);
  protected readonly users = signal<IAuthUser[]>([]);
  /** Named in the preview of an archived page. The real name replaces the default once the settings are read. */
  protected readonly orgName = signal('Your organization');
  private readonly router = inject(Router);
  private readonly usersById = computed(() => new Map(this.users().map((user) => [String(user.id), user])));

  // Active tab state
  /** The open tab, kept in the address. */
  protected readonly tabs = injectTabInAddress(['targetActions', 'fieldsPreview', 'activity']);

  protected readonly formTabs = computed<PcTabOption[]>(() => [
    { id: 'targetActions', label: 'Target lists & actions' },
    { id: 'fieldsPreview', label: 'Preview' },
    // Activity is the record's history — last tab in every view.
    { id: 'activity', label: 'Activity' },
  ]);

  protected readonly selectedFields = computed(() => {
    const record = this.formRecord();
    if (!record) return [];
    if (record.fields) {
      return Array.isArray(record.fields) ? record.fields : JSON.parse(String(record.fields));
    }
    return ['first_name', 'last_name', 'email', 'mobile', 'notes'];
  });

  /** What the preview draws. The record types `form_type` as any string; a page here takes gifts. */
  protected readonly previewForm = computed<DonationPagePreview | null>(() => {
    const record = this.formRecord();
    if (!record) return null;
    return {
      name: record.name,
      description: record.description,
      form_type: record.form_type === 'recurring_donation' ? 'recurring_donation' : 'donation',
    };
  });

  protected readonly targetListsNames = computed(() => {
    const record = this.formRecord();
    if (!record || !record.target_lists) return [];
    const listIds: string[] = Array.isArray(record.target_lists)
      ? record.target_lists
      : JSON.parse(record.target_lists || '[]');

    return listIds.map((id) => this.availableLists().find((l) => l.id === id)?.name).filter(Boolean) as string[];
  });

  protected readonly embedSnippet = computed(() => {
    const record = this.formRecord();
    if (!record || !this.id()) return '';
    const apiOrigin = environment.apiUrl.replace(/\/$/, '');
    const fields = this.selectedFields();
    const isDonation = record.form_type === 'donation';
    const isRecurring = record.form_type === 'recurring_donation';
    const isAnyDonation = isDonation || isRecurring;

    const addressFields = isAnyDonation
      ? `
  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Street address *</label>
    <input type="text" name="street1" placeholder="123 Main St" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>
  <div style="display: grid; grid-template-columns: 2fr 1fr; gap: 8px; margin-bottom: 12px;">
    <div>
      <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">City *</label>
      <input type="text" name="city" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
    </div>
    <div>
      <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Zip / postal code *</label>
      <input type="text" name="zip" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
    </div>
  </div>
  <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px;">
    <div>
      <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">State / province *</label>
      <input type="text" name="state" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
    </div>
    <div>
      <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Country *</label>
      <input type="text" name="country" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
    </div>
  </div>`
      : '';

    const amountField = isDonation
      ? `
  <div style="margin-bottom: 16px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Donation amount ($) *</label>
    <input type="number" name="amount" min="${ONLINE_DONATION_MIN_CENTS / 100}" max="${ONLINE_DONATION_MAX_CENTS / 100}" step="0.01" placeholder="50" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>`
      : isRecurring
        ? `
  <div style="margin-bottom: 16px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Monthly amount ($) *</label>
    <input type="number" name="monthly_amount" min="${ONLINE_DONATION_MIN_CENTS / 100}" max="${ONLINE_DONATION_MAX_CENTS / 100}" step="0.01" placeholder="25" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
    <small style="font-size: 12px; color: #666;">You will be billed this amount every month.</small>
  </div>`
        : '';

    const submitLabel = isRecurring ? 'Give monthly' : isDonation ? 'Donate' : 'Subscribe';

    return `<!-- pplCRM Embeddable Form -->
<form action="${apiOrigin}/api/forms/submit/${this.formRecord()?.slug ?? ''}?t=${encodeURIComponent(this.auth.getUser()?.tenant_slug ?? '')}" method="POST" style="max-width: 400px; font-family: sans-serif;">
  <input type="text" name="_hp" style="display:none !important" tabindex="-1" autocomplete="off" />
${
  fields.includes('first_name') || isAnyDonation
    ? `  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">First name${isAnyDonation ? ' *' : ''}</label>
    <input type="text" name="first_name" placeholder="First name"${isAnyDonation ? ' required' : ''} style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>`
    : ''
}${
      fields.includes('last_name') || isAnyDonation
        ? `\n  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Last name${isAnyDonation ? ' *' : ''}</label>
    <input type="text" name="last_name" placeholder="Last name"${isAnyDonation ? ' required' : ''} style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>`
        : ''
    }
  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Email address *</label>
    <input type="email" name="email" placeholder="you@example.com" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>${
    !isAnyDonation && fields.includes('mobile')
      ? `\n  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Mobile phone</label>
    <input type="text" name="mobile" placeholder="Phone number" style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>`
      : ''
  }${
    !isAnyDonation && fields.includes('notes')
      ? `\n  <div style="margin-bottom: 16px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Notes</label>
    <textarea name="notes" placeholder="How can we help?" rows="3" style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box; resize: vertical;"></textarea>
  </div>`
      : ''
  }${addressFields}${amountField}
  <button type="submit" style="background-color: #0ea5e9; color: white; padding: 10px 16px; border: none; border-radius: 4px; font-weight: 600; cursor: pointer; width: 100%;">${submitLabel}</button>
</form>`;
  });

  protected readonly embedCodes = computed<EmbedCode[]>(() => {
    const code = this.embedSnippet();
    if (!code) return [];
    return [
      {
        label: 'Donation form',
        code,
        hint: 'Paste this into your own website. A donor may be asked to pass a security check on our site before the payment.',
      },
    ];
  });

  /** Why donors cannot open the page yet; empty when they can. */
  protected readonly linkUnavailable = computed(() =>
    this.formRecord()?.status === 'draft'
      ? 'This page is a draft. Edit it and set its status to Published to open it to donors.'
      : '',
  );

  protected readonly formUrl = computed(() => {
    const record = this.formRecord();
    if (!record?.slug) return '';
    const tenantSlug = this.auth.getUser()?.tenant_slug;
    // Donation forms keep the server-rendered page (Stripe checkout); standard forms live on the
    // /f/:slug SPA page on the tenant subdomain.
    if (record.form_type === 'donation' || record.form_type === 'recurring_donation') {
      return donationPageUrl(tenantSlug, record.slug);
    }
    return publicPageUrl(tenantSlug, `f/${record.slug}`);
  });

  constructor() {
    effect(() => {
      const currentId = this.id();
      void untracked(() => this.loadAllData(currentId));
    });

    // Load users
    this.userService
      .getUsers()
      .then((u) => this.users.set(u))
      .catch(() => void 0);

    void this.loadOrgName();
  }

  private async loadOrgName(): Promise<void> {
    try {
      await this.settings.load();
      const name = this.settings.getValue<string>('organization.name', '');
      if (name) this.orgName.set(name);
    } catch {
      // The preview keeps its default name.
    }
  }

  protected async loadAllData(id: string) {
    const isCurrent = this._requestGuard.begin();
    using _ = this._loading.begin();
    try {
      // 1. Load Form details
      const record = await this.formsSvc.getById(id, QUIET);
      if (!isCurrent()) return; // superseded — do not land stale data
      if (this.recordId() !== id) {
        // Never the previous form's numbers.
        this.submissionsCount.set(null);
        this.giftTotals.set(null);
      }
      this.formRecord.set(record);
      // Not waited for: the page is complete without them.
      void this.loadGiftTotals(id, isCurrent);
    } catch (err) {
      if (!isCurrent()) return;
      // The address already names this record, so the previous one must not stay on screen.
      if (this.recordId() !== id) this.formRecord.set(null);
      if (getServerErrorCode(err) === 'NOT_FOUND') this.formRecord.set(null);
      else this._loading.fail(loadFailureReason(err));
      // With nothing on screen the page itself says it.
      if (this.formRecord()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t refresh this donation page. Try again.'));
      }
      return;
    }

    try {
      // 2. Load available Lists to resolve list names
      const result = await this.listsSvc.getAll({ startRow: 0, endRow: MAX_PAGE_SIZE }, QUIET);
      if (!isCurrent()) return;
      const rows = Array.isArray(result?.rows) ? result.rows : [];
      this.availableLists.set(
        rows.map((row) => ({
          id: String(row['id']),
          name: String(row['name']),
        })),
      );

      // 3. Load submissions count
      const subCount = await this.formsSvc.getSubmissionsCount(id);
      if (!isCurrent()) return;
      this.submissionsCount.set(subCount);
    } catch (err) {
      if (!isCurrent()) return;
      this.alertSvc.showError(
        getUserErrorMessage(err, 'We couldn’t load the lists and some page details. Refresh the page to try again.'),
      );
    }
  }

  private async loadGiftTotals(id: string, isCurrent: () => boolean): Promise<void> {
    try {
      const rows = await this.donationsSvc.getPageTotals();
      if (!isCurrent()) return;
      const page = rows.find((row) => row.webFormId === id);
      const amounts = (page?.byCurrency ?? []).map((row) => ({ currency: row.currency, cents: row.totalCents }));
      this.giftTotals.set({ gifts: String(page?.giftCount ?? 0), raised: this.money.formatTotals(amounts) });
    } catch {
      if (isCurrent()) this.giftTotals.set(null);
    }
  }

  protected retry(): void {
    void this.loadAllData(this.id());
  }

  protected editForm() {
    this.recordNav.openEdit(this.recordId());
  }

  protected async deleteForm() {
    // Read before the question: the page can move to another form while it is open.
    const id = this.recordId();
    if (!id) return;
    const backRoute: string = this.route.snapshot.data['backRoute'] ?? '/forms';
    const confirmed = await this.dialogs.confirm({
      title: deleteTitle('donation page', this.formRecord()?.name),
      message: 'This draft has not received any gifts. Deleting it cannot be undone.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      // Guarded verb: refuses anything but a zero-response draft (unlike the generic CRUD delete).
      await this.formsSvc.deleteDraft(id);
      this.formsSvc.triggerRefresh();
      this.alertSvc.showSuccess('Donation page deleted');
      await this.router.navigate([backRoute]);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t delete the donation page. Try again.'));
    }
  }

  /** Archiving needs no question: it is undone by choosing another status on the edit page. */
  protected async archiveForm(): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    using _ = this._loading.begin();
    try {
      const page = await this.formsSvc.archive(id);
      this.formsSvc.triggerRefresh();
      this.alertSvc.showSuccess(`Archived “${page.name}”. The public page now says that it is closed.`);
      if (this.recordId() === id) await this.loadAllData(id);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t archive the donation page. Try again.'));
    }
  }

  protected getCreatedAt(): Date | null {
    const date = this.formRecord()?.created_at;
    return date ? new Date(date) : null;
  }

  protected getUpdatedAt(): Date | null {
    const date = this.formRecord()?.updated_at;
    return date ? new Date(date) : null;
  }

  protected getUserName(id: string | null | undefined): string {
    if (!id) return '?';
    return this.usersById().get(String(id))?.first_name ?? '?';
  }
}
