import type { RouterOutputs } from '../../../services/api/trpc-types';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { form, validateStandardSchema } from '@angular/forms/signals';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { Icon as PcIcon } from '@icons/icon';
import { CompanyInputObj } from '../../../../../../../libs/common/src';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { AuthService } from '../../../auth/auth-service';
import { workspaceLooksUpCompanies } from '../../../auth/workspace-access';
import { CompaniesService } from '../services/companies-service';
import { PersonsService } from '../../persons/services/persons-service';
import { RecordListsService } from '../../../services/record-lists.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DetailHeader as PcDetailHeader } from '@uxcommon/components/detail-header/detail-header';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { StatusBadge as PcStatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { Card as PcCard } from '@uxcommon/components/card/card';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { changedValues } from '../../../shared/changed-values';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

const EMPTY_FORM = {
  name: '',
  description: '',
  website: '',
  industry: '',
  email: '',
  phone: '',
  notes: '',
};

@Component({
  selector: 'pc-company-form',
  imports: [
    PcNumberPipe,
    LoadFailed,
    LoadingBlock,
    PcInput,
    PcTextarea,
    PcIcon,
    RouterModule,
    PcDetailHeader,
    PcStatusBadge,
    PcCard,
  ],
  templateUrl: './company-form.html',
})
export class CompanyForm {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly auth = inject(AuthService);
  private readonly alertSvc = inject(AlertService);
  private readonly companiesSvc = inject(CompaniesService);
  private readonly personsSvc = inject(PersonsService);
  private readonly recordLists = inject(RecordListsService);
  private readonly router = inject(Router);
  private readonly dialogs = inject(ConfirmDialogService);

  private readonly _loading = createLoadingGate();
  private readonly requestGuard = createRequestGuard(inject(DestroyRef));
  private readonly lookupGuard = createRequestGuard(inject(DestroyRef));
  private readonly nameCheckGuard = createRequestGuard(inject(DestroyRef));

  /** Disables Save immediately on click — the loading gate stays false for its first
   *  300ms by design, which would leave a double-click window. */
  protected readonly saving = signal(false);

  protected readonly company = signal<RouterOutputs['companies']['getById'] | null>(null);
  /**
   * The stored company this form shows, and the only one it may change. The router keeps the form when
   * the address changes to another company, so the address can already name one that has not loaded.
   */
  private readonly recordId = computed<string | null>(() => {
    const id: unknown = this.company()?.id;
    return id == null ? null : String(id);
  });
  /** The fields as loaded or last saved. A save sends the differences. */
  private stored: typeof EMPTY_FORM | null = null;
  protected readonly loadFailed = signal(false);
  /** The server's reason, when it refused. */
  protected readonly loadFailedReason = signal<string | null>(null);

  /** People employed here — feeds the Overview rail (§7). */
  protected readonly employeeCount = signal(0);

  /** Whether Google enrichment has run, for the Overview status badge. */
  protected readonly isEnriched = computed(() => {
    const raw = this.company()?.enrichment;
    if (!raw) return false;
    try {
      const enrichment = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return !!enrichment.google_enriched;
    } catch {
      return false;
    }
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const companies: PcBreadcrumb = { label: 'Companies', route: '/companies' };
    const id = this.company()?.id;
    if (id) {
      return [
        companies,
        { label: this.company()?.name || 'Company', route: ['/companies', String(id)] },
        { label: 'Edit' },
      ];
    }
    return [companies, { label: this.isNewMode() ? 'New company' : 'Edit company' }];
  });

  protected readonly payload = signal({ ...EMPTY_FORM });

  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, CompanyInputObj);
  });
  protected readonly unsavedChanges = injectUnsavedChanges(this.form, this.payload);
  protected id = input<string>();
  protected isLoading = this._loading.visible;

  public mode = input<'new' | 'edit'>('edit');
  protected readonly isNewMode = computed(() => this.mode() === 'new' || !this.id());
  /** The address names a company that is not in the form yet. */
  protected readonly waitingForRecord = computed(() => !!this.id() && !this.company());

  /** The plan includes company lookups, so a new company's blank fields can be filled in. */
  private readonly canLookUp = computed(() => workspaceLooksUpCompanies(this.auth.getUserSignal()()));

  protected readonly descriptionHint = computed(() =>
    this.canLookUp()
      ? 'Shown on the company page. If you leave it empty, it is filled in from Google.'
      : 'Shown on the company page.',
  );

  /** True while an add-time Google lookup is in flight (shows an inline hint). */
  protected readonly lookingUp = signal(false);
  /** True when another company already uses this name (advisory hint, not a block). */
  protected readonly duplicateName = signal(false);
  /** Last name we looked up, so repeated blurs on the same name don't re-hit Google. */
  private lastLookedUpName = '';

  private static readonly MIN_LOOKUP_NAME_LENGTH = 2;

  constructor() {
    effect(() => {
      this.id();
      void untracked(() => this.loadOnInit());
    });
  }

  /** Runs for the first company and again for every other company the address changes to. */
  protected async loadOnInit(): Promise<void> {
    const isCurrent = this.requestGuard.begin();
    this.company.set(null);
    this.loadFailed.set(false);
    this.employeeCount.set(0);
    this.nameCheckGuard.begin();
    this.duplicateName.set(false);
    this.payload.set({ ...EMPTY_FORM });
    this.form().reset();

    const id = this.id();
    if (id) await this.loadCompany(id, isCurrent);
    if (this.isNewMode()) {
      const state = window.history.state;
      if (state && state.cloneData) {
        const data = state.cloneData;
        this.payload.set({
          name: data.name ? `${data.name} (Copy)` : '',
          description: data.description ?? '',
          website: data.website ?? '',
          industry: data.industry ?? '',
          email: data.email ?? '',
          phone: data.phone ?? '',
          notes: data.notes ?? '',
        });
      }
    }
  }

  private async loadCompany(id: string, isCurrent: () => boolean): Promise<void> {
    using _ = this._loading.begin();
    try {
      const data = await this.companiesSvc.getById(id, { skipErrorHandler: true });
      if (!isCurrent()) return;
      if (!data) throw new Error('The server sent no company');
      this.company.set(data);
      this.payload.set({
        name: data.name ?? '',
        description: data.description ?? '',
        website: data.website ?? '',
        industry: data.industry ?? '',
        email: data.email ?? '',
        phone: data.phone ?? '',
        notes: data.notes ?? '',
      });
      this.stored = this.payload();
      this.form().reset();
      const employees = await this.personsSvc.countByCompanyId(id).catch(() => 0);
      if (isCurrent()) this.employeeCount.set(employees);
    } catch (err) {
      console.error('Failed to load company details:', err);
      if (!isCurrent()) return;
      this.loadFailedReason.set(loadFailureReason(err) ?? null);
      this.loadFailed.set(true);
    }
  }

  /**
   * On name blur in the New Company form, ask Google Places for this company and
   * pre-fill only the fields the user left blank. Non-blocking and best-effort:
   * enrichment is a convenience, so a failed lookup never interrupts adding a
   * company. Auto-filled values are shown for the user to review and edit before
   * saving — nothing is persisted until they hit Create.
   */
  protected onNameBlur(): void {
    const name = this.payload().name.trim();
    if (name.length < CompanyForm.MIN_LOOKUP_NAME_LENGTH) {
      this.nameCheckGuard.begin();
      this.duplicateName.set(false);
      return;
    }
    // Duplicate check runs in both new and edit modes; Google auto-fill is new-only.
    void this.checkDuplicateName(name);
    if (this.isNewMode() && this.canLookUp()) {
      void this.runNameLookup(name);
    }
  }

  /** Advisory duplicate-name check — updates the hint, never blocks saving. */
  private async checkDuplicateName(name: string): Promise<void> {
    const isCurrent = this.nameCheckGuard.begin();
    try {
      const exists = await this.companiesSvc.checkNameExists(name, this.id());
      if (isCurrent()) this.duplicateName.set(exists);
    } catch (err) {
      if (!isCurrent()) return;
      // Best-effort: a failed check just hides the hint, never blocks the form.
      console.error('Duplicate company-name check failed:', err);
      this.duplicateName.set(false);
    }
  }

  private async runNameLookup(name: string): Promise<void> {
    if (name === this.lastLookedUpName) return;
    this.lastLookedUpName = name;

    const isCurrent = this.lookupGuard.begin();
    this.lookingUp.set(true);
    try {
      const result = await this.companiesSvc.lookupEnrichment(name);
      if (!isCurrent()) return;
      const current = this.payload();
      if (current.name.trim() !== name) {
        // An answer about another company. The name may be typed again, and is then looked up again.
        this.lastLookedUpName = '';
        return;
      }
      const next = { ...current };
      const filled: string[] = [];
      if (!current.website.trim() && result.website) {
        next.website = result.website;
        filled.push('website');
      }
      if (!current.phone.trim() && result.phone) {
        next.phone = result.phone;
        filled.push('phone');
      }
      if (!current.industry.trim() && result.industry) {
        next.industry = result.industry;
        filled.push('industry');
      }
      if (!current.description.trim() && result.description) {
        next.description = result.description;
        filled.push('description');
      }
      if (filled.length > 0) {
        this.payload.set(next);
        this.alertSvc.showSuccess(`Filled in ${filled.join(', ')} from Google. Review before saving`);
      }
    } catch (err) {
      // Best-effort only: never block adding a company on a Google lookup.
      console.error('Google company lookup failed:', err);
    } finally {
      if (isCurrent()) this.lookingUp.set(false);
    }
  }

  protected async deleteCompany() {
    const id = this.recordId();
    if (!id) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Delete company',
      message: 'Are you sure you want to delete this company? This action cannot be undone.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      await this.companiesSvc.delete(id);
      this.recordLists.reload('companies');
      this.alertSvc.showSuccess('Company deleted');
      if (this.recordId() !== id) return;
      this.form().reset(); // there is nothing left to save, so leaving must not ask
      await this.router.navigate(['/companies']);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the company. Try again.');
      this.alertSvc.showError(message);
    }
  }

  public canDeactivate(): Promise<boolean> {
    // stayPut: the router is already navigating away, so the guard-time save must not navigate.
    return this.unsavedChanges.confirmDiscardIfDirty(this.company()?.name || 'this company', () =>
      this.save(undefined, true),
    );
  }

  protected async save(done?: (() => unknown) | Event, stayPut = false): Promise<boolean> {
    if (done instanceof Event) {
      done.preventDefault();
    }
    if (this.saving()) return false;
    // Without the stored values every field would be sent, and an empty form would erase the record.
    if (this.waitingForRecord()) {
      this.alertSvc.showError('This company has not loaded, so nothing was saved. Reload the page and try again.');
      return false;
    }
    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }
    const raw = this.payload();
    const editing = this.recordId();
    const changes = changedValues(this.stored, raw);
    if (editing && Object.keys(changes).length === 0) {
      await this.closeForm(editing, done, stayPut);
      return true;
    }

    this.saving.set(true);
    using _ = this._loading.begin();
    try {
      if (editing) {
        await this.companiesSvc.update(editing, changes);
      } else {
        await this.companiesSvc.add(raw);
      }
      this.recordLists.reload('companies');
      this.alertSvc.showSuccess(editing ? 'Company updated.' : 'Company added.');
      // The form can show another company by now: it stays open, with what was typed for that one.
      if (this.recordId() !== editing) return true;
      this.stored = raw;
      await this.closeForm(editing, done, stayPut);
      return true;
    } catch (err: unknown) {
      const message = getUserErrorMessage(err, 'We couldn’t save the company. Try again.');
      this.alertSvc.showError(message);
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  /** Leaves the page after a save, or after Save on a company in which nothing changed. */
  private async closeForm(
    editing: string | null,
    done: (() => unknown) | Event | undefined,
    stayPut: boolean,
  ): Promise<void> {
    // Mark the form pristine so the deactivate guard doesn't prompt
    // "Leave without saving?" on the post-save navigation.
    this.form().reset();
    if (typeof done === 'function') {
      done();
    } else if (!stayPut) {
      await this.router.navigate(editing ? ['/companies', editing] : ['/companies']);
    }
  }
}
