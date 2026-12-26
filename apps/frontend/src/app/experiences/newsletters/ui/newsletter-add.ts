import {
  Component,
  DestroyRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { email, form, required } from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { computeScore, lintNewsletterContent, preflightBand, preflightHashInput, type PreflightResult } from '@common';

import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { DetailHeader } from '@uxcommon/components/detail-header/detail-header';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { AuthService } from '../../../auth/auth-service';
import { isBrowserOffline, isServerUnreachable, getUserErrorMessage } from '../../../services/api/user-message';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { warnBeforeTabCloses } from '../../../services/unsaved-changes-guard';
import { SettingsService } from '../../settings/services/settings-service';
import { DELETE_DRAFT_FAILED, deleteDraftDialog } from '../services/draft-deletion';
import { NewslettersService } from '../services/newsletters-service';
import { injectSendingSettings } from '../services/sending-settings';
import { IMAGE_UPLOADING_MESSAGE, confirmLeaveDuringUpload } from './image-upload-leave';
import {
  ONLY_SUBSCRIBED_TEXT,
  UNTITLED_NEWSLETTER,
  cancelledSchedule,
  estimatedPeopleLabel,
  extractId,
  lastChangedAt,
  payloadFromDraft,
  scheduleCancelledText,
  sendableFromAddresses,
} from './newsletter-add.helpers';
import {
  DEMO_SEND_TOOLTIP,
  FROM_ADDRESS_COACH,
  FROM_NAME_COACH,
  SUBJECT_COACH,
  type DetailField,
  type PreflightView,
  type SendQuota,
  type VerifiedDomainEntry,
} from './newsletter-add.model';
import { NewsletterComposeState } from './newsletter-add.state';
import { DraftAutosave, autosaveStatusView, type AutosaveOutcome } from './newsletter-autosave';
import { NewsletterAddAudienceStepComponent } from './parts/newsletter-add-audience-step';
import { NewsletterAddContentStepComponent } from './parts/newsletter-add-content-step';
import { NewsletterAddReviewStepComponent } from './parts/newsletter-add-review-step';
import { NewsletterAddSaveTemplateDialogComponent } from './parts/newsletter-add-save-template-dialog';
import { NewsletterAddTemplateStepComponent } from './parts/newsletter-add-template-step';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Stepper } from '@uxcommon/components/stepper/stepper';

const STEP_LABELS = ['Template', 'Content', 'Audience & details', 'Review & send'] as const;
const LOCKED_STEP_TOOLTIP = 'Complete the current step first';

/**
 * The newsletter compose wizard: the shell around four step components (`parts/`).
 *
 * This component keeps what the whole wizard depends on: step navigation, the one signal form for
 * the newsletter, loading and saving the draft, the deliverability check that gates sending, and
 * the send itself. State that the steps also read or write (the payload, the unsaved-changes
 * flag, the chosen template, the lists and tags, the audience estimate) lives in
 * `NewsletterComposeState`, which this component provides so each open wizard and its steps share
 * one instance.
 */
@Component({
  selector: 'pc-newsletter-add',
  imports: [
    Stepper,
    LoadingBlock,
    EmptyState,
    DetailHeader,
    RouterLink,
    Icon,
    NewsletterAddAudienceStepComponent,
    NewsletterAddContentStepComponent,
    NewsletterAddReviewStepComponent,
    NewsletterAddSaveTemplateDialogComponent,
    NewsletterAddTemplateStepComponent,
  ],
  providers: [NewsletterComposeState],
  templateUrl: './newsletter-add.html',
})
export class NewsletterAddComponent implements OnInit {
  private readonly alertSvc = inject(AlertService);
  private readonly authSvc = inject(AuthService);
  private readonly compose = inject(NewsletterComposeState);
  private readonly confirmDlg = inject(ConfirmDialogService);
  private readonly newslettersSvc = inject(NewslettersService);
  private readonly numberFormatter = new Intl.NumberFormat();
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly settingsSvc = inject(SettingsService);
  protected readonly sendingSettings = injectSendingSettings();
  private readonly injector = inject(Injector);
  private readonly timeFormatter = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

  private readonly user = this.authSvc.getUserSignal();
  /** Sending is blocked server-side during demo mode; the disabled buttons explain it (§2 explained-disabled). */
  protected readonly isDemo = computed(() => !!this.user()?.tenant_demo_mode_at);
  protected readonly demoSendTooltip = DEMO_SEND_TOOLTIP;

  /**
   * The newsletter this wizard writes to: the route id when opened as newsletters/:id/edit, null
   * while creating. Not readonly — a create that succeeds but whose send then fails records the id
   * here, so pressing Send again updates that newsletter instead of creating a second draft.
   */
  protected readonly editId = signal(this.route.snapshot.paramMap.get('id'));
  /** The stored newsletter's last change, as this page knows it. Sent with a save, see SaveCallOpts. */
  private loadedAt: Date | undefined;
  protected readonly isEditing = this.editId() !== null;
  /** Edit mode: true once the stored draft has been hydrated into the wizard. */
  protected readonly editLoaded = signal(false);
  /** Edit mode: the stored draft name, shown as the page title (§1 real record name). */
  protected readonly editName = signal('');
  private readonly _editLoading = createLoadingGate();
  protected readonly editLoading = this._editLoading.visible;

  // --- Sending identity: which From addresses this workspace may choose ------
  //
  // Declared above the form because the From-address validator reads `fromOptions`.

  /** Addresses the workspace has click-verified (`communications.verified_emails`). */
  protected readonly verifiedSenders = signal<string[]>([]);
  /** Domains the workspace has set up for sending, with their verification status. */
  protected readonly verifiedDomains = signal<VerifiedDomainEntry[]>([]);
  /** This workspace's own address on pplCRM's sending domain; empty when that option is off. */
  protected readonly platformFromEmail = signal<string>('');
  /** The workspace default From address, which the send falls back to when this wizard picks none. */
  protected readonly defaultFromEmail = signal<string>('');

  /**
   * The addresses the From picker may offer, which is exactly the set the server will accept (the
   * rules are in `sendableFromAddresses`). This list can legitimately be empty; when it is, the
   * wizard shows no picker and stores no From address, and the send uses the workspace default.
   */
  protected readonly fromOptions = computed<string[]>(() =>
    sendableFromAddresses(
      this.verifiedSenders(),
      this.verifiedDomains(),
      this.platformFromEmail(),
      this.defaultFromEmail(),
    ),
  );

  /** Raw wizard payload — the single source of truth the signal-form wraps. Held in the shared state. */
  protected readonly regularPayload = this.compose.payload;

  protected readonly regularForm = form(this.regularPayload, (p) => {
    required(p.subject, { message: SUBJECT_COACH });
    required(p.fromName, { message: FROM_NAME_COACH });
    // Required only while there is something to choose. A workspace that has verified a domain but
    // no individual address has an empty picker, and demanding a value the UI never offers would
    // make the details step impossible to pass. With no options the field stays empty, the
    // newsletter is stored with no From address, and the send uses the workspace default.
    required(p.fromAddress, { message: FROM_ADDRESS_COACH, when: () => this.fromOptions().length > 0 });
    email(p.fromAddress, { message: FROM_ADDRESS_COACH });
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => {
    const newsletters: PcBreadcrumb = { label: 'Newsletters', route: '/newsletters' };
    if (!this.isEditing) return [newsletters, { label: 'New newsletter' }];
    return [
      newsletters,
      { label: this.editName() || 'Untitled newsletter', route: ['/newsletters', this.editId() ?? ''] },
      { label: 'Edit' },
    ];
  });
  protected readonly startedFromText = computed(() => {
    const list = this.startedFrom();
    return list ? `Goes to the list “${list}”. Change this in the audience step.` : null;
  });

  /** The audience step while it is on screen; it owns the detail inputs the wizard focuses. */
  private readonly audienceStep = viewChild(NewsletterAddAudienceStepComponent);
  /** The content step while it is on screen; it owns the editor, which may be uploading an image. */
  private readonly contentStep = viewChild(NewsletterAddContentStepComponent);
  private readonly saveTemplateDialog = viewChild(NewsletterAddSaveTemplateDialogComponent);

  protected readonly currentStep = signal<StepIndex>(1);
  /**
   * High-water mark: the furthest step the wizard has ever reached. Stepping back must not re-lock
   * a step you already completed — otherwise "Back" silently throws away progress you can see.
   */
  protected readonly furthestStep = signal<StepIndex>(1);
  /** True while Save draft (or the leave prompt's save) is writing; drives that button's spinner. */
  protected readonly saving = signal(false);
  /** True from the moment Send is pressed (its confirm dialog included) until the send ends. */
  private readonly sending = signal(false);
  /** True while a confirmed send is being written. The fields are locked then. */
  protected readonly sendWriting = signal(false);
  /** True from the moment Delete draft is chosen (its question included) until that has ended. */
  private readonly deleting = signal(false);
  /** True once the draft is being deleted. The fields stay locked, unless the draft could not be deleted. */
  protected readonly deleteWriting = signal(false);
  /** True once the user has left the wizard: an answer that arrives later must not open a page. */
  private destroyed = false;
  /** True while the leave prompt is open, so autosave does not save what the user may discard. */
  private readonly leaving = signal(false);
  /** The draft write in flight, manual or automatic. Only one runs at a time. */
  private inFlight: Promise<AutosaveOutcome> | null = null;

  /** Saves the draft a few seconds after each change; see DraftAutosave. */
  private readonly autosave = new DraftAutosave({
    isDirty: () => this.dirty(),
    blockedReason: () => {
      if (this.sending()) return 'A send is in progress.';
      if (this.deleting() || this.deleteWriting()) return 'The draft is being deleted.';
      if (this.leaving()) return 'The leave prompt is open.';
      if (this.isEditing && !this.editLoaded()) return 'The draft is still loading.';
      return null;
    },
    save: () => this.writeDraftSerial('auto'),
  });

  /** The words next to Save draft: whether the work is saved, being saved, or why it is not. */
  protected readonly autosaveStatus = computed(() =>
    autosaveStatusView(this.autosave.state(), this.dirty(), this.isEditing, this.timeFormatter),
  );

  // --- Shared state this component also reads and writes (see NewsletterComposeState) ---

  protected readonly excludeListIds = this.compose.excludeListIds;
  protected readonly excludeTagsList = this.compose.excludeTagsList;
  protected readonly includeListIds = this.compose.includeListIds;
  protected readonly includeTagsList = this.compose.includeTagsList;
  protected readonly estimatedAudienceCount = this.compose.estimatedAudienceCount;
  protected readonly dirty = this.compose.dirty;
  protected readonly showFieldErrors = this.compose.showFieldErrors;
  private readonly requiresScheduleDate = this.compose.requiresScheduleDate;

  protected readonly stepIds: readonly WizardStepId[] = ['template', 'content', 'audience', 'review'];
  /** What the current step number means — the template switches on this. */
  protected readonly currentStepId = computed<WizardStepId>(() => this.stepIds[this.currentStep() - 1] ?? 'template');
  protected readonly isLastStep = computed(() => this.currentStep() >= this.stepIds.length);

  protected readonly stepperSteps = computed(() =>
    this.stepIds.map((id, index) => ({
      id,
      label: STEP_LABELS[index] ?? id,
      locked: !this.canReachStep(index + 1),
      lockedReason: LOCKED_STEP_TOOLTIP,
    })),
  );

  // --- Workspace prefill (the sender signals are declared above the form) ----

  protected readonly commsDefaultsApplied = signal(false);

  // --- Monthly send allowance (mirror of the server's send-guards math) -----

  /** null until loaded (or when the load failed — the server still enforces the gate). */
  protected readonly sendQuota = signal<SendQuota | null>(null);
  /** Free-plan subscriber-cap block, mirrored from the server's pre-send gate: set when the
   * workspace has more emailable subscribers than its plan allows, so no audience narrowing
   * fixes it — only trimming the list or upgrading does. */
  protected readonly subscriberCapBlock = computed(() => this.sendQuota()?.subscriberCapBlock ?? null);
  /** Why the Send button is disabled, if it is (§2 explained-disabled): demo mode, a missing
   * mailing address, or the plan's subscriber cap — all three are facts about the workspace, not
   * guesses about the audience.
   *
   * The monthly-allowance shortfall is deliberately NOT here. It is measured against
   * `estimatedAudienceCount()`, which double-counts people who are in more than one list or tag
   * and subtracts every excluded list in full — so it can refuse a send the server would accept.
   * It stays a warning on the Review step; the server's own gate is the one that decides. */
  protected readonly sendBlockedTooltip = computed<string | null>(() => {
    if (this.isDemo()) return this.demoSendTooltip;
    const settingsBlocker = this.sendingSettings.blocker();
    if (settingsBlocker) return settingsBlocker;
    const capBlock = this.subscriberCapBlock();
    if (capBlock && this.regularPayload().timingMode === 'now') {
      return `Your workspace has ${this.numberFormatter.format(capBlock.emailableCount)} emailable subscribers. The Free plan includes ${this.numberFormatter.format(capBlock.cap)}.`;
    }
    return null;
  });

  constructor() {
    warnBeforeTabCloses(() => this.dirty() || this.inFlight !== null || this.imageUploading());
    // Every change the user makes (the revision counter) restarts the autosave countdown.
    effect(() => {
      if (this.compose.revision() > 0) untracked(() => this.autosave.changed());
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.autosave.dispose();
    });
  }

  public ngOnInit(): void {
    // A stored draft names its campaign, so loadDraft loads its lists.
    const storedId = this.editId();
    if (storedId === null) void this.loadListsForNew();
    void this.compose.loadTags();
    void this.loadCommsDefaults();
    // A failure is reported when the zone is needed: by a save, or by opening a stored draft.
    this.compose.waitForZone().catch(() => undefined);
    void this.loadSendQuota();
    void this.compose.loadSavedTemplates();
    if (storedId !== null) {
      void this.loadDraft(storedId);
    } else {
      // Land directly in the wizard with the default template applied; not a user edit.
      this.compose.applyTemplate('empty');
      this.dirty.set(false);
    }
  }

  /** Loads the lists on offer and chooses the one the user came from, as "Send newsletter" on a list asks. */
  private async loadListsForNew(): Promise<void> {
    const listId = this.route.snapshot.queryParamMap.get('list');
    const loaded = await this.compose.loadLists();
    if (listId === null || !loaded || this.destroyed) return;
    if (!this.compose.startWithList(listId)) {
      this.alertSvc.showInfo('That list is not in this campaign. Choose who gets this newsletter in step 3.');
    }
  }

  /** The list a new newsletter started from, while it is still chosen. The audience step is two steps away. */
  protected readonly startedFrom = computed(() => {
    const id = this.compose.startedFromList();
    return id !== null && this.includeListIds().includes(id) ? this.compose.listName(id) : null;
  });

  /**
   * Route-level leave guard (wired via unsavedChangesGuard in dashboard.routes.ts).
   * Offers the way out of the trap, not just the two ways to lose: saving the draft
   * is the emphasized default, discarding is the de-emphasized escape.
   */
  public async canDeactivate(): Promise<boolean> {
    if (this.imageUploading() && !(await confirmLeaveDuringUpload(this.confirmDlg))) return false;
    if (!this.dirty()) return true;
    // Once the draft exists on the server (opened from Newsletters, or autosaved), leaving without
    // saving loses only the latest changes, not the draft; the prompt says which.
    const draftExists = this.editId() !== null;
    this.leaving.set(true);
    let choice: LeaveChoice | null;
    try {
      choice = await this.confirmDlg.choose<LeaveChoice>({
        title: 'Leave without saving?',
        message: draftExists
          ? 'Your latest changes to this draft newsletter are not saved yet. Discarding them keeps the draft as it was last saved.'
          : 'Your changes to your draft newsletter (template, audience and copy) are not saved yet. Save it as a draft to keep working on it later.',
        variant: 'warning',
        choices: [
          { label: draftExists ? 'Save changes' : 'Save draft', value: 'save', variant: 'info' },
          { label: draftExists ? 'Discard changes' : 'Discard draft', value: 'discard', variant: 'warning' },
        ],
        cancelText: 'Keep editing',
      });
    } finally {
      this.leaving.set(false);
    }
    // A failed save keeps the user on the wizard with their work intact (the toast says why).
    // A send or schedule may have ended while the prompt was open. Then nothing is left to save, and saving
    // again would turn the scheduled newsletter back into a draft.
    if (choice === 'save') return this.dirty() ? this.persistDraft() : true;
    return choice === 'discard';
  }

  // --- Step navigation ------------------------------------------------------

  protected canReachStep(step: number): boolean {
    return step <= this.furthestStep();
  }

  protected goToStep(targetStep: number): void {
    // Anything already reached is clickable; steps beyond it stay locked (they narrate why via tooltip).
    if (this.canReachStep(targetStep) && !this.mustWaitForImage()) {
      this.setStep(targetStep as StepIndex);
    }
  }

  protected openStep(id: string): void {
    this.goToStep(this.stepIds.findIndex((step) => step === id) + 1);
  }

  protected handleBack(): void {
    if (this.mustWaitForImage()) return;
    const step = this.currentStep();
    if (step === 1) {
      this.close();
    } else {
      this.setStep((step - 1) as StepIndex);
    }
  }

  protected handleNext(): void {
    if (this.mustWaitForImage()) return;
    const step = this.currentStep();

    if (this.currentStepId() === 'audience' && !this.validateDetails()) return;

    if (step >= this.stepIds.length) return;
    this.showFieldErrors.set(false);
    this.setStep((step + 1) as StepIndex);
  }

  /** True while an image uploads into the design. It is lost if the editor closes before it has finished. */
  private imageUploading(): boolean {
    return this.contentStep()?.imageUploading() ?? false;
  }

  /** Says why the content step cannot be closed yet, when it cannot. */
  private mustWaitForImage(): boolean {
    if (!this.imageUploading()) return false;
    this.alertSvc.showInfo(IMAGE_UPLOADING_MESSAGE);
    return true;
  }

  /** Jump to a step by meaning, not number. */
  private goToStepId(id: WizardStepId): void {
    const index = this.stepIds.indexOf(id);
    if (index >= 0) this.setStep((index + 1) as StepIndex);
  }

  /** The single writer for step state, so the high-water mark can never drift from where we've been. */
  private setStep(step: StepIndex): void {
    this.currentStep.set(step);
    if (step > this.furthestStep()) this.furthestStep.set(step);
  }

  protected close(): void {
    if (this.destroyed) return;
    void this.router.navigate(['../'], { relativeTo: this.route });
  }

  /** Opens the save-as-template dialog, which owns its name field and the save. */
  protected openSaveTemplate(): void {
    this.saveTemplateDialog()?.open();
  }

  // --- Deliverability preflight --------------------------------------------

  /** Full server check (lint + SpamAssassin + AI review) and the content key it was run for. */
  private readonly serverPreflight = signal<{ key: string; result: PreflightResult } | null>(null);
  protected readonly preflightRunning = signal(false);

  /** Canonical key of the current content — a stored server result is stale once this changes. */
  private readonly preflightContentKey = computed(() => {
    const raw = this.regularPayload();
    return preflightHashInput(raw.subject, raw.htmlContent, raw.plainTextContent);
  });

  /** Instant local lint of the current content — shown until a full server check runs. */
  private readonly quickPreflight = computed<PreflightView>(() => {
    const raw = this.regularPayload();
    const findings = lintNewsletterContent({
      subject: raw.subject,
      html: raw.htmlContent,
      plainText: raw.plainTextContent || undefined,
    });
    const score = computeScore(findings);
    return { score, band: preflightBand(score), findings, kind: 'quick', aiStatus: 'not_required' };
  });

  /** What the Review card and the confirm dialog show: the full check while it still matches the
   * content, otherwise the live quick check. */
  protected readonly preflightView = computed<PreflightView>(() => {
    const server = this.serverPreflight();
    if (server && server.key === this.preflightContentKey()) {
      const r = server.result;
      return { score: r.score, band: r.band, findings: r.findings, kind: 'full', aiStatus: r.aiStatus };
    }
    return this.quickPreflight();
  });

  protected async runFullPreflight(): Promise<void> {
    if (this.preflightRunning()) return;
    const raw = this.regularPayload();
    const key = this.preflightContentKey();
    this.preflightRunning.set(true);
    try {
      const result = await this.newslettersSvc.runPreflight({
        subject: raw.subject,
        html: raw.htmlContent,
        plainText: raw.plainTextContent || undefined,
      });
      this.serverPreflight.set({ key, result });
      if (this.currentStepId() !== 'review') {
        this.alertSvc.showInfo(`Deliverability score ${result.score}. The details are in the Review & send step.`);
      }
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t run the deliverability check. Try again.'));
    } finally {
      this.preflightRunning.set(false);
    }
  }

  // --- Save draft -----------------------------------------------------------

  protected async saveDraft(): Promise<void> {
    if (this.mustWaitForImage()) return;
    if (await this.persistDraft()) this.close();
  }

  /**
   * Writes the wizard's current state as a draft and reports whether it landed. Kept separate from
   * saveDraft() so the leave guard can save without navigating itself (the router is already
   * navigating), and can keep the user here when the save fails. Never closes the wizard.
   */
  private async persistDraft(): Promise<boolean> {
    if (this.saving() || this.deleteWriting()) return false;
    // Edit mode: never write an empty payload over the draft before hydration lands.
    if (this.isEditing && !this.editLoaded()) return false;
    const subject = this.regularPayload().subject || UNTITLED_NEWSLETTER;
    const createdNow = this.editId() === null;
    this.saving.set(true);
    try {
      const outcome = await this.writeDraftSerial('manual');
      if (!outcome.ok) {
        this.alertSvc.showError(outcome.reason);
        return false;
      }
      this.autosave.savedElsewhere();
      if (outcome.scheduleCancelled) {
        this.alertSvc.showWarn(scheduleCancelledText(subject));
        return true;
      }
      // Edit mode closes onto the draft's own page; create mode closes onto the list.
      const saved = createdNow ? `Saved draft "${subject}". Find it in Newsletters` : `Saved draft "${subject}"`;
      // The server stores one date-and-time value, so half of one cannot be kept. Say so.
      const { scheduledDate, scheduledTime } = this.regularPayload();
      const halfSchedule = this.requiresScheduleDate() && (scheduledDate !== '' || scheduledTime !== '');
      this.alertSvc.showSuccess(
        halfSchedule ? `${saved}. The send time was not saved because it needs both a date and a time` : saved,
      );
      return true;
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * Writes the draft once any write already in flight has finished, so two saves never run at the
   * same time and the second one sees the id the first one created.
   */
  private async writeDraftSerial(mode: 'manual' | 'auto'): Promise<AutosaveOutcome> {
    while (this.inFlight) await this.inFlight;
    // Autosave has nothing to do if the write it waited for already saved everything.
    if (mode === 'auto' && !this.dirty()) return { ok: true };
    const write = this.writeDraft(mode);
    this.inFlight = write;
    try {
      return await write;
    } finally {
      if (this.inFlight === write) this.inFlight = null;
    }
  }

  /**
   * A complete send time needs the workspace's time zone. Rejects with a message to show, which does not
   * advise to refresh the page: that would lose text that is not saved yet. The next save tries again.
   */
  private async waitForScheduleZone(): Promise<void> {
    if (this.regularPayload().timingMode !== 'schedule' || this.requiresScheduleDate()) return;
    try {
      await this.compose.waitForZone();
    } catch {
      throw new Error('We couldn’t load your workspace’s time zone, which the send time needs.');
    }
  }

  /**
   * One draft write. The first one in create mode creates the newsletter and remembers its id, so
   * every later save (automatic or not) updates that draft instead of creating another.
   */
  private async writeDraft(mode: 'manual' | 'auto'): Promise<AutosaveOutcome> {
    const silent = mode === 'auto';
    let scheduleCancelled = false;
    try {
      await this.waitForScheduleZone();
      const revision = this.compose.revision();
      const storedId = this.editId();
      if (storedId !== null) {
        const { loadedAt } = this;
        const saved = await this.newslettersSvc.update(storedId, this.buildPayload('draft'), { silent, loadedAt });
        this.loadedAt = lastChangedAt(saved) ?? loadedAt;
        scheduleCancelled = cancelledSchedule(saved);
      } else {
        const created = await this.newslettersSvc.add(this.buildPayload('draft'), { silent });
        const id = extractId(created);
        if (id) this.editId.set(id);
        this.loadedAt = lastChangedAt(created);
      }
      // A change made while the write was in flight is not in it, so it stays unsaved.
      if (this.compose.revision() === revision) this.dirty.set(false);
      return { ok: true, scheduleCancelled };
    } catch (err) {
      return { ok: false, reason: this.saveFailureReason(err) };
    }
  }

  /** The sentence that says why a draft write failed. */
  private saveFailureReason(err: unknown): string {
    if (isBrowserOffline()) return 'You appear to be offline.';
    // The shared no-reply wording ("check before trying again") is written for one-off actions;
    // a draft save is retried on its own, so it only needs to say what happened.
    if (isServerUnreachable(err)) return 'pplCRM did not answer.';
    return getUserErrorMessage(err, 'We couldn’t save your draft. Try again.');
  }

  // --- Delete draft ---------------------------------------------------------

  /** Deletes the stored draft and closes the editor. No save may follow: it would find no draft, or make a new one. */
  protected async deleteDraft(): Promise<void> {
    const id = this.editId();
    if (id === null || this.saving() || this.sending() || this.deleting() || this.mustWaitForImage()) return;
    // Autosave stays off from here, the question included.
    this.deleting.set(true);
    try {
      const name = this.regularPayload().subject || this.editName() || UNTITLED_NEWSLETTER;
      if (!(await this.confirmDlg.confirm(deleteDraftDialog(name)))) return;
      this.saving.set(true);
      this.deleteWriting.set(true);
      try {
        while (this.inFlight) await this.inFlight;
        await this.newslettersSvc.deleteDraft(id);
      } catch (err) {
        this.deleteWriting.set(false);
        this.alertSvc.showError(getUserErrorMessage(err, DELETE_DRAFT_FAILED));
        return;
      } finally {
        this.saving.set(false);
      }
      this.autosave.dispose();
      this.dirty.set(false);
      this.alertSvc.showSuccess(`Draft "${name}" deleted`);
      if (!this.destroyed) await this.router.navigate(['/newsletters']);
    } finally {
      this.deleting.set(false);
    }
  }

  // --- Send / schedule (with preflight) -------------------------------------

  protected async sendRegular(): Promise<void> {
    if (this.saving() || this.sending() || this.deleting() || this.deleteWriting()) return;
    // Autosave stays off from here (the confirm dialog included) until the send has ended.
    this.sending.set(true);
    try {
      await this.sendRegularInner();
    } finally {
      this.sending.set(false);
    }
  }

  private async sendRegularInner(): Promise<void> {
    if (this.isEditing && !this.editLoaded()) return;
    if (!this.validateDetails()) return;
    if (this.requiresScheduleDate()) {
      this.regularForm.scheduledDate().markAsTouched();
      this.regularForm.scheduledTime().markAsTouched();
      // The step says next to the fields what they need.
      this.showFieldErrors.set(true);
      return;
    }

    // The server enforces this again at send time; catching it here routes the user to the
    // findings instead of a failed request.
    const check = this.preflightView();
    if (check.band === 'blocked') {
      this.goToStepId('review');
      this.alertSvc.showError(
        `Deliverability score ${check.score} is too low to send. Fix the items flagged in the deliverability check first.`,
      );
      return;
    }

    try {
      await this.waitForScheduleZone();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t schedule this newsletter. Try again.'));
      return;
    }

    const raw = this.regularPayload();
    const scheduled = raw.timingMode === 'schedule';
    const count = this.estimatedAudienceCount();
    const subject = raw.subject || UNTITLED_NEWSLETTER;
    const whenLabel = scheduled ? this.scheduleWhenLabel() : 'now';

    const confirmed = await this.confirmDlg.confirm({
      title: scheduled ? `Schedule "${subject}" for ${whenLabel}?` : `Send "${subject}" now?`,
      message: this.preflightMessage(count),
      variant: 'info',
      icon: 'paper-airplane',
      confirmText: scheduled ? 'Schedule newsletter' : 'Send newsletter',
      cancelText: 'Keep editing',
      emphasizeCancel: true,
    });
    if (!confirmed) return;

    this.saving.set(true);
    this.sendWriting.set(true);
    let scheduleCancelled = false;
    try {
      // An autosave that started before Send was pressed finishes first, so its create (if it is
      // one) is not repeated below.
      while (this.inFlight) await this.inFlight;
      const storedId = this.editId();
      let targetId = storedId;
      const revision = this.compose.revision();
      const payload = this.buildPayload(scheduled ? 'scheduled' : 'draft');
      if (storedId !== null) {
        const { loadedAt } = this;
        const saved = await this.newslettersSvc.update(storedId, payload, { loadedAt, beforeSend: !scheduled });
        this.loadedAt = lastChangedAt(saved) ?? loadedAt;
        scheduleCancelled = cancelledSchedule(saved);
      } else {
        const created = await this.newslettersSvc.add(payload);
        targetId = extractId(created);
        // The newsletter now exists. Remember it, so a send that fails below (and any later Save
        // draft) updates this row instead of creating another draft on every retry.
        if (targetId) this.editId.set(targetId);
        this.loadedAt = lastChangedAt(created);
      }
      if (!scheduled && targetId) {
        await this.newslettersSvc.send(targetId);
      }
      const changedSince = this.compose.revision() !== revision;
      if (!changedSince) this.dirty.set(false);
      this.alertSvc.showSuccess(
        scheduled
          ? `Scheduled "${subject}" for ${whenLabel}; it goes out within a few minutes of that time`
          : `Queued "${subject}", sending now`,
      );
      if (changedSince && !this.destroyed) {
        // The newsletter just sent or scheduled must not change any more, so the next save creates
        // a new draft.
        this.editId.set(null);
        this.loadedAt = undefined;
        this.alertSvc.showInfo(
          'You changed the newsletter while it was being sent. That change is not in the email. It is still here, and will be saved as a new draft.',
        );
        return;
      }
      this.close();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t send this newsletter. Try again.'));
      // "Send now" first saves a draft. When the send is then refused, the newsletter has lost its schedule.
      // Without an answer it may have been sent, so nothing is said about that.
      if (scheduleCancelled && !isServerUnreachable(err)) this.alertSvc.showWarn(scheduleCancelledText(subject));
    } finally {
      this.sendWriting.set(false);
      this.saving.set(false);
    }
  }

  // --- Internals ------------------------------------------------------------

  /** Edit mode: hydrate the wizard from the stored draft, then land on the content step. */
  private async loadDraft(id: string): Promise<void> {
    using _ = this._editLoading.begin();
    try {
      const record: unknown = await this.newslettersSvc.getById(id, { skipErrorHandler: true });
      if (this.destroyed) return;
      const row = record && typeof record === 'object' ? (record as Record<string, unknown>) : null;
      if (!row) {
        this.alertSvc.showError('We couldn’t find this newsletter. It may have been deleted.');
        this.close();
        return;
      }
      if (row['status'] !== 'draft') {
        // Only drafts are editable; anything further along opens as its details/report page.
        void this.router.navigate(['/newsletters', id]);
        return;
      }
      const timeZone = await this.compose.waitForZone();
      if (this.destroyed) return;
      void this.compose.loadLists(row['campaign_id'] ? String(row['campaign_id']) : undefined);
      const name = typeof row['name'] === 'string' ? row['name'] : '';
      this.regularPayload.update((p) => payloadFromDraft(p, row, name, timeZone));
      this.loadedAt = lastChangedAt(row);
      this.editName.set(name);
      this.compose.selectedTemplate.set(null);
      // The template step is moot for an existing draft; its saved content is the design.
      this.setStep(2);
      // A saved draft already carries content, audience and details, so nothing is "not yet reached" —
      // reopening one must not re-lock the steps the user had already worked through.
      this.furthestStep.set(this.stepIds.length as StepIndex);
      this.editLoaded.set(true);
      this.dirty.set(false);
    } catch (err) {
      if (this.destroyed) return;
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t open this draft. Try again.'));
      this.close();
    }
  }

  private validateDetails(): boolean {
    this.markDetailsTouched();
    this.showFieldErrors.set(true);
    const invalidField = this.firstInvalidDetail();
    if (invalidField) {
      this.goToStepId('audience');
      this.focusField(invalidField);
      return false;
    }
    return true;
  }

  private firstInvalidDetail(): DetailField | null {
    if (this.regularForm.subject().invalid()) return 'subject';
    if (this.regularForm.fromName().invalid()) return 'fromName';
    // Only report the From address while the picker is on screen. With no addresses to choose from
    // the control is not rendered, so reporting a problem with it would stop the user at a step
    // they have no way to complete.
    if (this.fromOptions().length > 0 && this.regularForm.fromAddress().invalid()) return 'fromAddress';
    return null;
  }

  /** Moves the focus to a field of the audience step, which says next to the field what it needs. */
  private focusField(field: DetailField): void {
    const step = this.audienceStep();
    if (step) step.focusField(field);
    // The step has just been opened and is not drawn yet.
    else afterNextRender(() => this.audienceStep()?.focusField(field), { injector: this.injector });
  }

  private preflightMessage(count: number): string {
    const check = this.preflightView();
    const flagged = check.findings.length;
    const scoreLine =
      check.band === 'good'
        ? `Deliverability score ${check.score}. It looks good.`
        : `Deliverability score ${check.score}. ${flagged} item${flagged === 1 ? '' : 's'} worth fixing first (see the Review & send step).`;
    const base = `You chose ${estimatedPeopleLabel(count)}. ${ONLY_SUBSCRIBED_TEXT}, so it may go to far fewer. The exact number is worked out when it sends.`;
    // Not configurable: a hard bounce suppresses the address globally (email_suppressions),
    // so a send can never include one. The old `communications.skip_bounced` lookup had no UI
    // and could not have changed this.
    return `${scoreLine} ${base} People marked do not contact and addresses that bounced are skipped.`;
  }

  private scheduleWhenLabel(): string {
    return this.compose.scheduledWhenLabel() || 'the scheduled time';
  }

  private buildPayload(status: 'draft' | 'scheduled'): Parameters<NewslettersService['add']>[0] {
    const raw = this.regularPayload();
    // A draft keeps the planned date too. That never sends it: the server only fires newsletters
    // whose status is `scheduled`.
    const scheduledAt = raw.timingMode === 'schedule' ? this.compose.scheduledAt() : null;

    return {
      name: raw.subject || UNTITLED_NEWSLETTER,
      status,
      subject: raw.subject,
      preview_text: raw.previewText,
      audience_description: this.buildAudienceDescription(),
      target_lists: JSON.stringify({ include: raw.includeLists, exclude: raw.excludeLists }),
      segments: JSON.stringify({ include: raw.includeTags, exclude: raw.excludeTags }),
      html_content: raw.htmlContent,
      plain_text_content: raw.plainTextContent,
      // The sender identity chosen here is what the real send uses; null falls back to the
      // workspace default. The server re-checks the address against the verified senders.
      from_name: raw.fromName || null,
      from_email: raw.fromAddress || null,
      send_date: scheduledAt,
      total_recipients: this.estimatedAudienceCount(),
    };
  }

  private buildAudienceDescription(): string {
    const includeLists = this.includeListIds().map((id) => this.compose.listName(id));
    const includeTags = this.includeTagsList();
    const excludeLists = this.excludeListIds().map((id) => this.compose.listName(id));
    const excludeTags = this.excludeTagsList();

    const parts: string[] = [];
    if (includeLists.length || includeTags.length) {
      parts.push(
        `Targeting lists: [${includeLists.join(', ') || 'None'}], tags: [${includeTags.join(', ') || 'None'}]`,
      );
    }
    if (excludeLists.length || excludeTags.length) {
      parts.push(
        `Excluding lists: [${excludeLists.join(', ') || 'None'}], tags: [${excludeTags.join(', ') || 'None'}]`,
      );
    }
    return parts.length ? parts.join(' ') : 'No target audience configured.';
  }

  private markDetailsTouched(): void {
    this.regularForm.subject().markAsTouched();
    this.regularForm.fromName().markAsTouched();
    this.regularForm.fromAddress().markAsTouched();
  }

  protected async loadCommsDefaults(): Promise<void> {
    // Not read: the sender fields are not prefilled, and the audience step offers to try again.
    if (!(await this.sendingSettings.load())) return;
    this.verifiedSenders.set(this.settingsSvc.getValue<string[]>('communications.verified_emails', []) ?? []);
    this.verifiedDomains.set(
      this.settingsSvc.getValue<VerifiedDomainEntry[]>('communications.verified_domains', []) ?? [],
    );
    this.platformFromEmail.set(this.settingsSvc.getValue<string>('communications.platform_from_email', '') ?? '');

    const defaultName = this.settingsSvc.getValue<string>('communications.default_from_name', '');
    const defaultEmail = this.settingsSvc.getValue<string>('communications.default_from_email', '');
    this.defaultFromEmail.set(defaultEmail);
    let applied = false;
    if (defaultName && !this.regularPayload().fromName) {
      this.regularForm.fromName().value.set(defaultName);
      applied = true;
    }
    if (defaultEmail && this.fromOptions().includes(defaultEmail) && !this.regularPayload().fromAddress) {
      this.regularForm.fromAddress().value.set(defaultEmail);
      applied = true;
    }
    this.commsDefaultsApplied.set(applied);
  }

  private async loadSendQuota(): Promise<void> {
    try {
      this.sendQuota.set(await this.newslettersSvc.getSendQuota());
    } catch {
      // Non-fatal: the Review step just won't show the allowance line — the server still enforces it.
    }
  }
}

type StepIndex = 1 | 2 | 3 | 4;

type WizardStepId = 'template' | 'content' | 'audience' | 'review';

/** The two ways out of the leave guard; cancelling it (Keep editing) resolves to null instead. */
type LeaveChoice = 'save' | 'discard';
