import { Component, ElementRef, computed, inject, signal, type OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { form, validateTree } from '@angular/forms/signals';
import {
  SITE_PREVIEW_PARAM,
  SITE_READY_FORM,
  SITE_TEMPLATES,
  SITE_TEMPLATE_INFO,
  SITE_TEXT_LIMITS,
  SITE_TEXT_MAX,
  SaveSiteObj,
  type SiteDetail,
  type SiteEditorData,
  type SiteFormChoice,
  type SiteStatus,
  type SiteTemplate,
  siteScheme,
  type SiteScheme,
} from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Disclosure } from '@uxcommon/components/disclosure/disclosure';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { Input as PcInput } from '@uxcommon/components/input/input';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Notice } from '@uxcommon/components/notice/notice';
import { PublicLinkPanel } from '@uxcommon/components/public-link-panel/public-link-panel';
import { Select as PcSelect } from '@uxcommon/components/select/select';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { Textarea as PcTextarea } from '@uxcommon/components/textarea/textarea';
import { Toggle } from '@uxcommon/components/toggle/toggle';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { NewsletterImageUploadService } from '@experiences/newsletters/services/newsletter-image-upload.service';

import { AuthService } from '../../../auth/auth-service';
import { workspaceHasFeature } from '../../../auth/workspace-access';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { focusFirstInvalidField } from '../../../services/focus-first-invalid-field';
import { OrgModeService } from '../../../services/org-mode.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { publicPageUrl } from '../../../shared/public-pages';
import { SitesService } from '../services/sites-service';
import {
  FACT_SLOTS,
  POINT_SLOTS,
  SITE_TEXT_KEYS,
  madeReadyForm,
  previewSite,
  templateForMode,
  toEditorInput,
  toEditorPayload,
  withTemplate,
} from '../site-editor-model';
import { SiteView } from './site-view';

const SHOWN = 'On the page';
const NOT_SHOWN = 'Not on the page';

const tooLong = (limit: number): string => `Use at most ${limit} characters.`;

/**
 * Where owners and Admins build the organization's one-page website: choose a template and a colour,
 * fill in the sections, choose the forms it shows, and publish. The preview beside the form is the
 * page itself, so what is on screen is what visitors get.
 */
@Component({
  selector: 'pc-site-editor',
  imports: [
    Disclosure,
    GridHeaderComponent,
    Icon,
    LoadFailed,
    LoadingBlock,
    Notice,
    PcInput,
    PcSelect,
    PcTextarea,
    PublicLinkPanel,
    RouterLink,
    SiteView,
    StatusBadge,
    Toggle,
  ],
  templateUrl: './site-editor.html',
})
export class SiteEditor implements OnInit {
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly images = inject(NewsletterImageUploadService);
  private readonly orgMode = inject(OrgModeService);
  private readonly sites = inject(SitesService);

  protected readonly _loading = createLoadingGate();
  protected readonly loaded = this._loading.loaded;
  protected readonly failed = this._loading.failed;
  protected readonly reading = this._loading.active;

  protected readonly templates = SITE_TEMPLATES.map((id) => ({ id, ...SITE_TEMPLATE_INFO[id] }));
  protected readonly factSlots = FACT_SLOTS;
  protected readonly pointSlots = POINT_SLOTS;
  /** The name of the colour scheme in use. */
  protected readonly schemeName = computed(() => {
    const { template, accent } = this.payload();
    return siteScheme(template, accent).name;
  });

  /** A scheme's two colours, side by side. */
  protected swatch(scheme: SiteScheme): string {
    return `linear-gradient(135deg, ${scheme.accent} 50%, ${scheme.second} 50%)`;
  }

  /** Null until the site is saved for the first time. */
  protected readonly status = signal<SiteStatus | null>(null);
  /** No website when the page opened: the list of templates then starts open, as the first thing to choose. */
  protected readonly startsNew = signal(false);
  protected readonly orgName = signal('');
  protected readonly forms = signal<readonly SiteFormChoice[]>([]);
  protected readonly saving = signal(false);
  protected readonly uploading = signal(false);

  protected readonly payload = signal(toEditorPayload(null, 'office'));
  protected readonly form = form(this.payload, (p) => {
    validateTree(p, ({ value, fieldTree }) => {
      const site = value();
      const over = (text: string, limit: number): boolean => text.trim().length > limit;
      const texts = SITE_TEXT_KEYS.filter((key) => over(site[key], SITE_TEXT_LIMITS[key])).map((key) => ({
        kind: 'site_text',
        message: tooLong(SITE_TEXT_LIMITS[key]),
        fieldTree: fieldTree[key],
      }));
      const facts = FACT_SLOTS.flatMap((slot) => {
        const [fact, tree] = [site.facts[slot], fieldTree.facts[slot]];
        if (!fact || !tree) return [];
        return [
          ...(over(fact.label, SITE_TEXT_MAX.factLabel)
            ? [{ kind: 'site_text', message: tooLong(SITE_TEXT_MAX.factLabel), fieldTree: tree.label }]
            : []),
          ...(over(fact.value, SITE_TEXT_MAX.factValue)
            ? [{ kind: 'site_text', message: tooLong(SITE_TEXT_MAX.factValue), fieldTree: tree.value }]
            : []),
        ];
      });
      const points = POINT_SLOTS.flatMap((slot) => {
        const [point, tree] = [site.points[slot], fieldTree.points[slot]];
        if (!point || !tree) return [];
        return [
          ...(over(point.title, SITE_TEXT_MAX.pointTitle)
            ? [{ kind: 'site_text', message: tooLong(SITE_TEXT_MAX.pointTitle), fieldTree: tree.title }]
            : []),
          ...(over(point.text, SITE_TEXT_MAX.pointText)
            ? [{ kind: 'site_text', message: tooLong(SITE_TEXT_MAX.pointText), fieldTree: tree.text }]
            : []),
        ];
      });
      return [...texts, ...facts, ...points];
    });
  });

  /** The form as it was loaded or last saved, to tell whether it holds anything new. */
  private readonly savedInput = signal('');
  protected readonly hasChanges = computed(() => JSON.stringify(toEditorInput(this.payload())) !== this.savedInput());
  /** A website that was never saved can be saved as it stands: the template's own text is a start. */
  protected readonly canSave = computed(() => this.status() === null || this.hasChanges());

  private readonly user = this.auth.getUserSignal();
  protected readonly tenantSlug = computed(() => this.user()?.tenant_slug ?? '');
  /** Websites are on the plans that have forms. The server refuses a save without one. */
  protected readonly onPlan = computed(() => workspaceHasFeature(this.user(), 'forms'));

  protected readonly info = computed(() => SITE_TEMPLATE_INFO[this.payload().template]);
  protected readonly pageForms = computed(() => this.forms().filter(({ isDonation }) => !isDonation));
  /** The ready-made form of a place is offered until it is made; then it is one of the forms. */
  protected readonly readyForm = SITE_READY_FORM;
  protected readonly offersContact = computed(() => !madeReadyForm('main', this.forms()));
  protected readonly offersNewsletter = computed(() => !madeReadyForm('updates', this.forms()));
  protected readonly donationPages = computed(() => this.forms().filter(({ isDonation }) => isDonation));

  /** What each section holds, beside its title: a closed section still says what is on the page. */
  protected readonly statuses = computed(() => {
    const payload = this.payload();
    const { content } = toEditorInput(payload);
    const count = (n: number): string => (n === 0 ? 'Empty' : `${n} filled in`);
    const formName = (id: string, ready: string): string => {
      if (id === SITE_READY_FORM) return ready;
      const choice = this.forms().find((form) => form.id === id);
      return choice ? this.formLabel(choice) : NOT_SHOWN;
    };
    return {
      facts: count(content.facts.length),
      points: count(content.points.length),
      quote: content.quote ? SHOWN : NOT_SHOWN,
      mainForm: formName(payload.main_form_id, 'Contact form'),
      updatesForm: formName(payload.updates_form_id, 'Newsletter sign-up'),
      giving: formName(payload.donation_form_id, ''),
      events: payload.show_events ? SHOWN : NOT_SHOWN,
      shifts: payload.show_shifts ? SHOWN : NOT_SHOWN,
    };
  });

  protected readonly preview = computed(() =>
    previewSite(this.payload(), this.forms(), this.orgName(), this.tenantSlug()),
  );

  /** The word of the private preview link, or null while the link is off. */
  protected readonly previewToken = signal<string | null>(null);
  protected readonly previewLink = computed(() => {
    const token = this.previewToken();
    return token ? `${this.publicUrl()}?${SITE_PREVIEW_PARAM}=${token}` : '';
  });
  protected readonly sharing = signal(false);

  /** The whole page at full size over the editor, as a visitor will see it. */
  protected readonly fullPreview = signal(false);
  protected readonly previewWidth = signal<'desktop' | 'phone'>('desktop');
  protected readonly fullPreviewNote = computed(() => {
    if (this.status() !== 'published') return 'This is how visitors will see your page. It is not published yet.';
    return this.hasChanges()
      ? 'This is how visitors will see your page once you save your changes.'
      : 'This is how visitors see your page.';
  });

  protected readonly publicUrl = computed(() => publicPageUrl(this.tenantSlug(), ''));
  protected readonly linkUnavailable = computed(() =>
    this.status() === 'published' ? '' : 'Publish your website to make this address work.',
  );

  protected openFullPreview(): void {
    this.previewWidth.set('desktop');
    this.fullPreview.set(true);
    // Keys go to the preview, so that Escape closes it.
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>('[data-testid="close-preview"]')?.focus());
  }

  protected closeFullPreview(): void {
    this.fullPreview.set(false);
    this.host.nativeElement.querySelector<HTMLElement>('[data-testid="open-preview"]')?.focus();
  }

  public ngOnInit(): void {
    void this.refresh();
  }

  /** Route-level guard (unsavedChangesGuard): asks before text that was not saved is lost. */
  public async canDeactivate(): Promise<boolean> {
    if (!this.hasChanges()) return true;
    return this.dialogs.confirm({
      title: 'Leave without saving?',
      message: 'Your changes to the website are not saved and will be lost.',
      variant: 'warning',
      confirmText: 'Discard changes',
      cancelText: 'Keep editing',
      emphasizeCancel: true,
    });
  }

  protected async refresh(): Promise<void> {
    using _ = this._loading.begin();
    try {
      const editor = await this.sites.editor();
      this.startsNew.set(editor.site === null);
      this.showEditor(editor);
    } catch (err) {
      this._loading.fail(loadFailureReason(err));
    }
  }

  protected chooseTemplate(template: SiteTemplate): void {
    this.payload.update((payload) => withTemplate(payload, template));
  }

  protected chooseAccent(accent: string): void {
    this.payload.update((payload) => ({ ...payload, accent }));
  }

  /** "Plan a visit (draft)": a draft is offered, and the site shows it once it is published. */
  protected formLabel(choice: SiteFormChoice): string {
    return choice.status === 'published' ? choice.name : `${choice.name} (draft)`;
  }

  /** What the chosen form means for the page, under its field. */
  protected formHint(id: string): string {
    if (id === SITE_READY_FORM) {
      return 'This form is ready to use. Saving the website adds it to Forms, where you can change its questions.';
    }
    if (this.isDraft(id)) return 'This form is a draft. It shows on the website once you publish it in Forms.';
    return '';
  }

  protected removeForm(place: 'main_form_id' | 'updates_form_id'): void {
    this.payload.update((payload) => ({ ...payload, [place]: '' }));
  }

  protected isDraft(id: string): boolean {
    return this.forms().some((choice) => choice.id === id && choice.status === 'draft');
  }

  protected async uploadPhoto(event: Event): Promise<void> {
    const input = event.target instanceof HTMLInputElement ? event.target : null;
    const file = input?.files?.[0];
    if (!input || !file || this.uploading()) return;
    this.uploading.set(true);
    try {
      const result = await this.images.upload(file);
      if (result.ok) this.payload.update((payload) => ({ ...payload, photo_url: result.url }));
      else this.alerts.showError(result.message);
    } finally {
      this.uploading.set(false);
      // The same file can be chosen again after it was removed.
      input.value = '';
    }
  }

  protected removePhoto(): void {
    this.payload.update((payload) => ({ ...payload, photo_url: '' }));
  }

  protected async save(event?: Event): Promise<void> {
    event?.preventDefault();
    if (this.saving()) return;
    const site = await this.run(() => this.store(), 'We couldn’t save your website. Try again.');
    if (!site) return;
    this.alerts.showSuccess(site.status === 'published' ? 'Saved. Your website is updated.' : 'Saved your website.');
  }

  protected async publish(): Promise<void> {
    if (this.saving()) return;
    const site = await this.run(async () => {
      if (!(await this.store())) return null;
      return this.sites.publish();
    }, 'We couldn’t publish your website. Try again.');
    if (!site) return;
    this.status.set(site.status);
    this.alerts.showSuccess('Published. Your website is live at its address.');
  }

  protected async unpublish(): Promise<void> {
    if (this.saving()) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Take your website down?',
      message:
        'Visitors to its address will read “Page not found”. Your forms, events and donation page keep working at their own links, and the website stays here as a draft.',
      confirmText: 'Take it down',
      variant: 'danger',
    });
    if (!confirmed) return;
    const site = await this.run(() => this.sites.unpublish(), 'We couldn’t take your website down. Try again.');
    if (!site) return;
    this.status.set(site.status);
    this.alerts.showSuccess('Your website is taken down.');
  }

  /** Makes the private link if there is none, and copies it. It shows the page as last saved. */
  protected async copyPreviewLink(): Promise<void> {
    if (this.sharing()) return;
    this.sharing.set(true);
    try {
      if (!this.previewToken()) this.previewToken.set((await this.sites.sharePreview()).previewToken);
      await navigator.clipboard.writeText(this.previewLink());
      this.alerts.showSuccess(
        this.hasChanges()
          ? 'Link copied. It shows your website as last saved, so save your changes for others to see them.'
          : 'Link copied. Anyone with the link can see your website as last saved.',
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t copy the link. Try again.'));
    } finally {
      this.sharing.set(false);
    }
  }

  protected async stopPreviewLink(): Promise<void> {
    if (this.sharing()) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Turn the private link off?',
      message: 'The link stops working for everyone you sent it to. You can make a new one at any time.',
      confirmText: 'Turn it off',
      variant: 'danger',
    });
    if (!confirmed) return;
    this.sharing.set(true);
    try {
      this.previewToken.set((await this.sites.stopPreview()).previewToken);
      this.alerts.showSuccess('The private link is turned off.');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t turn the link off. Try again.'));
    } finally {
      this.sharing.set(false);
    }
  }

  /** Saves the form. Null when a field needs a correction, which the form then shows. */
  private async store(): Promise<SiteDetail | null> {
    this.form().markAsTouched();
    if (this.form().invalid()) {
      focusFirstInvalidField(this.host.nativeElement);
      return null;
    }
    const saved = await this.sites.save(SaveSiteObj.parse(toEditorInput(this.payload())));
    this.showEditor(saved);
    return saved.site;
  }

  private showEditor({ site, orgName, forms, previewToken }: SiteEditorData): void {
    this.previewToken.set(previewToken);
    this.orgName.set(orgName);
    this.forms.set(forms);
    this.show(site);
  }

  private show(site: SiteDetail | null): void {
    const payload = toEditorPayload(site, templateForMode(this.orgMode.mode()), this.forms());
    this.payload.set(payload);
    this.form().reset();
    this.status.set(site?.status ?? null);
    this.savedInput.set(JSON.stringify(toEditorInput(payload)));
  }

  private async run<T>(act: () => Promise<T>, failure: string): Promise<T | null> {
    this.saving.set(true);
    try {
      return await act();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, failure));
      return null;
    } finally {
      this.saving.set(false);
    }
  }
}
