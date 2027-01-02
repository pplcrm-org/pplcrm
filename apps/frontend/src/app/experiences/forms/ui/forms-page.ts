import {
  Component,
  DestroyRef,
  Injector,
  OnDestroy,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { PcIconNameType } from '@icons/icons.index';
import { CdkDrag, CdkDragHandle, CdkDragPlaceholder, CdkDropList } from '@angular/cdk/drag-drop';
import { NgTemplateOutlet } from '@angular/common';
import { form, maxLength, validate } from '@angular/forms/signals';
import { Router, RouterLink } from '@angular/router';
import {
  FORM_NEWS_FIELD,
  FormField,
  FormType,
  MAX_PAGE_SIZE,
  PREVIEW_LINK_PARAM,
  UpdateFormObj,
  UpdateFormType,
  debounce,
  fieldsForTemplate,
} from '../../../../../../../libs/common/src';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DetailHeader } from '@uxcommon/components/detail-header/detail-header';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { Input } from '@uxcommon/components/input/input';
import { LoadMore } from '@uxcommon/components/load-more/load-more';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { Notice } from '@uxcommon/components/notice/notice';
import { type EmbedCode, PublicLinkPanel } from '@uxcommon/components/public-link-panel/public-link-panel';
import { Table } from '@uxcommon/components/table/table';
import { PcTabOption, TabBar } from '@uxcommon/components/tabs/tabs';
import { Textarea } from '@uxcommon/components/textarea/textarea';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { Icon } from '@icons/icon';
import { ListsService } from '@experiences/lists/services/lists-service';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { AuthService } from '../../../auth/auth-service';
import { createCachedPageLoader } from '../../../routing/cached-page-loader';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { FormDetail, FormSubmissionRow, FormsService } from '../services/forms-service';
import { FormRenderComponent } from './form-render';
import { FormStallLinks } from './form-stall-links';
import { FormStallReview } from './form-stall-review';
import { toTargetLists, type TargetList } from '../form-target-lists';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { environment } from '../../../../environments/environment';
import { escapeHtmlAttr, framedPageCode } from '../../../shared/embed-code';
import { publicPageUrl } from '../../../shared/public-pages';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { CanWriteDirective } from '@uxcommon/write-access';
import { deleteTitle } from '../../../shared/delete-title';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { type ItemMove, moveItem } from '../../../shared/components/move-buttons/item-move';
import { MoveButtons } from '../../../shared/components/move-buttons/move-buttons';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';
import { Stepper } from '@uxcommon/components/stepper/stepper';
import { workspaceHasFeature } from '../../../auth/workspace-access';

interface TemplateCard {
  type: FormType;
  icon: PcIconNameType;
  title: string;
  description: string;
}

/** Things people look for under "New form" that are made in another module, which has its own New button. */
interface ElsewhereLink {
  icon: PcIconNameType;
  title: string;
  description: string;
  module: string;
  route: string;
}

const DEFAULT_TEMPLATE_CARD: TemplateCard = {
  type: 'signup',
  icon: 'user-plus',
  title: 'Signup',
  description: 'Name, email, phone and availability. Grow your volunteer roster.',
};

/** Step-1 cards of the New-form flow — same card idiom as the automation trigger picker. */
const TEMPLATE_CARDS: readonly TemplateCard[] = [
  DEFAULT_TEMPLATE_CARD,
  {
    type: 'pledge',
    icon: 'banknotes',
    // Not "Pledge": Donations has monthly pledges, which charge a card. This form takes no payment.
    title: 'Promise to give',
    description: 'Name, email and an amount. Records a promise and takes no payment. For card gifts, use Donations.',
  },
  {
    type: 'rsvp',
    icon: 'ticket',
    // Not "RSVP": Events has registration. This form only counts who is coming.
    title: 'Headcount',
    description: 'Name, email and seats. Counts who is coming without an event page. For registration, use Events.',
  },
  {
    type: 'request',
    icon: 'map-pin',
    title: 'Request',
    description: 'Name, email, address and notes. Take requests like yard signs.',
  },
  {
    type: 'survey',
    icon: 'chat-bubble-bottom-center-text',
    title: 'Survey',
    description: 'Name, issues and an open answer. Hear what people think.',
  },
];

const ELSEWHERE_LINKS: readonly ElsewhereLink[] = [
  {
    icon: 'document-currency-dollar',
    title: 'Donation page',
    description: 'Takes one-time or monthly gifts by card.',
    module: 'Donations',
    route: '/donations/pages',
  },
  {
    icon: 'ticket',
    title: 'Event page',
    description: 'An event with registration and attendance.',
    module: 'Events',
    route: '/events',
  },
  {
    icon: 'add-schedule',
    title: 'Volunteer shift',
    description: 'A signup slot with a time and a place.',
    module: 'Shifts',
    route: '/shifts',
  },
];

/** Separates the edits the server would accept from those it would refuse, using the same schema. */
function splitFormPatch(patch: UpdateFormType): {
  valid: UpdateFormType;
  invalid: UpdateFormType;
  message: string | null;
} {
  const parsed = UpdateFormObj.safeParse(patch);
  if (parsed.success) return { valid: patch, invalid: {}, message: null };
  const refused = new Set(parsed.error.issues.map((issue) => issue.path[0]));
  const valid = { ...patch };
  const invalid = { ...patch };
  for (const key of UpdateFormObj.keyof().options) {
    if (refused.has(key)) delete valid[key];
    else delete invalid[key];
  }
  return { valid, invalid, message: parsed.error.issues[0]?.message ?? 'We couldn’t save that change.' };
}

/** The text fields of the editor that can hold a value the server refuses. */
type CheckedField = 'name' | 'redirect_url';

const FIELD_PROBLEMS: Record<CheckedField, string> = {
  name: 'Enter a name for this form.',
  redirect_url: 'Enter a full web address, such as https://example.org/thanks.',
};

/** The saves of one form: the edits the server is storing now, and those made since. */
interface RunningSave {
  sending: UpdateFormType;
  waiting: UpdateFormType;
  done: Promise<void>;
}

/** Edits as the form that is shown names them. The confirmation email has another name in an edit. */
function asShown({ confirm_email_on, ...rest }: UpdateFormType): Partial<FormDetail> {
  const shown = rest as Partial<FormDetail>;
  return confirm_email_on === undefined ? shown : { ...shown, send_confirmation: confirm_email_on };
}

/** `/forms?show=donation-pages` was the list of donation pages until 2026-12; it is a Donations tab now. */
const SHOW_DONATION_PAGES = 'donation-pages';
const DONATION_PAGES_ROUTE = ['/donations', 'pages'];

/** From this width (Tailwind's `lg`) the list and the selected form are side by side. */
const SIDE_BY_SIDE = '(min-width: 64rem)';

/** The person's name and email are not repeated among the answers: the first column names the person. */
const PERSON_ANSWERS = new Set(['email', 'full_name', 'first_name', 'last_name']);

/** One question of a form with what a person answered. */
interface Answer {
  question: string;
  text: string;
}

/** The longest texts the server accepts (`UpdateFormObj`). */
const FORM_NAME_MAX = 100;
const CONFIRM_SUBJECT_MAX = 200;
const CONFIRM_BODY_MAX = 5000;

const FORM_NOT_OPENED = 'We couldn’t open that form. Showing your forms instead.';

@Component({
  selector: 'pc-forms-page',
  imports: [
    DetailHeader,
    Input,
    LoadMore,
    LoadingBlock,
    Notice,
    PcNumberPipe,
    PublicLinkPanel,
    Textarea,
    Stepper,
    CanWriteDirective,
    StatusBadge,
    Icon,
    FormRenderComponent,
    FormStallLinks,
    FormStallReview,
    RouterLink,
    NgTemplateOutlet,
    Table,
    TabBar,
    GridHeaderComponent,
    EmptyState,
    ModalShell,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    CdkDragPlaceholder,
    MoveButtons,
    PcDatePipe,
  ],
  templateUrl: './forms-page.html',
})
export class FormsPageComponent implements OnInit, OnDestroy {
  private readonly formsSvc = inject(FormsService);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly listsSvc = inject(ListsService);
  private readonly breadcrumbs = inject(BreadcrumbsService);
  private readonly router = inject(Router);
  private readonly settings = inject(SettingsService);
  private readonly alerts = inject(AlertService);
  private readonly confirm = inject(ConfirmDialogService);
  private readonly auth = inject(AuthService);
  private readonly sentenceLabel = new SentenceLabelPipe();

  private readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  protected readonly loaded = this._loading.loaded;
  /** The page shows the forms of the selected campaign only, so an empty page names that campaign. */
  protected readonly noFormsText = computed(() => {
    const campaign = this.campaignContext.activeCampaign()?.name;
    const none = campaign ? `No forms in “${campaign}” yet.` : 'No forms yet.';
    return `${none} Create one to start collecting signups, RSVPs and more.`;
  });

  /** Whether a checked yard-sign box actually creates a Deliveries request on this plan —
   *  the field's editor hint states which of the two behaviors the workspace gets. */
  protected planAllowsDeliveries(): boolean {
    const user = this.auth.getUser();
    return workspaceHasFeature(user, 'deliveries');
  }

  protected readonly forms = signal<FormDetail[]>([]);
  /** So that an old `/forms/<donation page>` link goes on to that page in Donations. */
  private donationPageIds: ReadonlySet<string> = new Set();
  private readonly loader = createCachedPageLoader({
    gate: this._loading,
    noun: 'forms',
    changed: () => this.formsSvc.refreshCount(),
    fetch: () => this.formsSvc.listForms(),
    apply: (all, background) => {
      // Donation pages come in the same answer but are listed in Donations, not here.
      const rows = all.filter((row) => !isDonationPage(row));
      this.donationPageIds = new Set(all.filter(isDonationPage).map((row) => row.id));
      this.forms.set(rows.map((row) => this.withUnsavedEdits(row)));
      if (background) this.afterBackgroundRefresh(rows);
      else void this.reconcileUrlWithLoadedForms(rows);
    },
    onError: (err) =>
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t load your forms. Refresh the page to try again.')),
  });
  protected readonly selectedId = signal<string | null>(null);
  protected readonly mode = signal<'browse' | 'edit' | 'create'>('browse');
  private readonly tabInAddress = injectTabInAddress(['form', 'responses', 'stall']);
  protected readonly tab = this.tabInAddress.tab;
  protected readonly archivedOpen = signal(false);
  protected readonly mutating = signal(false);
  protected readonly orgName = signal('Your organization');
  /** Every list, also those a form cannot add people to: an older form can still have one. */
  protected readonly lists = signal<TargetList[]>([]);
  protected readonly choosableLists = computed(() => this.lists().filter((list) => list.choosable));

  protected readonly submissions = signal<FormSubmissionRow[]>([]);
  protected readonly submissionsTotal = signal(0);
  protected readonly submissionsLoading = signal(false);
  protected readonly submissionsCursor = signal<number | null>(null);
  protected readonly submissionsLoadingMore = signal(false);

  /** True once the current form's responses have loaded at least once. Guards the
   *  responses tab's skeleton so the empty state never flashes before a fetch starts. */
  protected readonly submissionsLoaded = signal(false);

  // New-form flow state (mode 'create': step 1 picks a template card, step 2 names it).
  private readonly newFormModel = signal({ name: '' });
  protected readonly newForm = form(this.newFormModel, (p) => {
    maxLength(p.name, FORM_NAME_MAX);
    validate(p.name, ({ value }) =>
      value().trim()
        ? undefined
        : { kind: 'required', message: 'Give your form a name so that you can find it later.' },
    );
  });
  protected readonly newFormType = signal<FormType>('signup');
  protected readonly newFormStep = signal<1 | 2>(1);
  protected readonly creating = signal(false);
  private readonly confirmEmailDialog = viewChild<ModalShell>('confirmEmailDialog');

  protected readonly templateCards = TEMPLATE_CARDS;
  protected readonly elsewhereLinks = ELSEWHERE_LINKS;
  protected readonly newsFieldKey = FORM_NEWS_FIELD.key;
  /**
   * The fields the server would give a draft of some template. A survey's issue list is the campaign's
   * own, which only the server knows, so the template's fields stand in until this arrives.
   */
  private readonly serverTemplateFields = signal<{ type: FormType; fields: FormField[] } | null>(null);
  private readonly newFormFields = computed(() => {
    const type = this.newFormType();
    const loaded = this.serverTemplateFields();
    return loaded?.type === type ? loaded.fields : fieldsForTemplate(type);
  });

  /** What the draft will look like, drawn from the chosen template and the name typed so far. */
  protected readonly newFormPreview = computed<FormDetail>(() => {
    const now = new Date();
    return {
      id: '',
      name: this.newFormModel().name.trim() || `${this.chosenTemplate().title} form`,
      description: null,
      redirect_url: null,
      status: 'draft',
      type: this.newFormType(),
      form_type: 'standard',
      slug: null,
      submit_label: null,
      thanks_title: null,
      thanks_body: null,
      send_confirmation: false,
      confirm_subject: null,
      confirm_body: null,
      notify_team_on: false,
      target_tags: [],
      target_lists: [],
      fields: this.newFormFields(),
      preview_token: null,
      submission_count: 0,
      updated_at: now,
      created_at: now,
    };
  });
  protected readonly chosenTemplate = computed(
    () => TEMPLATE_CARDS.find((c) => c.type === this.newFormType()) ?? DEFAULT_TEMPLATE_CARD,
  );

  protected readonly selected = computed(() => this.forms().find((f) => f.id === this.selectedId()) ?? null);

  /** The preview pane's two surfaces, with the response count on the label ("numbers before clicks"). */
  protected readonly previewTabs = computed<PcTabOption[]>(() => [
    { id: 'form', label: 'Form' },
    { id: 'responses', label: 'Responses', badge: this.selected()?.submission_count ?? 0 },
    { id: 'stall', label: 'Sign-up sheet' },
  ]);

  /** Only read to send the old `?show=donation-pages` address on to Donations. Bound from the query. */
  public readonly show = input<string>();
  protected readonly activeForms = computed(() => this.forms().filter((f) => f.status !== 'archived'));
  protected readonly archivedForms = computed(() => this.forms().filter((f) => f.status === 'archived'));

  protected readonly totalSubmissions = computed(() =>
    this.forms().reduce((sum, f) => sum + (f.submission_count ?? 0), 0),
  );

  protected readonly countSentence = computed(() => {
    const archived = this.archivedForms().length;
    const parts = [countOf(this.forms().length, 'form'), countOf(this.totalSubmissions(), 'response')];
    if (archived > 0) parts.push(`${formatNumber(archived)} archived`);
    return parts.join(' · ');
  });

  protected readonly publicUrl = computed(() => {
    const form = this.selected();
    if (!form?.slug) return '';
    const tenantSlug = this.auth.getUser()?.tenant_slug;
    return publicPageUrl(tenantSlug, `f/${form.slug}`);
  });

  private readonly saveDebounced = debounce(() => void this.flushPatch({ quiet: true }), 400);
  private pendingPatch: UpdateFormType = {};
  /** The form the queued `pendingPatch` belongs to — captured when the patch is queued,
   *  so a debounced flush can never write one form's edits onto another after a switch. */
  private pendingPatchId: string | null = null;
  /** Failed patches for forms other than the one currently occupying `pendingPatch` — the
   *  single-slot queue can't hold them, so they wait here and are merged back in the next
   *  time that form is edited (see `patch()`), instead of being silently dropped. */
  private readonly retryQueue = new Map<string, UpdateFormType>();
  /** The fields the person has left since typing in them. Only these show what is wrong with their value. */
  private readonly leftFields = signal<ReadonlySet<CheckedField>>(new Set());
  protected readonly nameError = computed(() => this.problemWith('name'));
  protected readonly redirectError = computed(() => this.problemWith('redirect_url'));
  /** One save at a time per form. The answer to an older one would undo a newer edit. */
  private readonly saves = new Map<string, RunningSave>();

  // ── URL is the source of truth ─────────────────────────────────────────
  //
  // /forms · /forms/new · /forms/:id · /forms/:id/edit all resolve to this one
  // component (see forms-url-matcher.ts). These two inputs are the route's params,
  // bound by withComponentInputBinding(); every state change below is expressed as a
  // navigation, so the address bar, a refresh, a shared link and the back button all
  // agree on which form is open and whether it is being edited.
  public readonly formId = input<string>();
  public readonly formMode = input<string>();
  /** `/forms/new?template=survey` is step 2 of the New-form flow, so Back in the browser returns to the cards. */
  public readonly template = input<string>();

  /**
   * True when the list and a form fit side by side. A narrow screen shows one of them: the list at
   * `/forms`, and a form at its own address.
   */
  protected readonly sideBySide = signal(true);
  protected readonly showsList = computed(() => this.sideBySide() || !this.formId());
  protected readonly showsForm = computed(() => this.sideBySide() || !!this.formId());

  /** "Forms › <name> › Edit": the trail says what the address says. */
  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const forms: PcBreadcrumb = { label: 'Forms', route: '/forms' };
    if (this.mode() === 'create') return [forms, { label: 'New form' }];
    // Read on every screen, so this runs again after /forms is replaced by the first form's address.
    const address = this.formId();
    const form = this.sideBySide() || address ? this.selected() : null;
    if (this.mode() !== 'edit') return form ? [forms, { label: form.name }] : [forms];
    return form
      ? [forms, { label: form.name, route: ['/forms', form.id] }, { label: 'Edit' }]
      : [forms, { label: 'Edit' }];
  });

  constructor() {
    this.followScreenWidth();

    effect(() => {
      const id = this.formId() ?? null;
      const mode = this.formMode() ?? null;
      const template = this.template() ?? null;
      untracked(() => this.applyRoute(id, mode, template));
    });

    effect(() => {
      if (this.show() !== SHOW_DONATION_PAGES) return;
      untracked(() => void this.router.navigate(DONATION_PAGES_ROUTE, { replaceUrl: true }));
    });

    // The responses are read each time their tab is opened, also when a link or Back opened it.
    effect(() => {
      if (this.tab() !== 'responses' || !this.selectedId()) return;
      untracked(() => void this.loadSubmissions());
    });

    // Also published here, because browsing has no pc-detail-header. The header that goes away clears the trail
    // while the page is drawn, so this waits until that is done.
    const injector = inject(Injector);
    effect(() => {
      const crumbs = this.crumbs();
      afterNextRender(() => this.breadcrumbs.setCrumbs(crumbs), { injector });
    });
  }

  private followScreenWidth(): void {
    // Not available in the test environment, which keeps the wide layout.
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(SIDE_BY_SIDE);
    this.sideBySide.set(query.matches);
    const changed = (event: MediaQueryListEvent): void => {
      this.sideBySide.set(event.matches);
      // A window that was made wider has room for a form next to the list.
      if (event.matches && this.loaded() && this.router.url.startsWith('/forms')) {
        void this.reconcileUrlWithLoadedForms(this.forms());
      }
    };
    query.addEventListener('change', changed);
    inject(DestroyRef).onDestroy(() => query.removeEventListener('change', changed));
  }

  /** Fold the route's params into page state. Never navigates — that would loop. */
  private applyRoute(id: string | null, mode: string | null, template: string | null): void {
    if (mode === 'new') {
      // Reset the name on ENTRY only, so a re-run of this effect (a form list
      // refresh, say) can't wipe a half-filled step 2.
      if (this.mode() !== 'create') {
        this.newForm().reset({ name: '' });
        this.mode.set('create');
      }
      const chosen = TEMPLATE_CARDS.find((card) => card.type === template);
      this.newFormType.set(chosen?.type ?? 'signup');
      this.newFormStep.set(chosen ? 2 : 1);
      if (chosen) void this.loadTemplateFields(chosen.type);
      return;
    }

    if (id && id !== this.selectedId()) {
      // Flush any queued edits for the form we're leaving before switching.
      void this.flushPatch();
      this.selectedId.set(id);
      this.leftFields.set(new Set());
      this.resetSubmissionState();
    }

    this.mode.set(mode === 'edit' ? 'edit' : 'browse');
  }

  /** Reads what the draft would start with, so the preview shows the campaign's own issues. */
  private async loadTemplateFields(type: FormType): Promise<void> {
    try {
      const fields = await this.formsSvc.templateFields(type);
      // Not an answer that arrives after another template was chosen: it would replace that one's.
      if (this.newFormType() === type) this.serverTemplateFields.set({ type, fields });
    } catch {
      // The preview keeps the template's own fields.
    }
  }

  private resetSubmissionState(): void {
    this.submissions.set([]);
    this.submissionsTotal.set(0);
    this.submissionsLoaded.set(false);
    this.submissionsCursor.set(null);
  }

  /** Where a given form lives. The one place that builds a Forms URL. */
  private formUrl(id: string | null, mode?: 'edit'): unknown[] {
    if (!id) return ['/forms'];
    return mode ? ['/forms', id, mode] : ['/forms', id];
  }

  public ngOnInit(): void {
    void Promise.all([this.loader.load(), this.loadOrg(), this.loadLists()]);
  }

  public ngOnDestroy(): void {
    // Don't strand a queued edit behind the 400ms debounce when the page is torn down.
    void this.flushPatch();
  }

  // ── Loading ────────────────────────────────────────────────────────────

  /** Edits that are not saved yet stay on top of what the server returned. */
  private withUnsavedEdits(row: FormDetail): FormDetail {
    const save = this.saves.get(row.id);
    const unsaved = {
      ...this.retryQueue.get(row.id),
      ...save?.sending,
      ...save?.waiting,
      ...(this.pendingPatchId === row.id ? this.pendingPatch : {}),
    };
    return { ...row, ...asShown(unsaved) };
  }

  /** The parts of a background refresh beyond the list of forms itself. */
  private afterBackgroundRefresh(rows: FormDetail[]): void {
    void this.loadLists();
    if (this.tab() === 'responses' && this.submissionsLoaded()) void this.refreshSubmissions();
    // Keep the open form. Move only if it is gone, and never after the person has left this page.
    if (!this.selected() && this.router.url.startsWith('/forms')) void this.reconcileUrlWithLoadedForms(rows);
  }

  /**
   * Make the address bar agree with what was actually loaded, once — the list isn't
   * known until the fetch returns, so this can't happen in `applyRoute`.
   *
   * - bare `/forms` with forms to show → `/forms/<first>`, so the URL names what's on screen
   * - `/forms/<gone>` → the first form, said out loud rather than a blank pane
   *
   * A narrow screen shows the list at `/forms`, so there the first stays and the second goes to `/forms`.
   *
   * Always `replaceUrl`, because neither of these is a place the user asked to be and
   * neither belongs in their back history.
   */
  private async reconcileUrlWithLoadedForms(rows: FormDetail[]): Promise<void> {
    if (this.mode() === 'create') return;
    const routeId = this.formId() ?? null;
    const first = rows[0];
    if (this.show() === SHOW_DONATION_PAGES) return;
    if (routeId && this.donationPageIds.has(routeId)) {
      await this.router.navigate(['/donation-pages', routeId], { replaceUrl: true });
      return;
    }

    if (!routeId) {
      if (!first || !this.sideBySide()) return;
      this.selectedId.set(first.id);
      await this.router.navigate(this.formUrl(first.id), { replaceUrl: true });
      return;
    }

    if (rows.some((f) => f.id === routeId)) return;

    const next = this.sideBySide() ? (first?.id ?? null) : null;
    this.selectedId.set(next);
    await this.router.navigate(this.formUrl(next), { replaceUrl: true });
    this.alerts.showInfo(await this.whyNotShown(routeId));
  }

  /** The list holds the forms of the selected campaign only, so a form that is not in it may still exist. */
  private async whyNotShown(id: string): Promise<string> {
    try {
      const form = await this.formsSvc.getById(id, { skipErrorHandler: true });
      if (!form) return 'That form no longer exists. Showing your forms instead.';
      const campaignId = String(form.campaign_id);
      if (campaignId === this.campaignContext.activeCampaignId()) return FORM_NOT_OPENED;
      const name = this.campaignContext.campaigns().find((c) => c.id === campaignId)?.name;
      return name
        ? `That form belongs to the campaign “${name}”. Select that campaign to open it.`
        : 'That form belongs to another campaign. Select that campaign to open it.';
    } catch {
      return FORM_NOT_OPENED;
    }
  }

  private async loadOrg(): Promise<void> {
    try {
      await this.settings.load();
      const name = this.settings.getValue<string>('organization.name', '');
      if (name) this.orgName.set(name);
    } catch {
      /* org name is decorative; fall back to the default */
    }
  }

  private async loadLists(): Promise<void> {
    try {
      const res = await this.listsSvc.getAllWithCounts({ startRow: 0, endRow: MAX_PAGE_SIZE });
      this.lists.set(toTargetLists(res?.rows ?? []));
    } catch {
      /* audience list picker degrades gracefully to empty */
    }
  }

  // ── Selection / navigation ─────────────────────────────────────────────

  protected select(id: string, replaceUrl = false): void {
    if (this.selectedId() === id && this.mode() === 'browse' && this.showsForm()) return;
    // Flush before navigating, not after: the queued edit belongs to the form being
    // left, and waiting for the navigation to land would leave it in flight if the
    // navigation is blocked. `flushPatch` targets the captured id either way.
    void this.flushPatch();
    void this.router.navigate(this.formUrl(id), { replaceUrl });
  }

  protected setTab(tab: string): void {
    this.tabInAddress.open(tab);
  }

  protected enterEdit(): void {
    const form = this.selected();
    if (!form) return;
    void this.router.navigate(this.formUrl(form.id, 'edit'));
  }

  protected exitEdit(): void {
    // Don't strand a queued edit behind the 400ms debounce — persist it now.
    void this.flushPatch();
    void this.router.navigate(this.formUrl(this.selectedId()));
  }

  protected toggleArchived(): void {
    this.archivedOpen.update((v) => !v);
  }

  // ── Status verbs ───────────────────────────────────────────────────────

  protected async publish(): Promise<void> {
    await this.runVerb(
      (id) => this.formsSvc.publish(id),
      (f) => `Published “${f.name}”. The link now accepts responses.`,
      (f) => `“${f.name}” was not published, because your last change is not saved.`,
    );
  }

  protected async unpublish(): Promise<void> {
    await this.runVerb(
      (id) => this.formsSvc.unpublish(id),
      (f) => `Unpublished “${f.name}”. The public link is paused.`,
    );
  }

  /** Copies the draft's private preview link, making it first if the form has none. */
  protected async copyPreviewLink(): Promise<void> {
    const form = this.selected();
    if (!form || this.mutating()) return;
    this.mutating.set(true);
    const release = this.loader.hold();
    try {
      let token = form.preview_token;
      if (!token) {
        await this.saveEdits(form.id);
        const updated = await this.formsSvc.sharePreview(form.id);
        this.replaceForm(this.withUnsavedEdits(updated));
        token = updated.preview_token;
      }
      if (!token) return;
      await navigator.clipboard.writeText(`${this.publicUrl()}?${PREVIEW_LINK_PARAM}=${encodeURIComponent(token)}`);
      this.alerts.showSuccess(
        'Link copied. Anyone with the link can see this draft. It sends nothing until you publish.',
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t copy the link. Try again.'));
    } finally {
      this.mutating.set(false);
      release();
    }
  }

  protected async stopPreviewLink(): Promise<void> {
    const confirmed = await this.confirm.confirm({
      title: 'Turn the private link off?',
      message: 'The link stops working for everyone you sent it to. You can make a new one at any time.',
      confirmText: 'Turn it off',
      variant: 'danger',
    });
    if (!confirmed) return;
    await this.runVerb(
      (id) => this.formsSvc.stopPreview(id),
      () => 'The private link is turned off.',
    );
  }

  protected async archiveForm(): Promise<void> {
    await this.runVerb(
      (id) => this.formsSvc.archive(id),
      (f) => `Archived “${f.name}”. The public link now shows a closed notice.`,
    );
    void this.router.navigate(this.formUrl(this.selectedId()));
  }

  protected async restore(): Promise<void> {
    await this.runVerb(
      (id) => this.formsSvc.restore(id),
      (f) => `Restored “${f.name}” as a draft.`,
    );
  }

  private async runVerb(
    action: (id: string) => Promise<FormDetail>,
    message: (f: FormDetail) => string,
    refusal?: (f: FormDetail) => string,
  ): Promise<void> {
    const form = this.selected();
    if (!form || this.mutating()) return;
    this.mutating.set(true);
    const release = this.loader.hold();
    try {
      const allSaved = await this.saveEdits(form.id);
      if (!allSaved && refusal) {
        this.alerts.showError(refusal(form));
        return;
      }
      const updated = await action(form.id);
      this.replaceForm(this.withUnsavedEdits(updated));
      this.alerts.showSuccess(message(updated));
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t make that change. Try again.'));
    } finally {
      this.mutating.set(false);
      release();
    }
  }

  // ── New form flow (create mode) ────────────────────────────────────────

  protected openNewForm(): void {
    void this.router.navigate(['/forms', 'new']);
  }

  protected cancelNewForm(): void {
    void this.router.navigate(this.formUrl(this.sideBySide() ? this.selectedId() : null));
  }

  protected selectTemplate(type: FormType): void {
    void this.router.navigate(['/forms', 'new'], { queryParams: { template: type } });
  }

  protected readonly newFormSteps = computed(() => [
    { id: '1', label: 'Template' },
    { id: '2', label: 'Name', locked: this.newFormStep() < 2, lockedReason: 'Choose a template first' },
  ]);

  protected openNewFormStep(id: string): void {
    if (id === '1') this.backToTemplates();
  }

  protected backToTemplates(): void {
    void this.router.navigate(['/forms', 'new']);
  }

  protected async createForm(): Promise<void> {
    this.newForm().markAsTouched();
    if (this.newForm().invalid() || this.creating()) return;
    const name = this.newFormModel().name.trim();
    this.creating.set(true);
    const release = this.loader.hold();
    try {
      const type = this.newFormType();
      const created = await this.formsSvc.createForm({ name, type });
      this.forms.update((list) => [created, ...list]);
      this.selectedId.set(created.id);
      // Replace, not push: Back from the new draft's editor should go where the user
      // was before the stepper, not back into the stepper that just created it.
      await this.router.navigate(this.formUrl(created.id, 'edit'), { replaceUrl: true });
      this.alerts.showSuccess(
        `Draft created from the ${this.chosenTemplate().title} template. Adjust its fields, then publish.`,
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t create the form. Try again.'));
    } finally {
      this.creating.set(false);
      release();
    }
  }

  // ── Live editing (debounced patch) ─────────────────────────────────────

  /** Checks a field when the person leaves it, and shows the message under it. */
  protected leaveField(key: CheckedField): void {
    this.leftFields.update((left) => new Set([...left, key]));
  }

  /** While a field is being typed in, its value may be unfinished, so it shows no message. */
  private typingIn(key: CheckedField): void {
    this.leftFields.update((left) => new Set([...left].filter((field) => field !== key)));
  }

  private problemWith(key: CheckedField): string | null {
    if (!this.leftFields().has(key)) return null;
    const value = this.selected()?.[key] ?? undefined;
    return UpdateFormObj.shape[key].safeParse(value).success ? null : FIELD_PROBLEMS[key];
  }

  protected editName(value: string): void {
    this.typingIn('name');
    this.patch({ name: value });
  }

  protected editDescription(value: string): void {
    this.patch({ description: value });
  }

  protected editRedirect(value: string): void {
    this.typingIn('redirect_url');
    this.patch({ redirect_url: value });
  }

  protected editSubmitLabel(value: string): void {
    this.patch({ submit_label: value });
  }

  protected toggleConfirmEmail(on: boolean): void {
    this.patch({ confirm_email_on: on });
  }

  protected toggleNotifyTeam(on: boolean): void {
    this.patch({ notify_team_on: on });
  }

  protected toggleField(key: string, on: boolean): void {
    const form = this.selected();
    if (!form) return;
    if (key === 'email') {
      this.alerts.showInfo('Email stays on every form. It’s how each response is matched to a person.');
      return;
    }
    const fields = form.fields.map((f) => (f.key === key ? { ...f, on, required: on ? f.required : false } : f));
    this.patch({ fields });
  }

  protected toggleRequired(key: string): void {
    const form = this.selected();
    if (!form) return;
    if (key === 'email') {
      this.alerts.showInfo('Email is always required. A response can’t create a person without it.');
      return;
    }
    const fields = form.fields.map((f) => (f.key === key ? { ...f, required: !f.required, on: true } : f));
    this.patch({ fields });
  }

  /**
   * Reorder the field list, by drag or by the Move up and Move down buttons. Array order is render order on the public page and the embed,
   * so this saves through the same debounced patch path as the on/required toggles. Email may be
   * moved freely: normForm() keeps a field's stored position and only re-asserts the on+required
   * invariant, so reordering never breaks the identity key.
   */
  protected reorderField(move: ItemMove): void {
    const fields = moveItem(this.selected()?.fields ?? [], move);
    if (fields) this.patch({ fields });
  }

  protected addTag(raw: string): void {
    const form = this.selected();
    if (!form) return;
    // The rule of pc-tags, so that a tag has one name wherever it is added.
    const tag = raw.replace(',', '').toLowerCase().trim();
    if (!tag) return;
    if (form.target_tags.includes(tag)) {
      this.alerts.showInfo(`“${tag}” is already applied to responses.`);
      return;
    }
    this.patch({ target_tags: [...form.target_tags, tag] });
  }

  protected removeTag(tag: string): void {
    const form = this.selected();
    if (!form) return;
    this.patch({ target_tags: form.target_tags.filter((t) => t !== tag) });
  }

  protected addList(id: string): void {
    const form = this.selected();
    if (!form || !id || form.target_lists.includes(id)) return;
    this.patch({ target_lists: [...form.target_lists, id] });
  }

  protected removeList(id: string): void {
    const form = this.selected();
    if (!form) return;
    this.patch({ target_lists: form.target_lists.filter((l) => l !== id) });
  }

  protected listName(id: string): string {
    return this.lists().find((l) => l.id === id)?.name ?? id;
  }

  private patch(p: UpdateFormType): void {
    const form = this.selected();
    if (!form) return;
    // Safety net: if a queued patch still targets another form, flush it first so
    // the two forms' edits are never merged into one payload.
    if (this.pendingPatchId != null && this.pendingPatchId !== form.id) {
      void this.flushPatch();
    }
    // Optimistic local update so the preview reflects the change immediately.
    this.replaceForm({ ...form, ...asShown(p) });
    // Pick up any previously-failed patch for this form before queuing the new edit.
    const retry = this.retryQueue.get(form.id);
    if (retry) {
      this.retryQueue.delete(form.id);
      Object.assign(this.pendingPatch, retry);
    }
    Object.assign(this.pendingPatch, p);
    this.pendingPatchId = form.id;
    this.saveDebounced();
  }

  /** @param quiet for the save that runs while the person types: the field itself says what is wrong. */
  private async flushPatch({ quiet = false } = {}): Promise<void> {
    // The target id was captured when the patch was queued — never resolved at flush
    // time, which could point at a different form after a switch.
    const id = this.pendingPatchId;
    const patch = this.pendingPatch;
    this.pendingPatch = {};
    this.pendingPatchId = null;
    if (!id || Object.keys(patch).length === 0) return;
    // One value the server would refuse (a half-typed redirect address, an empty name) must not
    // stop the other edits from being saved. It stays on screen and is tried again with the next edit.
    const { valid, invalid, message } = splitFormPatch(patch);
    if (message !== null) {
      this.keepForRetry(id, invalid);
      if (!quiet) this.alerts.showError(message);
    }
    if (Object.keys(valid).length === 0) return;
    const running = this.saves.get(id);
    if (running) {
      Object.assign(running.waiting, valid);
      return running.done;
    }
    const save: RunningSave = { sending: valid, waiting: {}, done: Promise.resolve() };
    this.saves.set(id, save);
    save.done = this.sendEdits(id, save);
    return save.done;
  }

  /** Sends the edits of one form, and then those made meanwhile, until none is left or a save fails. */
  private async sendEdits(id: string, save: RunningSave): Promise<void> {
    const release = this.loader.hold();
    try {
      while (Object.keys(save.sending).length > 0) {
        const updated = await this.formsSvc.updateLive(id, save.sending);
        save.sending = save.waiting;
        save.waiting = {};
        this.replaceForm(this.withUnsavedEdits(updated));
      }
    } catch (err) {
      this.keepForRetry(id, { ...save.sending, ...save.waiting });
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save that change. Try again.'));
    } finally {
      this.saves.delete(id);
      release();
    }
  }

  /** Saves every edit of a form now, and waits for it. Returns false when one could not be saved. */
  private async saveEdits(id: string): Promise<boolean> {
    if (this.pendingPatchId !== null && this.pendingPatchId !== id) void this.flushPatch();
    const retry = this.retryQueue.get(id);
    if (retry) {
      this.retryQueue.delete(id);
      this.pendingPatch = { ...retry, ...this.pendingPatch };
      this.pendingPatchId = id;
    }
    await this.flushPatch();
    await this.saves.get(id)?.done;
    return this.pendingPatchId !== id && !this.retryQueue.has(id);
  }

  /**
   * Keep edits that were not saved so the next flush retries them (select/exitEdit/next edit) — but
   * never merge them under a different form's queued edits.
   */
  private keepForRetry(id: string, patch: UpdateFormType): void {
    if (this.pendingPatchId == null || this.pendingPatchId === id) {
      this.pendingPatch = { ...patch, ...this.pendingPatch };
      this.pendingPatchId = id;
      return;
    }
    // The slot now belongs to a different form's edit — stash this one in the retry queue instead
    // of discarding it; `patch()` merges it back in next time this form is edited.
    this.retryQueue.set(id, { ...this.retryQueue.get(id), ...patch });
  }

  // ── Archive / delete (edit mode) ───────────────────────────────────────

  protected canDelete(form: FormDetail): boolean {
    return form.status === 'draft' && (form.submission_count ?? 0) === 0;
  }

  protected async deleteDraft(): Promise<void> {
    const form = this.selected();
    if (!form || !this.canDelete(form)) return;
    const ok = await this.confirm.confirm({
      title: deleteTitle('form', form.name),
      message: 'This draft has no responses. Deleting it can’t be undone; archiving is the reversible option.',
      variant: 'danger',
    });
    if (!ok) return;
    const release = this.loader.hold();
    try {
      await this.formsSvc.deleteDraft(form.id);
      this.forms.update((list) => list.filter((f) => f.id !== form.id));
      const next = this.sideBySide() ? (this.forms()[0]?.id ?? null) : null;
      this.selectedId.set(next);
      // Replace: the deleted form's URL must not stay in history as a dead link.
      await this.router.navigate(this.formUrl(next), { replaceUrl: true });
      this.alerts.showSuccess(`Deleted “${form.name}”.`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t delete the form. Try again.'));
    } finally {
      release();
    }
  }

  // ── Public link ────────────────────────────────────────────────────────

  /** Why nobody can open the address yet; empty when they can. */
  protected readonly linkUnavailable = computed(() => {
    const form = this.selected();
    if (form?.status !== 'draft') return '';
    return 'Draft: only your team can see this preview. Publish the form to open its link, or copy a private preview link to show it to someone first.';
  });

  /** The codes that put the form on another website. */
  protected readonly embedCodes = computed<EmbedCode[]>(() => {
    const form = this.selected();
    if (form?.status !== 'published') return [];
    return [
      {
        label: 'The form as it is',
        code: framedPageCode(this.publicUrl(), form.name),
        hint: 'Copy this code and paste it into a page of your website. The form shows there and changes by itself when you edit it here.',
      },
      {
        label: 'Plain HTML',
        code: this.rawHtmlSnippet(),
        hint: 'For a web developer: your own page draws the form, with the fields that are on now. Copy the code again after you change them.',
      },
    ];
  });

  private rawHtmlSnippet(): string {
    const form = this.selected();
    if (!form) return '';
    const tenantSlug = this.auth.getUser()?.tenant_slug ?? '';
    const action = `${environment.apiUrl.replace(/\/$/, '')}/api/forms/submit/${form.slug}?t=${encodeURIComponent(tenantSlug)}`;
    const lines: string[] = [
      `<form action="${action}" method="POST">`,
      // People never see or fill this field. A program that fills every field does, and the server
      // then drops what it sent (HONEYPOT_FIELD in the backend's public-submission.stages.ts).
      `  <input type="text" name="_hp" style="display:none !important" tabindex="-1" autocomplete="off">`,
    ];
    for (const field of form.fields.filter((f) => f.on)) {
      const req = field.required ? ' required' : '';
      const star = field.required ? ' *' : '';
      const label = escapeHtmlAttr(field.label);
      if (field.type === 'area') {
        lines.push(`  <label>${label}${star}<br><textarea name="${field.key}"${req}></textarea></label>`);
      } else if (field.type === 'select') {
        lines.push(`  <label>${label}${star}<br><select name="${field.key}"${req}>`);
        // Without it the browser chooses the first answer for everyone who does not.
        lines.push(`    <option value="">Choose one</option>`);
        for (const opt of field.options ?? []) lines.push(`    <option>${escapeHtmlAttr(opt)}</option>`);
        lines.push(`  </select></label>`);
      } else if (field.type === 'checks') {
        lines.push(`  <fieldset><legend>${label}${star}</legend>`);
        for (const opt of field.options ?? []) {
          lines.push(
            `    <label><input type="checkbox" name="${field.key}" value="${escapeHtmlAttr(opt)}"> ${escapeHtmlAttr(opt)}</label>`,
          );
        }
        lines.push(`  </fieldset>`);
      } else if (field.type === 'checkbox') {
        lines.push(`  <label><input type="checkbox" name="${field.key}" value="yes"> ${label}</label>`);
      } else {
        const type = field.key === 'email' ? 'email' : 'text';
        lines.push(`  <label>${label}${star}<br><input type="${type}" name="${field.key}"${req}></label>`);
      }
    }
    lines.push(`  <button type="submit">${escapeHtmlAttr(form.submit_label || 'Submit')}</button>`);
    lines.push(`</form>`);
    return lines.join('\n');
  }

  // ── Confirmation-email dialog ──────────────────────────────────────────

  private readonly confirmEmailDraft = signal({ subject: '', body: '' });
  protected readonly confirmEmail = form(this.confirmEmailDraft, (p) => {
    maxLength(p.subject, CONFIRM_SUBJECT_MAX);
    maxLength(p.body, CONFIRM_BODY_MAX);
  });

  protected openConfirmEmail(): void {
    const form = this.selected();
    if (!form) return;
    this.confirmEmail().reset({ subject: form.confirm_subject ?? '', body: form.confirm_body ?? '' });
    this.confirmEmailDialog()?.show();
  }

  protected closeConfirmEmail(): void {
    this.confirmEmailDialog()?.close();
  }

  protected saveConfirmEmail(): void {
    if (this.confirmEmail().invalid()) return;
    const { subject, body } = this.confirmEmailDraft();
    this.patch({ confirm_subject: subject, confirm_body: body });
    this.closeConfirmEmail();
    this.alerts.showSuccess('Confirmation email updated.');
  }

  // ── Responses ──────────────────────────────────────────────────────────

  /** The newest responses request. A reply to an older one is ignored. */
  private submissionsRequest = 0;

  /** A sign-up sheet entry that waited for review is a response now. */
  protected onStallEntryAccepted(): void {
    const id = this.selectedId();
    this.forms.update((list) =>
      list.map((form) => (form.id === id ? { ...form, submission_count: (form.submission_count ?? 0) + 1 } : form)),
    );
    if (this.submissionsLoaded()) void this.refreshSubmissions();
  }

  /** Read the newest responses without clearing the rows or the ones added by "Load more". */
  private async refreshSubmissions(): Promise<void> {
    const id = this.selectedId();
    if (!id || this.submissionsLoading() || this.submissionsLoadingMore()) return;
    const request = ++this.submissionsRequest;
    try {
      const res = await this.formsSvc.getSubmissions(id);
      if (request !== this.submissionsRequest || this.selectedId() !== id) return;
      const newest = new Set(res.items.map((row) => row.id));
      const current = this.submissions();
      // Some known row in the reply means nothing is missing between it and the rows on screen.
      const older = current.some((row) => newest.has(row.id)) ? current.filter((row) => !newest.has(row.id)) : [];
      const items = [...res.items, ...older];
      this.submissions.set(items);
      this.submissionsTotal.set(res.total);
      // The cursor is the number of responses already read.
      this.submissionsCursor.set(items.length < res.total ? items.length : null);
    } catch {
      if (request !== this.submissionsRequest || this.selectedId() !== id) return;
      this.alerts.showError('We couldn’t refresh responses. The list may be out of date.');
    }
  }

  private async loadSubmissions(): Promise<void> {
    const id = this.selectedId();
    if (!id) return;
    const request = ++this.submissionsRequest;
    this.submissionsLoading.set(true);
    try {
      const res = await this.formsSvc.getSubmissions(id);
      if (request !== this.submissionsRequest || this.selectedId() !== id) return;
      this.submissions.set(res.items);
      this.submissionsTotal.set(res.total);
      this.submissionsCursor.set(res.nextCursor);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t load the responses. Refresh the page to try again.'));
    } finally {
      this.submissionsLoaded.set(true);
      this.submissionsLoading.set(false);
    }
  }

  protected async loadMoreSubmissions(): Promise<void> {
    const id = this.selectedId();
    const cursor = this.submissionsCursor();
    if (!id || cursor == null) return;
    const request = ++this.submissionsRequest;
    this.submissionsLoadingMore.set(true);
    try {
      const res = await this.formsSvc.getSubmissions(id, cursor);
      if (request !== this.submissionsRequest || this.selectedId() !== id) return;
      this.submissions.update((items) => [...items, ...res.items]);
      this.submissionsTotal.set(res.total);
      this.submissionsCursor.set(res.nextCursor);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t load more responses. Try again.'));
    } finally {
      this.submissionsLoadingMore.set(false);
    }
  }

  /** The responses with each answer under the question it belongs to, in the order the form asks them. */
  protected readonly responseRows = computed(() => {
    const fields = this.selected()?.fields ?? [];
    return this.submissions().map((row) => ({ row, answers: this.answersOf(row, fields) }));
  });

  private answersOf(row: FormSubmissionRow, fields: FormField[]): Answer[] {
    const asked = fields.map((field) => field.key);
    // An answer can belong to a question the form no longer has. It comes after the others.
    const keys = [...asked, ...Object.keys(row.answers).filter((key) => !asked.includes(key))];
    const answers: Answer[] = [];
    for (const key of keys) {
      const value = row.answers[key];
      if (PERSON_ANSWERS.has(key) || value == null || value === '') continue;
      const field = fields.find((f) => f.key === key);
      const text = Array.isArray(value) ? value.join(', ') : String(value);
      if (!text) continue;
      answers.push({
        question: field?.label ?? this.sentenceLabel.transform(key),
        text: field?.type === 'checkbox' && text === 'yes' ? 'Yes' : text,
      });
    }
    return answers;
  }

  // ── Helpers ────────────────────────────────────────────────────────────

  protected responsesText(form: FormDetail): string {
    return countOf(form.submission_count ?? 0, 'response');
  }

  protected noResponsesText(form: FormDetail): string {
    if (form.status === 'archived') return 'No responses yet. Anything collected stayed on people’s records.';
    return form.status === 'draft'
      ? 'No responses yet. Publish the form to open its link.'
      : 'No responses yet. Share the link to collect them. Each one becomes a person.';
  }

  protected editSubtitle(form: FormDetail): string {
    const saving = 'The preview updates as you type. Changes save automatically.';
    return form.status === 'draft' ? `${saving} Publish when you’re ready to share it.` : saving;
  }

  private replaceForm(updated: FormDetail): void {
    this.forms.update((list) => list.map((f) => (f.id === updated.id ? { ...f, ...updated } : f)));
  }

  protected typeChip(form: FormDetail): string {
    // The name the template card has, so a row and the card it came from read the same.
    return TEMPLATE_CARDS.find((card) => card.type === form.type)?.title ?? 'Form';
  }
}

function isDonationPage(form: FormDetail): boolean {
  return form.form_type === 'donation' || form.form_type === 'recurring_donation';
}
