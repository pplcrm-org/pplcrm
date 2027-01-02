import { Component, ElementRef, OnInit, computed, inject, signal } from '@angular/core';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { form, validateStandardSchema, submit } from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import {
  ADDRESS_COUNTRIES,
  AddWebFormObj,
  MAX_PAGE_SIZE,
  ONLINE_DONATION_MAX_CENTS,
  ONLINE_DONATION_MIN_CENTS,
  onlineDonationLimitsLabel,
} from '../../../../../../../libs/common/src';
import { ListsService } from '@experiences/lists/services/lists-service';
import { toTargetLists, type TargetList } from '@experiences/forms/form-target-lists';
import { FormsService } from '@experiences/forms/services/forms-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Tags } from '@experiences/tags/ui/tags';
import { TagItem } from '@uxcommon/components/tags/tagitem';
import { PREVIEW_LINK_PARAM } from '@common';
import { Icon } from '@icons/icon';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { DetailHeader } from '@uxcommon/components/detail-header/detail-header';
import { Input } from '@uxcommon/components/input/input';
import { Notice } from '@uxcommon/components/notice/notice';
import { type EmbedCode, PublicLinkPanel } from '@uxcommon/components/public-link-panel/public-link-panel';
import { Select } from '@uxcommon/components/select/select';
import { Textarea } from '@uxcommon/components/textarea/textarea';
import { Toggle } from '@uxcommon/components/toggle/toggle';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CanWriteDirective } from '@uxcommon/write-access';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { DonationFormRenderComponent, type DonationPagePreview } from '@experiences/forms/ui/donation-render';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { DonationsService } from '../../../services/api/donations-service';
import { environment } from '../../../../environments/environment';
import { donationPageUrl } from '../../../shared/public-pages';
import { AuthService } from '../../../auth/auth-service';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges } from '@frontend/services/unsaved-changes-guard';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { changedValues } from '../../../shared/changed-values';
import { markSaved } from '../../../shared/saved-form';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

type LoadState = 'loading' | 'loaded' | 'failed';

type DonationPageStatus = 'active' | 'archived' | 'draft';

const SELECTION_NAMES = ['lists', 'tags', 'form fields'] as const;

/** One comparable string for each picker, under the name the leave question uses. */
type Selections = Record<(typeof SELECTION_NAMES)[number], string>;

@Component({
  selector: 'pc-fundraising-form',
  imports: [
    LoadFailed,
    LoadingBlock,
    Input,
    Notice,
    PublicLinkPanel,
    RouterModule,
    Select,
    Textarea,
    Toggle,
    Tags,
    TagItem,
    Icon,
    DetailHeader,
    CanWriteDirective,
    DonationFormRenderComponent,
  ],
  templateUrl: './fundraising-form.html',
})
export class FundraisingFormComponent implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly formsSvc = inject(FormsService);
  private readonly listsSvc = inject(ListsService);
  private readonly alertSvc = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly donationsSvc = inject(DonationsService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly settings = inject(SettingsService);

  /** Named in the preview of an archived page. The real name replaces the default once the settings are read. */
  protected readonly orgName = signal('Your organization');

  /**
   * The currency the charge is actually made in. The snippet and the preview used to say "$ CAD"
   * whatever the workspace was set to, so a donor in a non-Canadian workspace typed an amount under
   * a label naming a currency they would not be billed in.
   */
  protected readonly amountLabel = computed(() => `Donation amount (${this.money.currency()})`);
  protected readonly monthlyAmountLabel = computed(() => `Monthly amount (${this.money.currency()})`);

  /** What the donation page accepts, for example "between $5.00 and $10,000.00 CAD". */
  protected readonly limitsLabel = computed(() => onlineDonationLimitsLabel(this.money.currency()));

  private readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  /**
   * Whether the stored page is in the form. Until it is, the form holds defaults, and saving those
   * would replace the stored page with them. A new page has nothing to read.
   */
  protected readonly pageState = signal<LoadState>('loading');
  protected readonly pageError = signal('');
  protected readonly listsState = signal<LoadState>('loading');
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly isNew = signal(true);
  protected readonly formId = signal<string | null>(null);
  /** The page was loaded as a draft. Only then is Draft a choice: a live page is archived, not unpublished. */
  protected readonly loadedAsDraft = signal(false);
  /** The word of the draft's private preview link; null while the link is off. */
  protected readonly previewToken = signal<string | null>(null);
  /** The private preview link is being made, copied or turned off. */
  protected readonly sharing = signal(false);
  private readonly loadedAsArchived = signal(false);
  /** Gifts and answers this page has received. Null while that is not known. */
  private readonly responses = signal<number | null>(null);
  /** The server deletes only a draft that nobody has answered. Every other page can be archived. */
  protected readonly canDelete = computed(
    () => this.pageState() === 'loaded' && !this.isNew() && this.loadedAsDraft() && this.responses() === 0,
  );
  protected readonly canArchive = computed(
    () => this.pageState() === 'loaded' && !this.isNew() && !this.canDelete() && !this.loadedAsArchived(),
  );
  // Public lookups are keyed (tenant, slug) — the UUID is internal only.
  protected readonly formSlug = signal<string | null>(null);

  protected setType(type: 'donation' | 'recurring_donation') {
    this.payload.update((p) => ({ ...p, form_type: type }));
  }

  // Connect readiness comes from the residency context (defaults true to avoid a banner flash
  // before it loads); tenants no longer hold Stripe keys.
  protected readonly stripeConnected = signal(true);

  // Donations are paused until the tenant confirms residency restrictions in Workspace → Donations.
  // Defaults to true so no false "paused" banner flashes before the context loads.
  protected readonly residencyAcknowledged = signal(true);

  /** Every list, also those a page cannot add donors to: an older page can still have one. */
  protected readonly availableLists = signal<TargetList[]>([]);
  protected readonly choosableLists = computed(() => this.availableLists().filter((list) => list.choosable));
  protected readonly selectedLists = signal<string[]>([]);
  protected readonly selectedTags = signal<string[]>([]);
  protected readonly selectedFields = signal<string[]>(['first_name', 'last_name', 'email', 'mobile', 'notes']);

  protected readonly payload = signal({
    name: '',
    description: '',
    redirect_url: '',
    status: 'active' as DonationPageStatus,
    send_confirmation: true,
    send_alert: true,
    form_type: 'donation' as 'donation' | 'recurring_donation',
  });

  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddWebFormObj);
  });

  /**
   * The list, tag and field pickers are plain signals, not signal-form fields, so they are compared
   * with their saved values here and handed to the form's own count of unsaved changes.
   */
  private readonly currentSelections = computed<Selections>(() => ({
    lists: selectionKey(this.selectedLists()),
    tags: selectionKey(this.selectedTags()),
    'form fields': selectionKey(this.selectedFields()),
  }));
  private readonly savedSelections = signal(this.currentSelections());
  /** The page as loaded or last saved, as `values()` builds it. A save sends the differences. */
  private stored: ReturnType<typeof this.values> | null = null;
  private readonly changedSelections = computed(() =>
    SELECTION_NAMES.filter((name) => this.currentSelections()[name] !== this.savedSelections()[name]),
  );

  /** Counts the changed fields and pickers for the Save button, and powers canDeactivate below. */
  protected readonly unsavedChanges = injectUnsavedChanges(this.form, this.payload, this.changedSelections);

  protected readonly isRecurring = computed(() => this.payload().form_type === 'recurring_donation');

  protected readonly title = computed(() => {
    if (this.isNew()) return 'New donation page';
    return (this.pageState() === 'loaded' && this.payload().name) || 'Donation page';
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const trail: PcBreadcrumb[] = [
      { label: 'Donations', route: '/donations' },
      { label: 'Donation pages', route: '/donations/pages' },
    ];
    const id = this.formId();
    if (this.isNew() || !id) return [...trail, { label: 'New donation page' }];
    return [...trail, { label: this.title(), route: `/donation-pages/${id}` }, { label: 'Edit' }];
  });

  /** The page as donors will see it, with the edits that are not saved yet. */
  protected readonly preview = computed<DonationPagePreview>(() => {
    const { name, description, form_type } = this.payload();
    return { name: name || 'Untitled donation page', description, form_type };
  });

  protected readonly embedSnippet = computed(() => {
    const slug = this.formSlug();
    if (!slug) return '';
    const apiOrigin = environment.apiUrl.replace(/\/$/, '');
    const tenantSlug = this.auth.getUser()?.tenant_slug ?? '';
    const recurring = this.isRecurring();
    const limits = `min="${ONLINE_DONATION_MIN_CENTS / 100}" max="${ONLINE_DONATION_MAX_CENTS / 100}" step="0.01"`;

    const amountField = recurring
      ? `
  <div style="margin-bottom: 16px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">${this.monthlyAmountLabel()} *</label>
    <input type="number" name="monthly_amount" ${limits} placeholder="25" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
    <small style="font-size: 12px; color: #666;">You will be billed this amount every month.</small>
  </div>`
      : `
  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">${this.amountLabel()} *</label>
    <input type="number" name="amount" ${limits} placeholder="E.g. 50.00" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>`;

    const countries = ADDRESS_COUNTRIES.map(({ code, name }) => `      <option value="${code}">${name}</option>`).join(
      '\n',
    );

    const submitLabel = recurring ? 'Give monthly' : 'Donate';

    return `<!-- pplCRM Embeddable Donation Form -->
<form action="${apiOrigin}/api/forms/submit/${slug}?t=${encodeURIComponent(tenantSlug)}" method="POST" style="max-width: 400px; font-family: sans-serif;">
  <input type="text" name="_hp" style="display:none !important" tabindex="-1" autocomplete="off" />

  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">First name *</label>
    <input type="text" name="first_name" placeholder="John" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>

  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Last name *</label>
    <input type="text" name="last_name" placeholder="Doe" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>

  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Email address *</label>
    <input type="email" name="email" placeholder="you@example.com" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>

  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Street address *</label>
    <input type="text" name="street1" placeholder="E.g. 123 Main St" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>

  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">City *</label>
    <input type="text" name="city" placeholder="E.g. Toronto" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>

  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Country of residence *</label>
    <select name="country" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;">
${countries}
    </select>
  </div>

  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">State / province *</label>
    <input type="text" name="state" placeholder="E.g. ON or NY" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>

  <div style="margin-bottom: 12px;">
    <label style="display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px;">Zip / postal code *</label>
    <input type="text" name="zip" placeholder="E.g. M5V 2T6" required style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box;" />
  </div>${amountField}

  <button type="submit" style="background-color: #0ea5e9; color: white; padding: 10px 16px; border: none; border-radius: 4px; font-weight: 600; cursor: pointer; width: 100%;">${submitLabel}</button>
</form>`;
  });

  protected readonly formUrl = computed(() => {
    const slug = this.formSlug();
    if (!slug) return '';
    const tenantSlug = this.auth.getUser()?.tenant_slug ?? '';
    return donationPageUrl(tenantSlug, slug);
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

  /** Why there is no public page to open yet; empty when there is one. */
  protected readonly linkUnavailable = computed(() => {
    if (this.isNew()) return 'Create the page to get its link and the code for your website.';
    return this.loadedAsDraft()
      ? 'This page is a draft. Set its status to Published and save to open it to donors, or copy a private preview link to show it to someone first.'
      : '';
  });

  /** Copies the draft's private preview link, making it first if the page has none. */
  protected async copyPreviewLink(): Promise<void> {
    const id = this.formId();
    if (!id || this.sharing()) return;
    this.sharing.set(true);
    try {
      let token = this.previewToken();
      if (!token) {
        token = (await this.formsSvc.sharePreview(id)).preview_token;
        this.previewToken.set(token);
      }
      if (!token) return;
      const url = this.formUrl();
      // The development address already carries the workspace in its query.
      const separator = url.includes('?') ? '&' : '?';
      await navigator.clipboard.writeText(`${url}${separator}${PREVIEW_LINK_PARAM}=${encodeURIComponent(token)}`);
      this.alertSvc.showSuccess(
        'Link copied. Anyone with the link can see this draft as last saved. It takes no gifts until you publish.',
      );
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t copy the link. Try again.'));
    } finally {
      this.sharing.set(false);
    }
  }

  protected async stopPreviewLink(): Promise<void> {
    const id = this.formId();
    if (!id || this.sharing()) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Turn the private link off?',
      message: 'The link stops working for everyone you sent it to. You can make a new one at any time.',
      confirmText: 'Turn it off',
      variant: 'danger',
    });
    if (!confirmed) return;
    this.sharing.set(true);
    try {
      await this.formsSvc.stopPreview(id);
      this.previewToken.set(null);
      this.alertSvc.showSuccess('The private link is turned off.');
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t turn the link off. Try again.'));
    } finally {
      this.sharing.set(false);
    }
  }

  public ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (id && id !== 'add') {
      this.isNew.set(false);
      this.formId.set(id);
      void this.loadPageDetails();
    } else {
      this.pageState.set('loaded');
      void this.loadLists();
    }
    void this.loadResidencyContext();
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

  private async loadResidencyContext(): Promise<void> {
    try {
      const ctx = await this.donationsSvc.getResidencyContext();
      this.residencyAcknowledged.set(ctx.residencyAcknowledged);
      this.stripeConnected.set(ctx.stripeConnected);
    } catch {
      // non-fatal — leave the banners hidden if the context can't be read
    }
  }

  protected listName(id: string): string {
    const match = this.availableLists().find((list) => list.id === id);
    return match?.name ?? 'List';
  }

  protected handleListSelect(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    if (!select) return;
    const value = select.value;
    if (!value) return;
    const current = new Set(this.selectedLists());
    if (!current.has(value)) {
      current.add(value);
      this.selectedLists.set(Array.from(current));
    }
    select.value = '';
  }

  protected removeList(listId: string): void {
    this.selectedLists.set(this.selectedLists().filter((id) => id !== listId));
  }

  protected handleTagsChange(tags: string[]): void {
    this.selectedTags.set(Array.isArray(tags) ? [...tags] : []);
  }

  protected async deleteForm() {
    const id = this.formId();
    if (!id) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Delete donation page',
      message: 'This draft has not received any gifts. Deleting it cannot be undone.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    this.saving.set(true);
    try {
      // Guarded verb: refuses anything but a zero-response draft (unlike the generic CRUD delete).
      await this.formsSvc.deleteDraft(id);
      // There is no page left to save, so leaving must not ask.
      this.form().reset();
      this.savedSelections.set(this.currentSelections());
      this.formsSvc.triggerRefresh();
      this.alertSvc.showSuccess('Donation page deleted');
      await this.router.navigate(['/donations', 'pages']);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the donation page. Try again.');
      this.alertSvc.showError(message);
    } finally {
      this.saving.set(false);
    }
  }

  /** Archiving needs no question: it is undone by choosing another status here. */
  protected async archivePage(): Promise<void> {
    const id = this.formId();
    if (!id) return;
    this.saving.set(true);
    try {
      const page = await this.formsSvc.archive(id);
      this.formsSvc.triggerRefresh();
      this.alertSvc.showSuccess(`Archived “${page.name}”. The public page now says that it is closed.`);
      await this.router.navigate(['/donation-pages', id]);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t archive the donation page. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }

  private async loadResponses(id: string): Promise<void> {
    try {
      this.responses.set(await this.formsSvc.getSubmissionsCount(id));
    } catch {
      // Not known: the page can then be archived, not deleted.
      this.responses.set(null);
    }
  }

  /**
   * @param done called instead of navigating, so the leave guard can save without fighting the
   * router.
   * @returns whether the write landed.
   */
  protected async save(done?: (() => void) | Event): Promise<boolean> {
    if (done instanceof Event) {
      done.preventDefault();
    }
    if (this.pageState() !== 'loaded') return false;

    this.form().markAsTouched();
    if (this.form().invalid()) {
      this.alertSvc.showError('Check the highlighted fields before saving.');
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }

    const id = this.formId();
    if (!this.isNew() && id && Object.keys(changedValues(this.stored, this.values())).length === 0) {
      // Nothing to store: Save only closes the page.
      this.form().reset();
      if (typeof done === 'function') done();
      else void this.router.navigate(['/donation-pages', id]);
      return true;
    }

    let saved = false;
    this.saving.set(true);
    this.error.set(null);

    await submit(this.form, {
      action: async () => {
        const values = this.payload();
        const selections = this.currentSelections();
        const sent = this.values();
        // What was typed while the save ran is not stored, and stays an unsaved change.
        const keepOnlyLaterChanges = (): void => {
          markSaved(this.form, this.payload, values);
          this.savedSelections.set(selections);
          this.stored = sent;
        };

        try {
          if (this.isNew()) {
            const result = (await this.formsSvc.add({ ...sent, form_type: values.form_type })) as {
              id: string;
              slug?: string | null;
            };
            // From here on this is that page: saving again must not create a second one.
            this.formId.set(result.id);
            this.formSlug.set(result.slug ?? null);
            this.isNew.set(false);
            keepOnlyLaterChanges();
            this.alertSvc.showSuccess('Donation page created');
            saved = true;
            if (typeof done === 'function') done();
            else void this.router.navigate(['/donation-pages', result.id]);
          } else {
            const id = this.formId()!;
            await this.formsSvc.update(id, changedValues(this.stored, sent));
            keepOnlyLaterChanges();
            this.alertSvc.showSuccess('Donation page saved');
            saved = true;
            if (typeof done === 'function') {
              done();
            } else {
              void this.router.navigate(['/donation-pages', id]);
            }
          }
        } catch (err) {
          const msg = getUserErrorMessage(err, 'We couldn’t save the donation page. Try again.');
          this.error.set(msg);
          this.alertSvc.showError(msg);
        } finally {
          this.saving.set(false);
        }
        return null;
      },
    });
    return saved;
  }

  /** The fields of the form as the server takes them. */
  private values() {
    const raw = this.payload();
    return {
      name: raw.name?.trim() ?? '',
      description: raw.description?.trim() || null,
      redirect_url: raw.redirect_url?.trim() || null,
      target_tags: this.selectedTags().length ? this.selectedTags() : null,
      target_lists: this.selectedLists().length ? this.selectedLists() : null,
      status: raw.status,
      fields: this.selectedFields(),
      send_confirmation: !!raw.send_confirmation,
      send_alert: !!raw.send_alert,
    };
  }

  public canDeactivate(): Promise<boolean> {
    const name = this.payload().name || 'this donation page';
    return this.unsavedChanges.confirmDiscardIfDirty(name, () => this.save(() => undefined));
  }

  /** The campaign of the stored page, which may not be the selected one; its lists are the ones on offer. */
  private pageCampaignId: string | undefined;

  protected async loadLists(): Promise<void> {
    using _ = this._loading.begin();
    this.listsState.set('loading');
    try {
      const result = await this.listsSvc.getAll({
        campaignId: this.pageCampaignId,
        startRow: 0,
        endRow: MAX_PAGE_SIZE,
      });
      const rows = Array.isArray(result?.rows) ? result.rows : [];
      this.availableLists.set(toTargetLists(rows));
      this.listsState.set('loaded');
    } catch (err) {
      console.error('Failed to load lists', err);
      this.listsState.set('failed');
    }
  }

  /** Read the stored page into the form. It does not wait for the lists, which it can do without. */
  protected async loadPageDetails(): Promise<void> {
    const id = this.formId();
    if (!id) return;
    using _ = this._loading.begin();
    this.pageState.set('loading');
    try {
      const record = await this.formsSvc.getById(id, { skipErrorHandler: true });
      if (!record) throw new Error('We couldn’t find this donation page. It may have been deleted.');
      this.pageCampaignId = record.campaign_id ? String(record.campaign_id) : undefined;
      void this.loadLists();
      const fields = typeof record.fields === 'string' ? JSON.parse(record.fields) : record.fields;
      this.formSlug.set(record.slug ?? null);
      this.loadedAsDraft.set(record.status === 'draft');
      this.previewToken.set(record.preview_token ?? null);
      this.loadedAsArchived.set(record.status === 'archived');
      if (record.status === 'draft') await this.loadResponses(id);
      this.payload.set({
        name: record.name ?? '',
        description: record.description ?? '',
        redirect_url: record.redirect_url ?? '',
        status: pageStatus(record.status),
        send_confirmation: record.send_confirmation !== false,
        send_alert: record.send_alert !== false,
        form_type: (record.form_type as 'donation' | 'recurring_donation') ?? 'donation',
      });
      this.form().reset();
      this.selectedTags.set(Array.isArray(record.target_tags) ? record.target_tags : []);
      this.selectedLists.set(Array.isArray(record.target_lists) ? record.target_lists : []);
      if (Array.isArray(fields)) this.selectedFields.set(fields);
      // What was loaded is what is saved — anything the user changes from here is unsaved work.
      this.savedSelections.set(this.currentSelections());
      this.stored = this.values();
      this.pageState.set('loaded');
    } catch (err) {
      console.error('Failed to load page details', err);
      this.pageError.set(
        getUserErrorMessage(err, 'We couldn’t load this donation page. Refresh the page to try again.'),
      );
      this.pageState.set('failed');
    }
  }
}

/** The database stores 'published' for a page that is live, which this form calls 'active'. */
function pageStatus(stored: unknown): DonationPageStatus {
  return stored === 'archived' || stored === 'draft' ? stored : 'active';
}

/** Order is ignored: reordering saves nothing. */
function selectionKey(values: string[]): string {
  return JSON.stringify(values.toSorted());
}
