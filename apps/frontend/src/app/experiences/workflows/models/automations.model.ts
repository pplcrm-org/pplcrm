import type { PcIconNameType } from '@icons/icons.index';
import type { WorkflowExitCondition, WorkflowSendCondition, WorkflowStepKind, WorkflowTriggerType } from '@common';
import type { CustomField, DoorResultTrigger, QueryBuilderGroupNode } from '@common';
import { describeListDefinition } from '../../lists/services/list-definition';

/** What a canvasser recorded, in the words of the volunteer app. */
export const DOOR_RESULT_LABELS: Record<DoorResultTrigger, string> = {
  supporter: 'Supporter',
  undecided: 'Undecided',
  non_supporter: 'Not a supporter',
  wants_volunteer: 'Wants to volunteer',
  not_home: 'Not home',
  moved: 'Moved',
};

/** The headings the picker lists the triggers under. */
export const TRIGGER_GROUPS = [
  { id: 'contacts', title: 'Contacts and subscribers' },
  { id: 'activity', title: 'Forms, events and giving' },
  { id: 'internal', title: 'Dates, tasks and billing' },
] as const;
export type TriggerGroupId = (typeof TRIGGER_GROUPS)[number]['id'];

export interface TriggerCardMeta {
  type: WorkflowTriggerType;
  /** The part of the picker the trigger is in; null for one that is not offered there. */
  group: TriggerGroupId | null;
  icon: PcIconNameType;
  title: string;
  /** One short sentence: the picker shows every trigger at once. What needs more words goes in `note`. */
  description: string;
  /** What the author must know once the trigger is chosen. Shown on the trigger card of the sequence. */
  note?: string;
}

export const TRIGGER_CARDS: readonly TriggerCardMeta[] = [
  {
    type: 'manual',
    group: null,
    icon: 'user-plus',
    title: 'Manual enrollment',
    // Enrollment for this trigger is API-only today.
    description: 'Runs only for contacts you enroll yourself.',
    note: 'There is no button for this yet, so an automation with this trigger does not run for anyone.',
  },
  {
    type: 'web_form_submitted',
    group: 'activity',
    icon: 'add-form',
    title: 'Form submitted',
    description: 'Someone sends in one of your forms.',
  },
  {
    type: 'contact_created',
    group: 'contacts',
    icon: 'add-users',
    title: 'Person created',
    description: 'A new contact is added in any way.',
    note: 'Runs for every new contact: from a form, an event or volunteer sign-up, an import, a manual add, a volunteer at the door or a volunteer link.',
  },
  {
    type: 'tag_added',
    group: 'contacts',
    icon: 'add-label',
    title: 'Tag added',
    description: 'A contact gets a tag they did not have.',
    note: 'Also runs when another automation adds the tag.',
  },
  {
    type: 'list_joined',
    group: 'contacts',
    icon: 'add-list',
    title: 'List joined',
    description: 'A contact is added to a static list.',
  },
  {
    type: 'donation_recorded',
    group: 'activity',
    icon: 'add-fundraising',
    title: 'Donation recorded',
    description: 'A one-time gift, or the first of a monthly one.',
  },
  {
    type: 'payment_event',
    group: 'internal',
    icon: 'credit-card',
    title: 'Invoice for your plan',
    description: 'Your own pplCRM invoice is paid, or its payment fails.',
    note: 'It enrolls the contact who has the same email address as your workspace owner.',
  },
  {
    type: 'volunteer_shift_status',
    group: 'activity',
    icon: 'add-volunteer',
    title: 'Volunteer shift status',
    description: 'A shift is marked attended, no-show or cancelled.',
  },
  {
    type: 'task_sla_breach',
    group: 'internal',
    icon: 'exclamation-triangle',
    title: 'Task passes its resolution target',
    description: 'A task is open longer than your service level allows.',
    note: 'You set the number of working hours under Service levels.',
  },
  {
    type: 'new_subscriber',
    group: 'contacts',
    icon: 'add-newsletter',
    title: 'New subscriber',
    description: 'Someone subscribes to your newsletter.',
  },
  {
    type: 'new_unsubscriber',
    group: 'contacts',
    icon: 'x-circle',
    title: 'New unsubscriber',
    description: 'Someone unsubscribes. You may send them one last email.',
    note: 'Only this automation may email a person who has just unsubscribed, and only once. People whose address bounced, who reported spam or who are marked do-not-contact are never emailed.',
  },
  {
    type: 'supporter_lapsed',
    group: 'contacts',
    icon: 'calendar',
    title: 'Supporter goes quiet',
    description: 'A subscriber has not read, given, come, volunteered or answered for a while.',
  },
  {
    type: 'event_registered',
    group: 'activity',
    icon: 'add-ticket',
    title: 'Event registration',
    description: 'Someone registers for an event.',
  },
  {
    type: 'event_attendance',
    group: 'activity',
    icon: 'add-ticket',
    title: 'Event attendance',
    description: 'A guest is marked attended or no-show, at the door or by staff.',
  },
  {
    type: 'door_result',
    group: 'activity',
    icon: 'map-pin',
    title: 'Door result',
    description: 'A canvasser records what a resident said, or that they were not home.',
    note: 'An answer that was given before and is only saved again does not count.',
  },
  {
    type: 'monthly_gift_failed',
    group: 'activity',
    icon: 'exclamation-triangle',
    title: 'Monthly gift fails',
    description: 'A donor’s monthly payment could not be collected.',
    note: 'Write {GivingPageUrl} in an email to give each donor the link where they can update their card.',
  },
  {
    type: 'sign_delivered',
    group: 'activity',
    icon: 'map-pin',
    title: 'Yard sign delivered',
    description: 'A requested yard sign reaches the house.',
  },
  {
    type: 'date_arrives',
    group: 'internal',
    icon: 'add-schedule',
    title: 'Campaign date arrives',
    description: 'A set number of days before a campaign ends, for a list.',
  },
] as const;

// Spec §16 sequence editor — the five options of the ADD A STEP menu, each with a hint line.
export interface StepKindMeta {
  kind: WorkflowStepKind;
  icon: PcIconNameType;
  label: string;
  hint: string;
}

export const STEP_KINDS: readonly StepKindMeta[] = [
  { kind: 'wait', icon: 'arrow-path', label: 'Wait', hint: 'Pause the sequence for a set time.' },
  { kind: 'send_email', icon: 'paper-airplane', label: 'Send email', hint: 'Send a one-off email to the contact.' },
  { kind: 'add_tag', icon: 'add-label', label: 'Add tag', hint: 'Label the contact for segmenting.' },
  { kind: 'add_to_list', icon: 'add-list', label: 'Add to list', hint: 'Put the contact on a static list.' },
  { kind: 'create_task', icon: 'add-task', label: 'Create task', hint: 'Give a teammate something to do.' },
  { kind: 'notify_team', icon: 'user-group', label: 'Notify team', hint: 'Alert a teammate in-app.' },
] as const;

const FALLBACK_STEP_KIND: StepKindMeta = {
  kind: 'wait',
  icon: 'arrow-path',
  label: 'Wait',
  hint: 'Pause the sequence for a set time.',
};

export function stepKindMeta(kind: WorkflowStepKind): StepKindMeta {
  return STEP_KINDS.find((s) => s.kind === kind) ?? FALLBACK_STEP_KIND;
}

export function triggerCardMeta(type: WorkflowTriggerType | string): TriggerCardMeta | undefined {
  return TRIGGER_CARDS.find((t) => t.type === type);
}

// Per-kind value payload, mirroring the backend WorkflowStepConfigObj.
export interface StepConfig {
  tag_id?: string | null;
  tag_name?: string | null;
  /** add_to_list — the target STATIC list; list_name is denormalized for the step card. */
  list_id?: string | null;
  list_name?: string | null;
  task_title?: string | null;
  task_assignee_id?: string | null;
  task_assignee_name?: string | null;
  /** Days from the moment the step runs until the task is due; null for no due date. */
  task_due_days?: number | null;
  notify_user_id?: string | null;
  notify_user_name?: string | null;
  notify_message?: string | null;
  /** send_email only: gate the send on engagement with the previous email in the sequence. */
  send_condition?: WorkflowSendCondition | null;
}

/** The send-condition select on email steps. Clicks are called out as the reliable signal:
 * Apple Mail privacy features auto-open emails, so opens over-count. */
export const SEND_CONDITION_OPTIONS: readonly { value: WorkflowSendCondition | ''; label: string }[] = [
  { value: '', label: 'Always send' },
  { value: 'previous_not_opened', label: "Only if they didn't open the previous email" },
  { value: 'previous_not_clicked', label: "Only if they didn't click the previous email" },
  { value: 'previous_opened', label: 'Only if they opened the previous email' },
  { value: 'previous_clicked', label: 'Only if they clicked the previous email' },
] as const;

export function sendConditionLabel(condition: WorkflowSendCondition | null | undefined): string | null {
  if (!condition) return null;
  const option = SEND_CONDITION_OPTIONS.find((o) => o.value === condition);
  return option ? option.label : null;
}

/** The "End the sequence early when..." checkboxes in workflow settings. */
export const EXIT_CONDITION_OPTIONS: readonly { value: WorkflowExitCondition; label: string; hint: string }[] = [
  { value: 'donated', label: 'They donate', hint: 'A gift recorded after they entered the sequence ends it.' },
  {
    value: 'opened_any_email',
    label: 'They open any email in it',
    hint: 'Counts too many opens, because Apple Mail opens emails by itself.',
  },
  { value: 'clicked_any_email', label: 'They click any email in it', hint: 'The most reliable engagement signal.' },
] as const;

// A step in the editor. `uid` is a client-only stable key for @for tracking (not persisted).
export interface SequenceStep {
  uid: string;
  kind: WorkflowStepKind;
  config: StepConfig;
  delay_days: number;
  delay_unit: 'days' | 'hours';
  subject: string | null;
  preview_text: string | null;
  html_content: string | null;
  plain_text_content: string | null;
}

// Wire shape sent to saveSteps (drops the client-only uid).
export interface SequenceStepPayload {
  kind: WorkflowStepKind;
  config: StepConfig | null;
  delay_days: number;
  delay_unit: 'days' | 'hours';
  subject: string | null;
  preview_text: string | null;
  html_content: string | null;
  plain_text_content: string | null;
}

let uidCounter = 0;
export function newUid(): string {
  uidCounter += 1;
  return `step-${uidCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

// A step as seen by the recipe builder — config arrives untyped (jsonb) from the list endpoint.
export interface RecipeStep {
  kind: WorkflowStepKind;
  config?: unknown;
  delay_days?: number;
  delay_unit?: string;
  subject?: string | null;
}

function readConfig(config: unknown): StepConfig {
  return config != null && typeof config === 'object' ? (config as StepConfig) : {};
}

// One-line human summary of a single step, used on step cards and in the recipe sentence.
export function stepSummary(step: RecipeStep): string {
  const config = readConfig(step.config);
  switch (step.kind) {
    case 'wait': {
      const n = step.delay_days ?? 0;
      const unit = step.delay_unit === 'hours' ? 'hour' : 'day';
      return `wait ${n} ${unit}${n === 1 ? '' : 's'}`;
    }
    case 'send_email': {
      const base = step.subject ? `send email ${step.subject}` : 'send email';
      const condition = config.send_condition;
      if (condition === 'previous_not_opened') return `${base} (if previous unopened)`;
      if (condition === 'previous_not_clicked') return `${base} (if previous unclicked)`;
      if (condition === 'previous_opened') return `${base} (if previous opened)`;
      if (condition === 'previous_clicked') return `${base} (if previous clicked)`;
      return base;
    }
    case 'add_tag':
      return config.tag_name ? `add tag ${config.tag_name}` : 'add tag';
    case 'add_to_list':
      return config.list_name ? `add to list ${config.list_name}` : 'add to list';
    case 'create_task':
      return [
        config.task_title ? `create task ${config.task_title}` : 'create task',
        config.task_assignee_name ? `for ${config.task_assignee_name}` : '',
      ]
        .filter(Boolean)
        .join(' ');
    case 'notify_team':
      return config.notify_user_name ? `notify ${config.notify_user_name}` : 'notify team';
    default: {
      const _exhaustive: never = step.kind;
      return String(_exhaustive);
    }
  }
}

// Spec §16 list — the one-line recipe sentence, e.g.
// "When form submitted · If form is volunteer signup → add tag volunteer · add to list Volunteers".
export function buildRecipeSentence(
  triggerType: WorkflowTriggerType | string,
  steps: readonly RecipeStep[],
  conditions?: QueryBuilderGroupNode | null,
  customFields: readonly CustomField[] = [],
): string {
  const trigger = triggerCardMeta(triggerType);
  const triggerLabel = trigger ? trigger.title.toLowerCase() : String(triggerType).replace(/_/g, ' ');
  const parts: string[] = [`When ${triggerLabel}`];

  const condText = summarizeConditions(conditions, customFields);
  if (condText) parts.push(condText);

  if (steps.length === 0) {
    return `${parts.join(' · ')} → no steps yet`;
  }
  const stepText = steps.map((s) => stepSummary(s)).join(' · ');
  return `${parts.join(' · ')} → ${stepText}`;
}

function summarizeConditions(
  conditions: QueryBuilderGroupNode | null | undefined,
  customFields: readonly CustomField[],
): string | null {
  if (!conditions || !Array.isArray(conditions.rules) || conditions.rules.length === 0) return null;
  return `If ${describeListDefinition({ advancedFilterModel: conditions }, null, customFields)}`;
}

/** Whether an automation runs, in words. `draft` is one that was never switched on; `paused` was switched off. */
export function runStateLabel(status: string): string {
  if (status === 'active') return 'Running';
  return status === 'draft' ? 'Draft, not running yet' : 'Paused';
}
