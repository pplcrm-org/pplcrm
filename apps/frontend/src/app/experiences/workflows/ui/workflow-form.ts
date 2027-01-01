import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';
import {
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormField, form, submit, validateStandardSchema } from '@angular/forms/signals';
import { CdkDrag, CdkDragHandle, CdkDragPlaceholder, CdkDropList } from '@angular/cdk/drag-drop';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import {
  AddWorkflowObj,
  DATE_ARRIVES_MAX_DAYS_BEFORE,
  LAPSED_DEFAULT_DAYS,
  LAPSED_MAX_DAYS,
  LAPSED_MIN_DAYS,
  WORKFLOW_EMAIL_PLACEHOLDER,
  WORKFLOW_MAX_TASK_DUE_DAYS,
  WORKFLOW_MAX_WAIT,
  defaultMessageClassForTrigger,
  encodeDateArrivesConfig,
  isPrivilegedRole,
  lapsedSupporterDays,
  lockedMessageClassForTrigger,
  parseDateArrivesConfig,
  workflowStepProblem,
  DOOR_RESULT_TRIGGERS,
} from '@common';
import type {
  QueryBuilderGroupNode,
  WorkflowExitCondition,
  WorkflowMessageClass,
  WorkflowSendCondition,
  WorkflowStepKind,
  WorkflowTriggerType,
} from '@common';
import { Icon } from '@icons/icon';
import { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DetailHeader } from '@uxcommon/components/detail-header/detail-header';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { Input } from '@uxcommon/components/input/input';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { createModalDialog, nextDialogTitleId } from '@uxcommon/components/modal-shell/modal-dialog';
import { Notice } from '@uxcommon/components/notice/notice';
import { PcTabOption, TabPanel, Tabs } from '@uxcommon/components/tabs/tabs';
import { Textarea } from '@uxcommon/components/textarea/textarea';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { createRequestGuard } from '@uxcommon/request-guard';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { listRuleFields } from '@experiences/lists/services/list-rule-builder-fields';
import { TagsService } from '@experiences/tags/services/tags-service';
import { FormsService } from '@experiences/forms/services/forms-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { EventsFrontendService } from '@experiences/events/services/events-frontend-service';
import { QueryBuilderComponent, QueryBuilderField } from '@frontend/shared/components/query-builder/query-builder';
import { AuthService } from '../../../auth/auth-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { ShiftsService } from '../../shifts/services/shifts-service';
import { IMAGE_UPLOADING_MESSAGE, confirmLeaveDuringUpload } from '../../newsletters/ui/image-upload-leave';
import { VisualNewsletterEditorComponent } from '../../newsletters/ui/visual-newsletter-editor';
import { WorkflowsService } from '../services/workflows-service';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { CAN_WRITE, CanWriteDirective, WriteFieldsDirective } from '@uxcommon/write-access';
import {
  DOOR_RESULT_LABELS,
  EXIT_CONDITION_OPTIONS,
  SEND_CONDITION_OPTIONS,
  SequenceStep,
  SequenceStepPayload,
  STEP_KINDS,
  StepKindMeta,
  TRIGGER_CARDS,
  TRIGGER_GROUPS,
  newUid,
  runStateLabel,
  sendConditionLabel,
  stepKindMeta,
  triggerCardMeta,
} from '../models/automations.model';
import { AUTOMATION_RECIPES, type AutomationRecipe } from '../models/automation-recipes';
import { focusFirstInvalidField } from '@frontend/services/focus-first-invalid-field';
import { injectUnsavedChanges, warnBeforeTabCloses } from '@frontend/services/unsaved-changes-guard';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { type ItemMove, moveItem } from '../../../shared/components/move-buttons/item-move';
import { MoveButtons } from '../../../shared/components/move-buttons/move-buttons';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';

interface OptionRow {
  id: string;
  name: string;
}

/** A list, form or event as its picker loads it. */
interface CampaignOptionRow extends OptionRow {
  campaign_id: string | null;
}

/** What a dropdown of this page chooses from. */
type ChoiceSource =
  | 'tags'
  | 'forms'
  | 'lists'
  | 'shift statuses'
  | 'attendance'
  | 'door results'
  | 'events'
  | 'team members'
  | 'campaigns';

/** Choices that belong to one campaign: the server sends an Editor those of their own campaign only. */
const CAMPAIGN_CHOICES: readonly ChoiceSource[] = ['forms', 'lists', 'events', 'campaigns'];

interface RunRow {
  id: string;
  // 'pending' = the email is queued for delivery and has not been handed to the mail provider
  // yet; it becomes success, skipped or failed once the delivery job runs.
  status: 'pending' | 'success' | 'failed' | 'skipped';
  step_kind: string | null;
  step_number: number | null;
  error: string | null;
  opened_at: string | Date | null;
  clicked_at: string | Date | null;
  created_at: string | Date;
  person_id: string | number | null;
  person_first_name: string | null;
  person_last_name: string | null;
}

/**
 * Whether this page holds the automation's stored steps.
 *
 * `loaded` is the only state in which the step list on screen may be written back to the server.
 * `storedStepCount` is how many steps the server held at the last successful read or save; it
 * tells a save that removes every step apart from one that never had any.
 *
 * A new automation starts `loaded` with a count of 0: it has nothing to read.
 */
type StepsLoadState = { status: 'loading' } | { status: 'loaded'; storedStepCount: number } | { status: 'error' };

/**
 * Whether this page holds the automation's stored settings. A new automation starts `loaded`.
 * `missing`: the server answered that there is no such automation, so trying again does not help.
 */
type WorkflowLoadState = 'loading' | 'loaded' | 'missing' | 'error';

interface EnrollmentRow {
  id: string;
  person_id: string;
  status: string;
  current_step_number: number;
  enrolled_at: string | Date;
  person_first_name: string | null;
  person_last_name: string | null;
  person_email: string | null;
}

/** Contacts per page of the Enrolled contacts tab. */
const ENROLLMENTS_PER_PAGE = 50;

/** For the calls whose failure this page shows itself. */
const QUIET = { skipErrorHandler: true };

/** The parts of an automation that are not form fields, named as the leave prompt shows them. */
const OUTLINE_PARTS = ['trigger', 'email type', 'status', 'conditions', 'exit conditions', 'steps'] as const;
type OutlinePart = (typeof OUTLINE_PARTS)[number];

@Component({
  selector: 'pc-workflow-form',
  imports: [
    WriteFieldsDirective,
    CanWriteDirective,
    SentenceLabelPipe,
    StatusBadge,
    RouterModule,
    FormField,
    Icon,
    RecordActivities,
    VisualNewsletterEditorComponent,
    DetailHeader,
    Input,
    Notice,
    PcNumberPipe,
    Textarea,
    Tabs,
    TabPanel,
    QueryBuilderComponent,
    NgTemplateOutlet,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    CdkDragPlaceholder,
    MoveButtons,
    Menu,
    MenuTrigger,
    PcDatePipe,
    EmptyState,
    LoadFailed,
    LoadingBlock,
  ],
  templateUrl: './workflow-form.html',
  providers: [ShiftsService, TagsService, FormsService, ListsService, EventsFrontendService],
})
export class WorkflowFormComponent implements OnInit {
  /** False for a Viewer, who sees the values but may not change them. */
  protected readonly canWrite = inject(CAN_WRITE);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly workflowsSvc = inject(WorkflowsService);
  private readonly alertSvc = inject(AlertService);
  private readonly volunteerEventsSvc = inject(ShiftsService);
  protected readonly tagsSvc = inject(TagsService);
  private readonly formsSvc = inject(FormsService);
  private readonly listsSvc = inject(ListsService);
  private readonly usersSvc = inject(UserService);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly customFields = inject(CustomFieldsService);
  private readonly currentUser = inject(AuthService).getUserSignal();
  private readonly eventsSvc = inject(EventsFrontendService);
  private readonly dialogs = inject(ConfirmDialogService);
  /** True once the user has left: a save or a deletion that ends after that must not open another page. */
  private destroyed = false;

  private readonly _loading = createLoadingGate();
  protected readonly isLoading = this._loading.visible;

  /** Disables Save immediately on click — the loading gate stays false for its first
   *  300ms by design, which would leave a double-click window. */
  protected readonly saving = signal(false);

  /** Nothing in the app can enroll a person by hand yet, so an automation started that way would never run. */
  protected readonly triggerCards = TRIGGER_CARDS.filter((card) => card.type !== 'manual');
  protected readonly triggerGroups = TRIGGER_GROUPS.map((group) => ({
    ...group,
    triggers: this.triggerCards.filter((card) => card.group === group.id),
  }));
  protected readonly stepKinds = STEP_KINDS;

  protected readonly isNew = signal(true);
  protected readonly workflowId = signal<string | null>(null);
  private readonly tabInAddress = injectTabInAddress(['sequence', 'enrolled']);
  protected readonly activeTab = this.tabInAddress.tab;
  protected readonly triggerSelected = signal(false);
  /** The picker is open to replace a trigger that was chosen before, so that one can be kept. */
  protected readonly changingTrigger = signal(false);

  protected readonly editingEmailStepIndex = signal<number | null>(null);
  /** The email designer's editor while it is open. */
  private readonly emailEditor = viewChild(VisualNewsletterEditorComponent);
  private readonly emailDialogRef = viewChild<ElementRef<HTMLDialogElement>>('emailDialog');
  protected readonly emailDialogTitleId = nextDialogTitleId();
  /** The email as it was when the designer opened: what is put back when its changes are discarded. */
  private openedEmail: { uid: string; html: string | null; text: string | null } | null = null;
  private readonly emailDialog = createModalDialog({
    element: () => this.emailDialogRef()?.nativeElement,
    canDismiss: () => !this.emailEditor()?.imageUploading(),
    hasUnsavedWork: () => this.emailChangedSinceOpened(),
    close: () => this.discardEmailChanges(),
  });

  protected readonly steps = signal<SequenceStep[]>([]);
  /**
   * Audit finding COM-3: a save used to send whatever was in `steps`, including the empty list it
   * holds before the read returns and after the read fails. The server took that as "remove every
   * step" and ended every contact part-way through the sequence. Steps are now written back only
   * from the `loaded` state, and the step editor is withheld in the other two.
   */
  protected readonly stepsState = signal<StepsLoadState>({ status: 'loaded', storedStepCount: 0 });
  /**
   * Until the settings are read the form holds a new automation's defaults, and saving those would
   * turn a live automation into a manual draft. The form is shown and saved only once `loaded`.
   */
  protected readonly workflowState = signal<WorkflowLoadState>('loaded');
  /** One page of the enrolled contacts. The counts on this page come from `enrollmentCounts`. */
  protected readonly enrollments = signal<EnrollmentRow[]>([]);
  /** Null until they have been read: until then nothing is said about who is enrolled. */
  protected readonly enrollmentCounts = signal<{ total: number; active: number } | null>(null);
  protected readonly enrollmentsGate = createLoadingGate();
  /** The page of enrolled contacts on screen, from 0. */
  protected readonly enrollmentPage = signal(0);
  protected readonly enrollmentPageCount = computed(() =>
    Math.ceil((this.enrollmentCounts()?.total ?? 0) / ENROLLMENTS_PER_PAGE),
  );
  protected readonly enrollmentRangeLabel = computed(() => {
    const first = this.enrollmentPage() * ENROLLMENTS_PER_PAGE;
    const last = first + this.enrollments().length;
    return `${formatNumber(first + 1)}–${formatNumber(last)} of ${formatNumber(this.enrollmentCounts()?.total ?? 0)}`;
  });
  private readonly enrollmentsGuard = createRequestGuard(inject(DestroyRef));
  protected readonly runs = signal<RunRow[]>([]);
  protected readonly runsGate = createLoadingGate();

  // Picker option lists.
  protected readonly tags = signal<OptionRow[]>([]);
  private readonly webFormRows = signal<CampaignOptionRow[]>([]);
  private readonly webForms = computed(() => this.namedWithCampaign(this.webFormRows()));
  protected readonly volunteerEvents = signal<OptionRow[]>([]);
  /** Active workspace users, for the Notify team step. */
  protected readonly teamMembers = signal<OptionRow[]>([]);
  private readonly pickersLoaded = signal(false);
  /** The choices whose request failed, so a stored one that is missing is not known to be gone. */
  private readonly failedChoices = signal<readonly ChoiceSource[]>([]);
  private readonly eventRows = signal<CampaignOptionRow[]>([]);
  private readonly endedEventRows = signal<CampaignOptionRow[]>([]);
  /** Upcoming events, and the stored one when it has ended: new registrations for others cannot arrive. */
  private readonly events = computed<OptionRow[]>(() => {
    const stored = this.payload().trigger_event_id;
    const ended = this.namedWithCampaign(this.endedEventRows().filter((event) => event.id === stored));
    return [
      ...ended.map((event) => ({ ...event, name: `${event.name} (ended)` })),
      ...this.namedWithCampaign(this.eventRows()),
    ];
  });
  // Rich list rows so the add-to-list step and the date trigger can filter by type.
  private readonly listRows = signal<ListOptionRow[]>([]);
  /**
   * Static lists of people: the ones the add_to_list step can write to, and the only ones whose
   * members start a `list_joined` automation (smart lists compute their own members).
   */
  protected readonly staticPeopleLists = computed<OptionRow[]>(() =>
    this.namedWithCampaign(this.listRows().filter((l) => !l.is_dynamic && l.object === 'people')),
  );
  /** date_arrives audience: any people list (enrollments are person rows). */
  protected readonly peopleLists = computed<OptionRow[]>(() =>
    this.namedWithCampaign(this.listRows().filter((l) => l.object === 'people')),
  );
  /**
   * Campaigns that carry an end date — the only ones a date trigger can count down to. The label carries
   * the date, so the author sees what the trigger counts down to. The stored one stays without its date.
   */
  protected readonly datedCampaigns = computed<OptionRow[]>(() =>
    this.campaignContext
      .campaigns()
      .filter((c) => c.enddate || c.id === this.dateArrivesCampaignId())
      .map((c) => ({ id: c.id, name: `${c.name} — ${c.enddate ? `ends ${c.enddate}` : 'no end date'}` })),
  );

  // date_arrives config (encoded into trigger_event_id as DateArrivesConfigObj JSON).
  protected readonly dateArrivesDaysBefore = signal<number>(14);
  protected readonly dateArrivesCampaignId = signal<string>('');
  protected readonly dateArrivesListId = signal<string>('');
  protected readonly dateArrivesMaxDays = DATE_ARRIVES_MAX_DAYS_BEFORE;

  protected readonly maxWait = WORKFLOW_MAX_WAIT;
  protected readonly maxTaskDueDays = WORKFLOW_MAX_TASK_DUE_DAYS;
  protected readonly lapsedMinDays = LAPSED_MIN_DAYS;
  protected readonly lapsedMaxDays = LAPSED_MAX_DAYS;

  // "End the sequence early when..." — sequence-level goals the drip worker checks per tick.
  protected readonly exitConditionOptions = EXIT_CONDITION_OPTIONS;
  protected readonly exitConditions = signal<WorkflowExitCondition[]>([]);
  protected readonly sendConditionOptions = SEND_CONDITION_OPTIONS;

  // ONLY ENROLL IF — reuses the shared query-builder (person scalar fields the backend evaluates).
  protected readonly conditions = signal<QueryBuilderGroupNode>(emptyConditions());
  /** The rules of a smart list of people, so that anything a list can ask, an automation can too. */
  protected readonly conditionFields = computed<QueryBuilderField[]>(() =>
    listRuleFields('people', this.campaignContext.seatLabel(), this.customFields.fields()).map((field) =>
      FIRST_EDITOR_FIELDS.includes(field.name) ? { ...field, retiredOperators: FIRST_EDITOR_OPS } : field,
    ),
  );
  /** The campaign stored with the conditions. Null until one is chosen or saved. */
  private readonly storedConditionsCampaignId = signal<string | null>(null);
  /** The campaign whose support levels, gifts and knocks the conditions read. */
  protected readonly conditionsCampaignId = computed(
    () => this.storedConditionsCampaignId() ?? this.campaignContext.activeCampaignId(),
  );
  protected readonly conditionsCampaigns = computed<OptionRow[]>(() =>
    this.campaignContext.campaigns().map((campaign) => ({ id: String(campaign.id), name: campaign.name })),
  );
  /** With one campaign there is nothing to choose, unless the stored one is another. */
  protected readonly asksConditionsCampaign = computed(
    () =>
      this.hasConditions() &&
      (this.conditionsCampaigns().length > 1 ||
        this.isUnknownChoice(this.conditionsCampaignId() ?? '', this.conditionsCampaigns())),
  );

  protected readonly payload = signal<{
    name: string;
    description: string;
    trigger_type: WorkflowTriggerType;
    trigger_event_id: string;
    message_class: WorkflowMessageClass;
    status: 'active' | 'draft' | 'paused';
  }>({
    name: '',
    description: '',
    trigger_type: 'manual',
    trigger_event_id: '',
    message_class: defaultMessageClassForTrigger('manual'),
    status: 'draft',
  });

  protected readonly form = form(this.payload, (p) => {
    validateStandardSchema(p, AddWorkflowObj);
  });

  /** Narrates "Unsaved changes · N fields" and powers canDeactivate below. */
  protected readonly unsavedChanges = injectUnsavedChanges(
    this.form,
    this.payload,
    computed(() => this.changedParts()),
  );

  /**
   * The parts the author edits through buttons and pickers rather than form fields, as they would be
   * saved. The form does not see these change, so they are compared with what was last loaded or saved.
   */
  private readonly outline = computed<Readonly<Record<OutlinePart, string>>>(() => {
    const { trigger_type, trigger_event_id, message_class, status } = this.payload();
    return {
      trigger: JSON.stringify([trigger_type, trigger_event_id]),
      'email type': message_class,
      status,
      conditions: JSON.stringify([this.conditionsForSave(), this.storedConditionsCampaignId()]),
      'exit conditions': JSON.stringify(this.exitConditions()),
      steps: JSON.stringify(this.toStepPayload()),
    };
  });
  /** Holds no entry for a part that has not been read yet, so that part never counts as changed. */
  private readonly savedOutline = signal<Partial<Record<OutlinePart, string>>>({});
  private readonly changedParts = computed(() => {
    const saved = this.savedOutline();
    const current = this.outline();
    return OUTLINE_PARTS.filter((part) => saved[part] !== undefined && saved[part] !== current[part]);
  });

  /** The status the server holds. The one in `payload` can be a choice that is not saved yet. */
  protected readonly storedStatus = computed<'active' | 'draft' | 'paused'>(() => {
    const status = this.savedOutline().status;
    return status === 'active' || status === 'paused' ? status : 'draft';
  });
  protected readonly runState = computed(() => runStateLabel(this.storedStatus()));

  protected readonly tabs = computed<PcTabOption[]>(() => [
    { id: 'sequence', label: 'Sequence designer' },
    {
      id: 'enrolled',
      label: 'Enrolled contacts',
      badge: this.isNew() ? undefined : formatCount(this.enrollmentCounts()?.total),
      disabled: this.isNew(),
      tooltip: this.isNew() ? 'Save the automation to enroll contacts' : undefined,
    },
  ]);

  /** How many contacts are part-way through the sequence right now. Saving re-numbers steps and
   *  the server remaps these enrollments onto the new order, so the editor says so up front. */
  protected readonly activeEnrollmentCount = computed(() => this.enrollmentCounts()?.active ?? 0);

  protected readonly triggerMeta = computed(() => triggerCardMeta(this.payload().trigger_type));

  /** The class the current trigger forces, or null when the author may choose. Drives whether
   *  the Email type control is a selector or a read-only line. */
  protected readonly lockedMessageClass = computed<WorkflowMessageClass | null>(() =>
    lockedMessageClassForTrigger(this.payload().trigger_type),
  );

  // The trigger needs a specific target (tag / form / list / shift status / event). Manual and
  // the event-less triggers don't; date_arrives has its own three-part config block instead.
  protected readonly triggerNeedsTarget = computed(() => {
    const t = this.payload().trigger_type;
    return (
      t === 'tag_added' ||
      t === 'web_form_submitted' ||
      t === 'list_joined' ||
      t === 'volunteer_shift_status' ||
      t === 'event_attendance' ||
      t === 'door_result' ||
      t === 'event_registered'
    );
  });

  protected readonly triggerTargetOptions = computed<OptionRow[]>(() => {
    switch (this.payload().trigger_type) {
      case 'tag_added':
        return this.tags();
      case 'web_form_submitted':
        return this.webForms();
      case 'list_joined':
        return this.staticPeopleLists();
      case 'volunteer_shift_status':
        return SHIFT_STATUS_OPTIONS;
      case 'event_attendance':
        return ATTENDANCE_OPTIONS;
      case 'door_result':
        return DOOR_RESULT_OPTIONS;
      case 'event_registered':
        return this.events();
      default:
        return [];
    }
  });

  /** Where the options of {@link triggerTargetOptions} come from. */
  protected readonly triggerTargetSource = computed<ChoiceSource>(() => {
    switch (this.payload().trigger_type) {
      case 'web_form_submitted':
        return 'forms';
      case 'list_joined':
        return 'lists';
      case 'volunteer_shift_status':
        return 'shift statuses';
      case 'event_attendance':
        return 'attendance';
      case 'door_result':
        return 'door results';
      case 'event_registered':
        return 'events';
      default:
        return 'tags';
    }
  });

  protected readonly pageTitle = computed(() => {
    // Until the automation is read, its name is not known.
    if (this.workflowState() !== 'loaded') return 'Automation';
    return this.isNew() && !this.triggerSelected() ? 'New automation' : this.payload().name || 'Untitled automation';
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: 'Automations', route: '/automations' },
    { label: this.pageTitle() },
  ]);

  /** True once there are settings on the page to edit: the trigger is chosen and what is stored was read. */
  protected readonly editorOpen = computed(() => this.triggerSelected() && this.workflowState() === 'loaded');

  protected readonly subtitle = computed(() => {
    if (this.isNew() && !this.triggerSelected()) return 'Start from a recipe, or choose what starts it.';
    return this.canWrite() ? 'Set who enters and what happens next.' : 'Who enters and what happens next.';
  });

  constructor() {
    // The designer is on the page only while an email is open, so the dialog is shown once it is there.
    effect(() => {
      const shown = this.emailDialogRef();
      untracked(() => {
        if (!shown) {
          this.emailDialog.returnFocus();
          return;
        }
        // The editor has filled an empty email with its starter design by now, which is not the author's change.
        this.openedEmail = this.emailInDesigner();
        this.emailDialog.show();
      });
    });
    warnBeforeTabCloses(() => this.emailEditor()?.imageUploading() ?? false);
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
  }

  public ngOnInit(): void {
    void this.loadPickers();
    void this.loadCustomFields();
    const id = this.route.snapshot.paramMap.get('id');
    if (id && id !== 'add') {
      this.isNew.set(false);
      this.workflowId.set(id);
      this.triggerSelected.set(true);
      void this.loadWorkflow();
      void this.loadSteps();
      void this.loadEnrollments();
      void this.loadRuns();
    } else {
      this.isNew.set(true);
      this.triggerSelected.set(false);
      this.savedOutline.set(this.outline());
    }
  }

  // ── Recipes ────────────────────────────────────────────────────────────────
  protected readonly recipes = AUTOMATION_RECIPES;

  /** Prefill the builder from a recipe: trigger + starter sequence, still a draft to review. */
  protected applyRecipe(recipe: AutomationRecipe): void {
    this.payload.update((p) => ({
      ...p,
      name: recipe.name,
      description: recipe.description,
      trigger_type: recipe.trigger_type,
      trigger_event_id: recipe.trigger_event_id ?? '',
      message_class: defaultMessageClassForTrigger(recipe.trigger_type),
    }));
    this.exitConditions.set([...(recipe.exit_conditions ?? [])]);
    this.steps.set(
      recipe.steps.map((step) => ({
        uid: newUid(),
        kind: step.kind,
        config: step.config ?? {},
        delay_days: step.delay_days,
        delay_unit: step.delay_unit,
        subject: step.subject,
        preview_text: step.preview_text,
        html_content: step.html_content,
        plain_text_content: step.plain_text_content,
      })),
    );
    this.closeTriggerPicker();
  }

  // ── Trigger picker ─────────────────────────────────────────────────────────
  protected selectTrigger(type: WorkflowTriggerType): void {
    // The trigger it had: its form, event, list or days stay as they were chosen.
    if (this.changingTrigger() && type === this.payload().trigger_type) {
      this.keepTrigger();
      return;
    }
    const meta = triggerCardMeta(type);
    this.payload.update((p) => ({
      ...p,
      trigger_type: type,
      // supporter_lapsed stores its inactivity threshold (days) in trigger_event_id.
      trigger_event_id: type === 'supporter_lapsed' ? String(LAPSED_DEFAULT_DAYS) : '',
      // The trigger decides the email type: locked triggers force it, ambiguous ones reset to
      // the safe default ('marketing') for the author to change. Server-side normalization in
      // the workflows controller re-applies the same rule on save.
      message_class: defaultMessageClassForTrigger(type),
      name: p.name || `${meta ? meta.title : 'New'} automation`,
    }));
    if (type === 'date_arrives') {
      // Fresh three-part config; syncDateArrivesConfig writes trigger_event_id once all
      // three parts are chosen (empty until then, which the server refuses to activate).
      this.dateArrivesDaysBefore.set(14);
      this.dateArrivesCampaignId.set('');
      this.dateArrivesListId.set('');
    }
    // Only when the stored steps are known: an unread list is also empty, and it is not blank.
    if (this.stepsState().status === 'loaded' && this.steps().length === 0) {
      // Seed a sensible first step so the sequence isn't blank.
      this.steps.set([this.makeStep('send_email')]);
    }
    this.closeTriggerPicker();
  }

  protected changeTrigger(): void {
    this.changingTrigger.set(true);
    this.triggerSelected.set(false);
  }

  /** Closes the picker and leaves the trigger, with what it is limited to, as it was. */
  protected keepTrigger(): void {
    this.closeTriggerPicker();
  }

  private closeTriggerPicker(): void {
    this.changingTrigger.set(false);
    this.triggerSelected.set(true);
  }

  /** True when something is stored but the dropdown has no option for it, so it needs its own. */
  protected isUnknownChoice(id: string | null | undefined, options: readonly OptionRow[]): boolean {
    return !!id && !options.some((option) => option.id === id);
  }

  /**
   * Shown by a dropdown whose stored choice is not among its options. It asks for another choice only
   * when the stored one is gone: the automation runs whether or not this page may show the choice.
   */
  protected unknownChoiceLabel(source: ChoiceSource): string {
    if (!this.pickersLoaded()) return 'Loading…';
    if (this.failedChoices().includes(source)) return 'We couldn’t load the choices. Reload the page to see this one.';
    const role = this.currentUser()?.role;
    return role && !isPrivilegedRole(role) && CAMPAIGN_CHOICES.includes(source)
      ? 'Not available in your campaign. Ask an administrator.'
      : 'Saved choice not found. Choose again.';
  }

  /**
   * Automations belong to the workspace, so an administrator chooses from the records of every campaign.
   * Those of the selected campaign come first, and the others are named with their campaign.
   */
  private namedWithCampaign(rows: readonly CampaignOptionRow[]): OptionRow[] {
    const selected = this.campaignContext.activeCampaignId();
    const campaigns = new Map(this.campaignContext.campaigns().map((c) => [c.id, c]));
    const others: OptionRow[] = [];
    const own: OptionRow[] = [];
    for (const { id, name, campaign_id } of rows) {
      const campaign = campaign_id === null || campaign_id === selected ? undefined : campaigns.get(campaign_id);
      if (!campaign) own.push({ id, name });
      else
        others.push({ id, name: `${name} — ${campaign.name}${campaign.status === 'archived' ? ' (archived)' : ''}` });
    }
    return [...own, ...others];
  }

  protected setTriggerTarget(id: string): void {
    this.payload.update((p) => ({ ...p, trigger_event_id: id }));
  }

  /**
   * Puts the typed number of quiet days into the range the daily check accepts, on the page as well,
   * so the number shown is the number that runs.
   */
  protected setLapsedDays(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    const typed = parseInt(input.value, 10);
    const days = Number.isNaN(typed)
      ? LAPSED_DEFAULT_DAYS
      : Math.min(LAPSED_MAX_DAYS, Math.max(LAPSED_MIN_DAYS, typed));
    input.value = String(days);
    this.setTriggerTarget(input.value);
  }

  // ── date_arrives config ────────────────────────────────────────────────────
  /** Puts the typed number into the allowed range, on the page as well, so the number shown is the one that runs. */
  protected setDateArrivesDays(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    const days = wholeNumberIn(input.value, 0, DATE_ARRIVES_MAX_DAYS_BEFORE) ?? 0;
    input.value = String(days);
    this.dateArrivesDaysBefore.set(days);
    this.syncDateArrivesConfig();
  }

  protected setDateArrivesCampaign(id: string): void {
    this.dateArrivesCampaignId.set(id);
    this.syncDateArrivesConfig();
  }

  protected setDateArrivesList(id: string): void {
    this.dateArrivesListId.set(id);
    this.syncDateArrivesConfig();
  }

  /** Encode the three-part config into trigger_event_id — empty until every part is chosen,
   *  which the server accepts on a draft and refuses to activate. */
  private syncDateArrivesConfig(): void {
    const campaignId = this.dateArrivesCampaignId();
    const listId = this.dateArrivesListId();
    const encoded =
      campaignId && listId
        ? encodeDateArrivesConfig({
            days_before: this.dateArrivesDaysBefore(),
            campaign_id: campaignId,
            list_id: listId,
          })
        : '';
    this.payload.update((p) => ({ ...p, trigger_event_id: encoded }));
  }

  protected setStatus(status: 'active' | 'paused'): void {
    this.payload.update((p) => ({ ...p, status }));
  }

  /** Only reachable from the selector shown for ambiguous triggers; locked triggers render a
   *  read-only line instead, and the server re-forces their class on save regardless. */
  protected setMessageClass(value: string): void {
    const cls: WorkflowMessageClass = value === 'relationship' ? 'relationship' : 'marketing';
    this.payload.update((p) => ({ ...p, message_class: cls }));
  }

  // ── Sequence editing ───────────────────────────────────────────────────────
  protected addStepAt(index: number, kind: WorkflowStepKind): void {
    const current = [...this.steps()];
    current.splice(index, 0, this.makeStep(kind));
    this.steps.set(current);
    if (kind === 'send_email') this.editingEmailStepIndex.set(index);
  }

  /** Removes a step at once. The message offers Undo, because an email step holds written text. */
  protected removeStep(index: number): void {
    const removed = this.steps()[index];
    if (!removed) return;
    const previous = this.steps()[index - 1]?.uid ?? null;
    this.steps.set(this.steps().filter((_, i) => i !== index));
    this.alertSvc.showSuccess('Step removed', { label: 'Undo', run: () => this.putStepBack(removed, index, previous) });
  }

  /**
   * Puts a removed step back after the step it followed, also when others were added or moved since.
   * When that step is gone too, it goes back to the number it had, or to the end.
   */
  private putStepBack(step: SequenceStep, index: number, previous: string | null): void {
    if (this.destroyed) {
      this.alertSvc.showInfo('The step was not put back, because the automation is no longer open.');
      return;
    }
    const steps = this.steps();
    if (steps.some((s) => s.uid === step.uid)) return;
    const after = previous === null ? -1 : steps.findIndex((s) => s.uid === previous);
    const at = after >= 0 ? after + 1 : Math.min(index, steps.length);
    this.steps.set([...steps.slice(0, at), step, ...steps.slice(at)]);
    // The email designer may be open on a step that has just moved down by one.
    this.editingEmailStepIndex.update((open) => (open !== null && open >= at ? open + 1 : open));
  }

  /**
   * Reorder steps, by drag or by the Move up and Move down buttons. step_number is derived from array index on save (saveSteps assigns
   * idx + 1), so moving an item in this signal is all that's needed — the new order is persisted
   * the next time the automation is saved. The sequence stays editable in every status, so no
   * status guard is needed here (add/remove aren't guarded either).
   */
  protected reorderStep(move: ItemMove): void {
    const steps = moveItem(this.steps(), move);
    if (steps) this.steps.set(steps);
  }

  /** What a screen reader calls a step. Two steps can be of the same kind, so the number is part of it. */
  protected stepName(step: SequenceStep, index: number): string {
    return `step ${index + 1}, ${stepKindMeta(step.kind).label}`;
  }

  /** On `change`, not on each key: a number that is still being typed must not be corrected. */
  protected setStepDelay(index: number, event: Event): void {
    const input = event.target;
    const step = this.steps()[index];
    if (!step || !(input instanceof HTMLInputElement)) return;
    const delay = wholeNumberIn(input.value, 0, WORKFLOW_MAX_WAIT[step.delay_unit]) ?? 0;
    input.value = String(delay);
    this.updateStep(index, { delay_days: delay });
  }

  protected setStepDelayUnit(index: number, unit: 'days' | 'hours'): void {
    const step = this.steps()[index];
    if (!step) return;
    // A number that is allowed in hours can be too long in days.
    this.updateStep(index, { delay_unit: unit, delay_days: Math.min(step.delay_days, WORKFLOW_MAX_WAIT[unit]) });
  }

  protected setStepTag(index: number, tagId: string): void {
    const step = this.steps()[index];
    if (!step) return;
    const tag = this.tags().find((t) => t.id === tagId);
    this.updateStep(index, { config: { ...step.config, tag_id: tagId, tag_name: tag?.name ?? null } });
  }

  protected setStepList(index: number, listId: string): void {
    const step = this.steps()[index];
    if (!step) return;
    const list = this.staticPeopleLists().find((l) => l.id === listId);
    this.updateStep(index, { config: { ...step.config, list_id: listId || null, list_name: list?.name ?? null } });
  }

  protected setStepTaskTitle(index: number, title: string): void {
    const step = this.steps()[index];
    if (!step) return;
    this.updateStep(index, { config: { ...step.config, task_title: title } });
  }

  protected setStepTaskAssignee(index: number, userId: string): void {
    const step = this.steps()[index];
    if (!step) return;
    const member = this.teamMembers().find((m) => m.id === userId);
    this.updateStep(index, {
      config: { ...step.config, task_assignee_id: userId || null, task_assignee_name: member?.name ?? null },
    });
  }

  /** An empty field means no due date; 0 means the day the step runs. */
  protected setStepTaskDueDays(index: number, event: Event): void {
    const input = event.target;
    const step = this.steps()[index];
    if (!step || !(input instanceof HTMLInputElement)) return;
    const days = wholeNumberIn(input.value, 0, WORKFLOW_MAX_TASK_DUE_DAYS);
    input.value = days === null ? '' : String(days);
    this.updateStep(index, { config: { ...step.config, task_due_days: days } });
  }

  protected setStepNotifyMessage(index: number, message: string): void {
    const step = this.steps()[index];
    if (!step) return;
    this.updateStep(index, { config: { ...step.config, notify_message: message || null } });
  }

  protected setStepPreviewText(index: number, preview: string): void {
    this.updateStep(index, { preview_text: preview || null });
  }

  /** What is still missing from a step. The server refuses to turn on an automation with such a step. */
  protected stepProblem(step: SequenceStep): string | null {
    return workflowStepProblem(step);
  }

  protected setStepNotifyMember(index: number, userId: string): void {
    const step = this.steps()[index];
    if (!step) return;
    const member = this.teamMembers().find((m) => m.id === userId);
    this.updateStep(index, {
      config: { ...step.config, notify_user_id: userId || null, notify_user_name: member?.name ?? null },
    });
  }

  protected setStepEmailSubject(index: number, subject: string): void {
    this.updateStep(index, { subject });
  }

  protected setStepSendCondition(index: number, value: string): void {
    const step = this.steps()[index];
    if (!step) return;
    const condition = value === '' ? null : (value as WorkflowSendCondition);
    this.updateStep(index, { config: { ...step.config, send_condition: condition } });
  }

  /** A send condition only makes sense once an earlier email exists to check against. */
  protected hasEarlierEmailStep(index: number): boolean {
    return this.steps().some((s, i) => i < index && s.kind === 'send_email');
  }

  protected stepConditionLabel(step: SequenceStep): string | null {
    return sendConditionLabel(step.config.send_condition);
  }

  protected toggleExitCondition(value: WorkflowExitCondition): void {
    this.exitConditions.update((current) =>
      current.includes(value) ? current.filter((c) => c !== value) : [...current, value],
    );
  }

  protected exitConditionChecked(value: WorkflowExitCondition): boolean {
    return this.exitConditions().includes(value);
  }

  protected stepMeta(kind: WorkflowStepKind): StepKindMeta {
    return stepKindMeta(kind);
  }

  // ── Test email ─────────────────────────────────────────────────────────────
  /** Which step's email is being sent as a test, by its `uid`. */
  protected readonly sendingTestOf = signal<string | null>(null);
  protected readonly isDemo = computed(() => !!this.currentUser()?.tenant_demo_mode_at);

  /** Sends the email as it is on the page, saved or not, to the signed-in user. */
  protected async sendTestEmail(index: number): Promise<void> {
    const step = this.steps()[index];
    if (!step || this.sendingTestOf() !== null || this.saysImageIsUploading()) return;
    const problem = workflowStepProblem(step);
    if (problem !== null) {
      this.alertSvc.showError(`This email is not finished. ${problem}`);
      return;
    }
    this.sendingTestOf.set(step.uid);
    try {
      const { to, hasFromAddress } = await this.workflowsSvc.sendTestEmail({
        subject: step.subject,
        preview_text: step.preview_text,
        html_content: step.html_content,
        plain_text_content: step.plain_text_content,
      });
      this.alertSvc.showSuccess(
        hasFromAddress
          ? `Sent a test to ${to}`
          : `Sent a test to ${to}. It came from a pplCRM address. Choose your own under Workspace → Communications, or the automation cannot send this email.`,
      );
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t send the test email. Try again.'));
    } finally {
      this.sendingTestOf.set(null);
    }
  }

  // ── Email designer modal ───────────────────────────────────────────────────
  protected openEmailDesigner(index: number): void {
    this.editingEmailStepIndex.set(index);
  }

  protected closeEmailDesigner(): void {
    if (this.saysImageIsUploading()) return;
    this.editingEmailStepIndex.set(null);
  }

  /** Escape. A second Escape would close the dialog whatever the page does, so the key itself is stopped. */
  protected onEmailDesignerKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && !event.defaultPrevented && this.saysImageIsUploading()) event.preventDefault();
    else this.emailDialog.onKeydown(event);
  }

  protected onEmailDesignerCancel(event: Event): void {
    if (event.target === event.currentTarget && this.saysImageIsUploading()) event.preventDefault();
    else this.emailDialog.onCancel(event);
  }

  /** The finished image is written into the open editor, so closing it before then would lose the image. */
  private saysImageIsUploading(): boolean {
    if (!this.emailEditor()?.imageUploading()) return false;
    this.alertSvc.showInfo(IMAGE_UPLOADING_MESSAGE);
    return true;
  }

  private emailInDesigner(): { uid: string; html: string | null; text: string | null } | null {
    const index = this.editingEmailStepIndex();
    const step = index === null ? undefined : this.steps()[index];
    return step ? { uid: step.uid, html: step.html_content, text: step.plain_text_content } : null;
  }

  private emailChangedSinceOpened(): boolean {
    const opened = this.openedEmail;
    const now = this.emailInDesigner();
    return !!opened && !!now && (opened.html !== now.html || opened.text !== now.text);
  }

  /** Closes the designer and puts the email back as it was. The user agreed when there was a change. */
  private discardEmailChanges(): void {
    const opened = this.openedEmail;
    if (opened && this.emailChangedSinceOpened()) {
      this.steps.update((steps) =>
        steps.map((step) =>
          step.uid === opened.uid ? { ...step, html_content: opened.html, plain_text_content: opened.text } : step,
        ),
      );
    }
    this.editingEmailStepIndex.set(null);
  }

  protected editingEmailHtml(): string {
    const i = this.editingEmailStepIndex();
    return i == null ? '' : this.steps()[i]?.html_content || '';
  }

  /**
   * The email of the open step for someone who may only read it. Safe to trust because it is only bound
   * to the `srcdoc` of a frame with every restriction on, where nothing in it can run or reach the page.
   */
  protected readonly editingEmailPreview = computed<SafeHtml>(() =>
    this.sanitizer.bypassSecurityTrustHtml(this.editingEmailHtml()),
  );

  protected editingEmailText(): string {
    const i = this.editingEmailStepIndex();
    return i == null ? '' : this.steps()[i]?.plain_text_content || '';
  }

  protected onEmailHtmlChange(html: string): void {
    const i = this.editingEmailStepIndex();
    if (i != null) this.updateStep(i, { html_content: html });
  }

  protected onEmailTextChange(text: string): void {
    const i = this.editingEmailStepIndex();
    if (i != null) this.updateStep(i, { plain_text_content: text });
  }

  // ── ONLY ENROLL IF ─────────────────────────────────────────────────────────
  protected onConditionsChange(): void {
    // The query-builder mutates the group node in place; re-emit to refresh the signal.
    this.conditions.set({ ...this.conditions() });
  }

  protected setConditionsCampaign(id: string): void {
    this.storedConditionsCampaignId.set(id || null);
  }

  protected hasConditions(): boolean {
    return this.conditions().rules.length > 0;
  }

  /**
   * "Add condition" seeds a rule with a field and an operator but no value, and a saved rule with
   * an empty value is evaluated as `field is ''` — it matches almost nobody, silently. Drop those
   * rules (and any group they leave empty) at save; if nothing survives, save no conditions.
   */
  private conditionsForSave(): QueryBuilderGroupNode | null {
    const pruned = pruneBlankRules(this.conditions());
    return pruned.rules.length > 0 ? pruned : null;
  }

  // ── Save / delete ──────────────────────────────────────────────────────────
  /**
   * Saves the page as it is. A new automation is stored as a draft, and a stored one keeps its status
   * unless the page changed it. The page stays open, so that it can say whether the automation runs.
   *
   * @param done called instead of navigating, so the leave guard can save without fighting the
   * router (it is already mid-navigation).
   * @returns whether the write landed — the guard needs it to decide whether to let the
   * navigation through or keep the user on the form with their edits.
   */
  protected async save(done?: () => void): Promise<boolean> {
    if (this.saving()) return false;
    if (this.workflowState() !== 'loaded') {
      this.alertSvc.showError('This automation has not loaded, so nothing was saved. Load it again first.');
      return false;
    }
    this.form().markAsTouched();
    if (!this.form().valid()) {
      this.alertSvc.showError(
        this.payload().name.trim() ? 'The name can have at most 100 characters.' : 'Enter a name for the automation.',
      );
      focusFirstInvalidField(this.host.nativeElement);
      return false;
    }

    let saved = false;
    this.saving.set(true);
    try {
      await submit(this.form, {
        action: async () => {
          const end = this._loading.begin();
          try {
            const raw = this.payload();
            const conditions = this.conditionsForSave();
            const data = {
              ...raw,
              trigger_event_id: raw.trigger_event_id ? raw.trigger_event_id : null,
              conditions,
              conditions_campaign_id: conditions ? this.conditionsCampaignId() : null,
              exit_conditions: this.exitConditions().length > 0 ? this.exitConditions() : null,
            };
            // Read together, before the first await: a step read that returns while the
            // automation itself is being saved must not change what this save believes it holds.
            const stepsState = this.stepsState();
            const stepPayload = this.toStepPayload();
            // What this save writes. An edit made while it runs still counts as unsaved after it.
            const { steps, ...settings } = this.outline();
            const markSaved = (): void => {
              this.savedOutline.set(stepsState.status === 'loaded' ? { ...settings, steps } : settings);
              if (this.payload() === raw) this.form().reset();
            };

            // Sent only when it was changed on this page: somebody may have paused the automation from
            // the list since, and sending the status this page read would switch it on again.
            const { status, ...withoutStatus } = data;
            const statusChanged = this.savedOutline().status !== status;
            const changes = statusChanged ? data : withoutStatus;

            if (this.isNew()) {
              const { id: newId } = await this.workflowsSvc.addWithSteps(data, stepPayload);
              this.workflowId.set(newId);
              this.isNew.set(false);
              this.stepsState.set({ status: 'loaded', storedStepCount: stepPayload.length });
              this.workflowsSvc.triggerRefresh();
              markSaved();
              this.savedOutline.set({ ...settings, steps });
              this.alertSvc.showSuccess(savedMessage(status, statusChanged));
              saved = true;
              if (typeof done === 'function') done();
              else if (!this.destroyed) void this.router.navigate(['/automations', newId]);
            } else {
              const id = this.workflowId();
              if (id) {
                // Steps that were never read are not written back. The editor withholds the step
                // list in that state, so there are no step edits to lose.
                if (stepsState.status !== 'loaded') {
                  await this.workflowsSvc.update(id, changes);
                } else {
                  await this.workflowsSvc.updateWithSteps(id, changes, stepPayload, {
                    // Removing every step ends every contact part-way through, so the server
                    // refuses an empty list unless told it is meant. It is meant only when this
                    // page read stored steps and the user then removed them all.
                    confirmRemoveAll: stepPayload.length === 0 && stepsState.storedStepCount > 0,
                  });
                  this.stepsState.set({ status: 'loaded', storedStepCount: stepPayload.length });
                }
              }
              this.workflowsSvc.triggerRefresh();
              markSaved();
              this.alertSvc.showSuccess(
                stepsState.status === 'error'
                  ? 'Automation settings saved. The steps were left unchanged because they could not be loaded.'
                  : savedMessage(status, statusChanged),
              );
              saved = true;
              if (typeof done === 'function') {
                done();
              } else {
                void this.loadRuns();
                if (id && !statusChanged) void this.showStoredStatus(id);
              }
            }
          } catch (err) {
            this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t save the automation. Try again.'));
            // Only an automation that is on refuses unfinished emails. When somebody switched it on elsewhere,
            // this page must show that, or it offers no way to pause it.
            const id = this.workflowId();
            if (id && this.savedOutline().status === this.payload().status) void this.showStoredStatus(id);
          } finally {
            end();
          }
          return null;
        },
      });
    } finally {
      this.saving.set(false);
    }
    return saved;
  }

  /**
   * Saves the page and switches the automation on in one request. The server checks what only a running
   * automation needs: the parts of a date trigger, and emails that can be sent. When it refuses, nothing is
   * saved and the page goes back to the earlier status, so that a later save does not switch it on.
   */
  protected async saveAndActivate(): Promise<boolean> {
    if (this.saving()) return false;
    if (this.stepsState().status !== 'loaded') {
      this.alertSvc.showError('The steps have not loaded, so the automation was not activated. Load them again first.');
      return false;
    }
    const before = this.payload().status;
    if (this.steps().length === 0) {
      this.alertSvc.showError('Add at least one step before you activate the automation.');
      return false;
    }
    const unfinished = this.steps().findIndex((step) => workflowStepProblem(step) !== null);
    const step = this.steps()[unfinished];
    if (step) {
      this.alertSvc.showError(`Step ${unfinished + 1} is not finished. ${workflowStepProblem(step)}`);
      return false;
    }
    this.setStatus('active');
    const saved = await this.save();
    if (!saved) {
      this.payload.update((p) => ({ ...p, status: before }));
      // Somebody may have switched it on elsewhere, and this page must not then say that it is off.
      const id = this.workflowId();
      if (id) void this.showStoredStatus(id);
    }
    return saved;
  }

  /** Shows the status the server holds when somebody changed it on another page since this one read it. */
  private async showStoredStatus(id: string): Promise<void> {
    const shown = this.payload().status;
    let stored: 'active' | 'draft' | 'paused' | undefined;
    try {
      stored = (await this.workflowsSvc.getById(id))?.status;
    } catch {
      // The save itself worked, and the status is read again when the page is opened next.
      return;
    }
    // Leave a choice made on this page in the meantime alone.
    if (!stored || stored === shown || this.destroyed || this.payload().status !== shown) return;
    this.payload.update((p) => ({ ...p, status: stored }));
    this.savedOutline.update((saved) => ({ ...saved, status: stored }));
    this.alertSvc.showInfo(
      stored === 'active'
        ? 'This automation is on. It was switched on elsewhere while this page was open.'
        : 'This automation is paused. It was paused elsewhere while this page was open.',
    );
  }

  /**
   * A multi-step editor with no guard: a stray click discarded the whole automation. The steps,
   * trigger and conditions are not form fields, so `changedParts` reports them to the prompt.
   */
  public async canDeactivate(): Promise<boolean> {
    if (this.emailEditor()?.imageUploading() && !(await confirmLeaveDuringUpload(this.dialogs))) return false;
    return this.unsavedChanges.confirmDiscardIfDirty(this.payload().name || 'this automation', () =>
      // Pass a no-op `done` so the guard-time save reports back instead of navigating.
      this.save(() => undefined),
    );
  }

  protected async deleteWorkflow(): Promise<void> {
    const id = this.workflowId();
    if (!id) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Delete automation',
      message: 'Delete this automation? Contacts already mid-sequence stop receiving its steps. This cannot be undone.',
      variant: 'danger',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      await this.workflowsSvc.delete(id);
      // Nothing is left to save, so leaving must not ask.
      this.savedOutline.set({});
      this.form().reset();
      this.workflowsSvc.triggerRefresh();
      this.alertSvc.showSuccess('Automation deleted');
      if (!this.destroyed) await this.router.navigate(['/automations']);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t delete the automation. Try again.'));
    }
  }

  // ── Enrolled tab ───────────────────────────────────────────────────────────
  protected selectTab(tab: string): void {
    this.tabInAddress.open(tab);
    if (tab === 'enrolled') void this.loadEnrollments();
  }

  protected async cancelEnrollment(enrollmentId: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: 'Stop this automation for this person?',
      message: 'They get no further steps of this automation. It goes on for everybody else.',
      variant: 'danger',
      confirmText: 'Stop for this person',
      cancelText: 'Keep it running',
    });
    if (!confirmed) return;
    using _ = this._loading.begin();
    try {
      await this.workflowsSvc.cancelEnrollment(enrollmentId);
      this.alertSvc.showSuccess('Stopped for this person');
      void this.loadEnrollments();
    } catch {
      this.alertSvc.showError('We couldn’t stop the automation for this person.');
    }
  }

  protected contactName(row: { person_first_name: string | null; person_last_name: string | null }): string {
    return `${row.person_first_name || ''} ${row.person_last_name || ''}`.trim() || 'Unknown contact';
  }

  protected stepPositionLabel(row: EnrollmentRow): string {
    if (row.status === 'completed') return 'Finished';
    if (row.status !== 'active') return `Stopped at step ${row.current_step_number}`;
    const total = this.steps().length;
    return total > 0 ? `Step ${row.current_step_number} of ${total}` : `Step ${row.current_step_number}`;
  }

  /** What a run did: "Step 2, Send email". A run that ended the sequence early belongs to no step. */
  protected runStepLabel(run: RunRow): string | null {
    const meta = STEP_KINDS.find((kind) => kind.kind === run.step_kind);
    if (!meta) return null;
    return run.step_number === null ? meta.label : `Step ${run.step_number}, ${meta.label}`;
  }

  protected runContact(run: RunRow): string {
    return `${run.person_first_name || ''} ${run.person_last_name || ''}`.trim() || 'A contact';
  }

  // ── loaders ────────────────────────────────────────────────────────────────
  private async loadCustomFields(): Promise<void> {
    try {
      await this.customFields.load();
    } catch (err) {
      this.alertSvc.showError(
        getUserErrorMessage(err, 'We couldn’t load your custom fields. Refresh the page to try again.'),
      );
    }
  }

  private async loadPickers(): Promise<void> {
    const page = { limit: 1000 };
    // The server answers someone limited to one campaign with that campaign's records only.
    const everywhere = { allCampaigns: true };
    const [tags, forms, lists, shifts, users, events, endedEvents] = await Promise.all([
      this.rowsOf('tags', () => this.tagsSvc.getAll(page)),
      this.rowsOf('forms', () => this.formsSvc.getAll(page, everywhere)),
      this.rowsOf('lists', () => this.listsSvc.getAll(page, everywhere)),
      this.rowsOf('shift statuses', () => this.volunteerEventsSvc.getAll(page)),
      this.loadUsers(),
      this.rowsOf('events', () => this.eventsSvc.getAll(page, everywhere)),
      this.rowsOf('events', () => this.eventsSvc.getAllArchived(page, everywhere)),
      this.campaignContext.ensureLoaded().catch(() => this.markFailed('campaigns')),
    ]);
    this.tags.set(tags.map(toOption));
    this.webFormRows.set(forms.map(toCampaignOption));
    this.listRows.set(
      lists.map((r) => ({
        ...toCampaignOption(r),
        is_dynamic: r['is_dynamic'] === true,
        object: r['object'] === 'households' ? 'households' : 'people',
      })),
    );
    this.volunteerEvents.set(shifts.map(toOption));
    this.teamMembers.set(users);
    this.eventRows.set(events.map(toCampaignOption));
    this.endedEventRows.set(endedEvents.map(toCampaignOption));
    this.pickersLoaded.set(true);
  }

  private async loadUsers(): Promise<OptionRow[]> {
    try {
      const users = await this.usersSvc.getUsers();
      // A deactivated user cannot sign in to read the notification, and the worker refuses one.
      return users
        .filter((u) => !u.deactivated_at)
        .map((u) => ({
          id: String(u.id),
          name: `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email,
        }));
    } catch {
      this.markFailed('team members');
      return [];
    }
  }

  /** The records behind one picker; none when the request failed, and the picker then says so. */
  private async rowsOf(
    source: ChoiceSource,
    read: () => Promise<{ rows?: unknown[] } | undefined>,
  ): Promise<Record<string, unknown>[]> {
    try {
      const res = await read();
      return (res?.rows ?? []).map((r) => r as Record<string, unknown>);
    } catch {
      this.markFailed(source);
      return [];
    }
  }

  private markFailed(source: ChoiceSource): void {
    this.failedChoices.update((failed) => [...failed, source]);
  }

  private async loadWorkflow(): Promise<void> {
    const id = this.workflowId();
    if (!id) return;
    this.workflowState.set('loading');
    using _ = this._loading.begin();
    try {
      const record = await this.workflowsSvc.getById(id, QUIET);
      if (!record) {
        this.workflowState.set('missing');
        return;
      }
      const storedClass = (record as Record<string, unknown>)['message_class'];
      const trigger = record.trigger_type || 'manual';
      this.payload.set({
        name: record.name || '',
        description: record.description || '',
        trigger_type: trigger,
        trigger_event_id:
          trigger === 'supporter_lapsed'
            ? String(lapsedSupporterDays(record.trigger_event_id))
            : record.trigger_event_id || '',
        message_class:
          storedClass === 'relationship' || storedClass === 'marketing'
            ? storedClass
            : defaultMessageClassForTrigger(trigger),
        status: record.status || 'draft',
      });
      const cond = record.conditions;
      if (cond != null && typeof cond === 'object' && (cond as { kind?: unknown }).kind === 'group') {
        this.conditions.set(cond as unknown as QueryBuilderGroupNode);
      }
      const conditionsCampaign = record.conditions_campaign_id;
      this.storedConditionsCampaignId.set(conditionsCampaign == null ? null : String(conditionsCampaign));
      const exits = (record as Record<string, unknown>)['exit_conditions'];
      if (Array.isArray(exits)) {
        const known = EXIT_CONDITION_OPTIONS.map((o) => o.value as string);
        this.exitConditions.set(exits.filter((e): e is WorkflowExitCondition => known.includes(String(e))));
      }
      if (trigger === 'date_arrives') {
        const config = parseDateArrivesConfig(record.trigger_event_id);
        if (config) {
          this.dateArrivesDaysBefore.set(config.days_before);
          this.dateArrivesCampaignId.set(config.campaign_id);
          this.dateArrivesListId.set(config.list_id);
        }
      }
      const loaded = this.outline();
      this.savedOutline.update((saved) => ({ ...loaded, steps: saved.steps }));
      this.workflowState.set('loaded');
    } catch (err) {
      this.workflowState.set(getServerErrorCode(err) === 'NOT_FOUND' ? 'missing' : 'error');
    }
  }

  /** Try the settings read again, for the "Try again" button the failure message offers. */
  protected retryLoadWorkflow(): void {
    void this.loadWorkflow();
  }

  /** Try the step read again, for the "Try again" button the failure message offers. */
  protected retryLoadSteps(): void {
    void this.loadSteps();
  }

  private async loadSteps(): Promise<void> {
    const id = this.workflowId();
    if (!id) return;
    this.stepsState.set({ status: 'loading' });
    try {
      const records: unknown = await this.workflowsSvc.getSteps(id, QUIET);
      // Anything other than a list is a failed read, not an automation with no steps.
      if (!Array.isArray(records)) throw new Error('The step list did not arrive.');
      const rows: unknown[] = records;
      const steps = rows.map((r) => this.fromDbStep(r as Record<string, unknown>));
      this.steps.set(steps);
      this.stepsState.set({ status: 'loaded', storedStepCount: steps.length });
      this.savedOutline.update((saved) => ({ ...saved, steps: this.outline().steps }));
    } catch {
      this.steps.set([]);
      this.stepsState.set({ status: 'error' });
    }
  }

  protected async loadEnrollments(): Promise<void> {
    await this.showEnrollmentPage(this.enrollmentPage());
  }

  /** Reads one page of the enrolled contacts and the totals. The newest call decides what is shown. */
  protected async showEnrollmentPage(page: number): Promise<void> {
    const id = this.workflowId();
    if (!id) return;
    const isCurrent = this.enrollmentsGuard.begin();
    const startRow = page * ENROLLMENTS_PER_PAGE;
    using _ = this.enrollmentsGate.begin();
    try {
      const [records, counts] = await Promise.all([
        this.workflowsSvc.getEnrollments(id, { startRow, endRow: startRow + ENROLLMENTS_PER_PAGE }, QUIET),
        this.workflowsSvc.getEnrollmentCounts(id, QUIET),
      ]);
      if (!isCurrent()) return;
      const lastPage = Math.max(0, Math.ceil(counts.total / ENROLLMENTS_PER_PAGE) - 1);
      // Contacts were removed since, and this page no longer exists.
      if (page > lastPage) return await this.showEnrollmentPage(lastPage);
      this.enrollments.set((records ?? []) as unknown as EnrollmentRow[]);
      this.enrollmentCounts.set(counts);
      this.enrollmentPage.set(page);
    } catch (err) {
      if (!isCurrent()) return;
      this.enrollmentsGate.fail(loadFailureReason(err));
      // Before the first read the tab itself says it. Later, what was read stays on screen.
      if (this.enrollmentCounts() !== null) this.alertSvc.showError('We couldn’t load the enrolled contacts.');
    }
  }

  protected async loadRuns(): Promise<void> {
    const id = this.workflowId();
    if (!id) return;
    using _ = this.runsGate.begin();
    try {
      const records = await this.workflowsSvc.getRuns(id, 20, QUIET);
      this.runs.set((records ?? []) as unknown as RunRow[]);
    } catch (err) {
      this.runsGate.fail(loadFailureReason(err));
      if (this.runsGate.loaded()) this.alertSvc.showError('We couldn’t refresh the recent runs.');
    }
  }

  // ── helpers ────────────────────────────────────────────────────────────────
  private makeStep(kind: WorkflowStepKind): SequenceStep {
    return {
      uid: newUid(),
      kind,
      config: {},
      delay_days: kind === 'wait' ? 1 : 0,
      delay_unit: 'days',
      subject: null,
      preview_text: null,
      html_content: kind === 'send_email' ? WORKFLOW_EMAIL_PLACEHOLDER.html : null,
      plain_text_content: kind === 'send_email' ? WORKFLOW_EMAIL_PLACEHOLDER.text : null,
    };
  }

  private updateStep(index: number, patch: Partial<SequenceStep>): void {
    this.steps.update((steps) => steps.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  /**
   * An email with no email before it is saved without its condition: the page does not show one there,
   * and "only if they opened the previous email" would skip everyone.
   */
  private toStepPayload(): SequenceStepPayload[] {
    return this.steps().map((s, index) => ({
      kind: s.kind,
      // wait carries no config; send_email keeps only its engagement condition.
      config:
        s.kind === 'wait'
          ? null
          : s.kind === 'send_email'
            ? s.config.send_condition && this.hasEarlierEmailStep(index)
              ? { send_condition: s.config.send_condition }
              : null
            : s.config,
      delay_days: s.delay_days,
      delay_unit: s.delay_unit,
      subject: s.subject,
      preview_text: s.preview_text,
      html_content: s.html_content,
      plain_text_content: s.plain_text_content,
    }));
  }

  private fromDbStep(r: Record<string, unknown>): SequenceStep {
    const kind = (r['kind'] as WorkflowStepKind) || 'send_email';
    const rawConfig = r['config'];
    const config = rawConfig != null && typeof rawConfig === 'object' ? (rawConfig as SequenceStep['config']) : {};
    return {
      uid: newUid(),
      kind,
      config,
      delay_days: Number(r['delay_days'] ?? 0),
      delay_unit: (r['delay_unit'] as 'days' | 'hours') || 'days',
      subject: (r['subject'] as string) ?? null,
      preview_text: (r['preview_text'] as string) ?? null,
      html_content: (r['html_content'] as string) ?? null,
      plain_text_content: (r['plain_text_content'] as string) ?? null,
    };
  }
}

/** The typed text as a whole number within the range, or null when it holds no number. */
function wholeNumberIn(typed: string, min: number, max: number): number | null {
  const parsed = Math.floor(Number(typed));
  if (typed.trim() === '' || !Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, parsed));
}

/**
 * The first editor asked about a name or an email only, with comparisons of its own. A stored condition
 * that uses one still opens with it and works as before. "Is at least" compares numbers, and a name is
 * none, so that one is met by nobody.
 */
const FIRST_EDITOR_FIELDS: readonly string[] = ['first_name', 'last_name', 'email'];
const FIRST_EDITOR_OPS = [
  { value: 'is', label: 'is' },
  { value: 'is_not', label: 'is not' },
  { value: 'at_least', label: 'is at least' },
  { value: 'gte', label: 'is at least' },
];

const ATTENDANCE_OPTIONS: OptionRow[] = [
  { id: 'attended', name: 'Attended' },
  { id: 'no_show', name: 'No-show' },
];

const DOOR_RESULT_OPTIONS: OptionRow[] = DOOR_RESULT_TRIGGERS.map((id) => ({ id, name: DOOR_RESULT_LABELS[id] }));

/** Rules that ask whether there is a value, and so have none of their own. */
const VALUELESS_OPS: readonly string[] = ['isEmpty', 'isNotEmpty'];

const SHIFT_STATUS_OPTIONS: OptionRow[] = [
  { id: 'attended', name: 'Attended' },
  { id: 'no_show', name: 'No-show' },
  { id: 'cancelled', name: 'Cancelled' },
];

interface ListOptionRow extends CampaignOptionRow {
  is_dynamic: boolean;
  object: 'people' | 'households';
}

function toOption(record: Record<string, unknown>): OptionRow {
  const id = String(record['id']);
  return { id, name: String(record['name'] || id) };
}

function toCampaignOption(record: Record<string, unknown>): CampaignOptionRow {
  const campaignId = record['campaign_id'];
  return { ...toOption(record), campaign_id: campaignId == null ? null : String(campaignId) };
}

function savedMessage(status: 'active' | 'draft' | 'paused', statusChanged: boolean): string {
  if (status === 'active') return statusChanged ? 'Automation saved. It is running now.' : 'Automation saved';
  if (status === 'draft') return 'Draft saved. It is not running yet.';
  return statusChanged ? 'Automation saved and paused' : 'Automation saved. It is still paused.';
}

function formatCount(count: number | undefined): string | undefined {
  return count === undefined ? undefined : formatNumber(count);
}

function emptyConditions(): QueryBuilderGroupNode {
  return { kind: 'group', id: newUid(), conjunction: 'AND', rules: [] };
}

/** Recursively removes rules whose value is empty or whitespace, plus groups left with no rules. */
function pruneBlankRules(group: QueryBuilderGroupNode): QueryBuilderGroupNode {
  const rules = group.rules
    .map((node) => (node.kind === 'group' ? pruneBlankRules(node) : node))
    .filter((node) =>
      node.kind === 'group'
        ? node.rules.length > 0
        : VALUELESS_OPS.includes(node.op) || String(node.value ?? '').trim() !== '',
    );
  return { ...group, rules };
}
