import { z } from 'zod';
import { idSchema, queryBuilderNodeSchema } from './core.schema';

// Spec §16 Automations — the trigger picker's cards. `volunteer_signup` is kept for
// backward compatibility with the pre-rebuild volunteer onboarding trigger (fired from the
// volunteer-events controller) but is not offered as a card. `task_sla_breach` is fired by
// the hourly detect_task_sla_breaches cron (spec §4 → §16), which enrolls the breached
// task's linked person. `supporter_lapsed` is fired by the daily detect_lapsed_supporters
// cron; its trigger_event_id holds the inactivity threshold in days (default 90).
// `date_arrives` is fired by the hourly detect_date_arrivals cron; its trigger_event_id
// holds a DateArrivesConfigObj JSON blob (days before a campaign's end date + the list
// whose members enroll). `sign_delivered` fires when a household's yard-sign request
// reaches 'delivered', enrolling the requester; its trigger_event_id is always null.
// `event_registered` fires when a person registers for an event (new or existing person);
// its trigger_event_id holds the event id, null meaning "any event". `event_attendance` fires when
// a registration becomes attended or no-show, `door_result` when a canvasser records something
// about a resident, and `monthly_gift_failed` once when a donor's monthly gift falls behind.
export const WORKFLOW_TRIGGER_TYPES = [
  'manual',
  'web_form_submitted',
  'contact_created',
  'tag_added',
  'list_joined',
  'donation_recorded',
  'payment_event',
  'volunteer_shift_status',
  'task_sla_breach',
  'new_subscriber',
  'new_unsubscriber',
  'supporter_lapsed',
  'date_arrives',
  'volunteer_signup',
  'sign_delivered',
  'event_registered',
  'event_attendance',
  'door_result',
  'monthly_gift_failed',
] as const;

/**
 * What the `event_attendance` trigger can wait for, stored in its trigger_event_id. null means any.
 * Marked at the door or by staff on the event page.
 */
export const EVENT_ATTENDANCE_TRIGGER_STATUSES = ['attended', 'no_show'] as const;
export type EventAttendanceTriggerStatus = (typeof EVENT_ATTENDANCE_TRIGGER_STATUSES)[number];

/** What a canvasser can record about a person that starts the `door_result` trigger. null means any. */
export const DOOR_RESULT_TRIGGERS = [
  'supporter',
  'undecided',
  'non_supporter',
  'wants_volunteer',
  'not_home',
  'moved',
] as const;
export type DoorResultTrigger = (typeof DOOR_RESULT_TRIGGERS)[number];

export type WorkflowTriggerType = (typeof WORKFLOW_TRIGGER_TYPES)[number];

const triggerTypeSchema = z.enum(WORKFLOW_TRIGGER_TYPES);

// Every automation carries a message class that decides which consent rules its send_email
// steps obey (spec: REVIEW3 "two classes of automation email"):
//  - 'relationship': operational mail responding to the recipient's own action (a shift signup,
//    a form submission, a donation). Allowed to reach people with zero newsletter-subscription
//    rows; suppression and do-not-contact still apply.
//  - 'marketing': commercial mail. Requires at least one positively subscribed newsletter row
//    AND the organization's postal address before it can send.
export const WORKFLOW_MESSAGE_CLASSES = ['relationship', 'marketing'] as const;

export type WorkflowMessageClass = (typeof WORKFLOW_MESSAGE_CLASSES)[number];

const messageClassSchema = z.enum(WORKFLOW_MESSAGE_CLASSES);

// Triggers that fire off the recipient's OWN action — operational (relationship) mail, and the
// editor locks the class. `new_unsubscriber` is here because it fires on the person's own
// unsubscribe: classing it as marketing would make the trigger unusable (the recipient just
// revoked the subscription marketing requires). `sign_delivered` and `event_registered` are
// here because both respond to something the recipient themselves asked for (a yard sign,
// an event spot), as do `event_attendance` and `monthly_gift_failed`. `door_result` is not here: the
// campaign knocked on their door, they did not write to it.
const RELATIONSHIP_LOCKED_TRIGGERS: ReadonlySet<WorkflowTriggerType> = new Set([
  'web_form_submitted',
  'donation_recorded',
  'payment_event',
  'volunteer_shift_status',
  'task_sla_breach',
  'volunteer_signup',
  'new_unsubscriber',
  'sign_delivered',
  'event_registered',
  'event_attendance',
  'monthly_gift_failed',
]);

// Triggers that are re-solicitation by definition — always marketing, not switchable.
// `supporter_lapsed` (the win-back trigger) emails someone precisely because they have NOT
// acted recently, which is the opposite of relationship mail.
const MARKETING_LOCKED_TRIGGERS: ReadonlySet<WorkflowTriggerType> = new Set(['supporter_lapsed']);

/**
 * The class a trigger forces, or null when the author may choose (ambiguous triggers:
 * manual, contact_created, tag_added, list_joined, new_subscriber, date_arrives, door_result).
 * Accepts any string so backend rows with unexpected trigger values degrade to "ambiguous".
 */
export function lockedMessageClassForTrigger(trigger: string): WorkflowMessageClass | null {
  if (RELATIONSHIP_LOCKED_TRIGGERS.has(trigger as WorkflowTriggerType)) return 'relationship';
  if (MARKETING_LOCKED_TRIGGERS.has(trigger as WorkflowTriggerType)) return 'marketing';
  return null;
}

/** Default class for a trigger: its locked class, else 'marketing' (the safe side). */
export function defaultMessageClassForTrigger(trigger: string): WorkflowMessageClass {
  return lockedMessageClassForTrigger(trigger) ?? 'marketing';
}

/**
 * Server-side normalization used on every workflow create/save: a locked trigger always wins
 * over whatever the client sent (the win-back trigger cannot be talked into 'relationship'
 * via the API), an ambiguous trigger keeps the requested class, and no class at all falls
 * back to the trigger's default.
 */
export function resolveWorkflowMessageClass(
  trigger: string,
  requested: WorkflowMessageClass | null | undefined,
): WorkflowMessageClass {
  return lockedMessageClassForTrigger(trigger) ?? requested ?? 'marketing';
}

// Spec §16 sequence editor — the step kinds offered by the ADD A STEP menu. `add_to_list`
// puts the enrolled person on a STATIC list (smart lists compute their own members, so the
// editor only offers static ones); the executor is a no-op when the person is already on it.
export const WORKFLOW_STEP_KINDS = [
  'wait',
  'send_email',
  'add_tag',
  'create_task',
  'notify_team',
  'add_to_list',
] as const;

export type WorkflowStepKind = (typeof WORKFLOW_STEP_KINDS)[number];

const stepKindSchema = z.enum(WORKFLOW_STEP_KINDS);

// Engagement condition on a send_email step: gate the send on what the recipient did with the
// PREVIOUS email in this sequence (the industry-standard delay-then-check drip shape — pair it
// with a wait step so people have time to engage). Absent/null = always send. A click also
// stamps an open, so "not opened" implies "not clicked" was true as well.
export const WORKFLOW_SEND_CONDITIONS = [
  'previous_not_opened',
  'previous_not_clicked',
  'previous_opened',
  'previous_clicked',
] as const;

export type WorkflowSendCondition = (typeof WORKFLOW_SEND_CONDITIONS)[number];

// Sequence-level goals: an enrollment ends early ('exited') the moment one is met. Evaluated
// each time the enrollment comes due, before any step runs.
export const WORKFLOW_EXIT_CONDITIONS = ['donated', 'opened_any_email', 'clicked_any_email'] as const;

export type WorkflowExitCondition = (typeof WORKFLOW_EXIT_CONDITIONS)[number];

/** The longest a "Wait" step can be, for each unit: one year. */
export const WORKFLOW_MAX_WAIT = { days: 365, hours: 365 * 24 } as const;
/** The furthest ahead a "Create task" step can put the due date. */
export const WORKFLOW_MAX_TASK_DUE_DAYS = 365;

// Per-kind config payload (persisted to workflow_steps.config as jsonb). Every field is optional
// at the schema boundary; the controller maps each kind's meaningful fields when executing.
export const WorkflowStepConfigObj = z
  .object({
    // add_tag
    tag_id: z.string().nullable().optional(),
    tag_name: z.string().nullable().optional(),
    // create_task — who it is assigned to and in how many days it is due; both may be left out.
    task_title: z.string().nullable().optional(),
    task_assignee_id: z.string().nullable().optional(),
    task_assignee_name: z.string().nullable().optional(),
    task_due_days: z.number().int().min(0).max(WORKFLOW_MAX_TASK_DUE_DAYS).nullable().optional(),
    // add_to_list — the target STATIC list. list_name is denormalized for the step card's
    // summary line, same as tag_name on add_tag.
    list_id: z.string().nullable().optional(),
    list_name: z.string().nullable().optional(),
    // notify_team
    notify_user_id: z.string().nullable().optional(),
    notify_user_name: z.string().nullable().optional(),
    notify_message: z.string().nullable().optional(),
    // send_email
    send_condition: z.enum(WORKFLOW_SEND_CONDITIONS).nullable().optional(),
  })
  .strict();

export type WorkflowStepConfigType = z.infer<typeof WorkflowStepConfigObj>;

const workflowStatusSchema = z.enum(['draft', 'active', 'paused']);

const stepDelayDaysSchema = z.number().int().nonnegative();
const stepDelayUnitSchema = z.enum(['days', 'hours']);

export const WorkflowObj = z.object({
  id: z.string(),
  tenant_id: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  trigger_type: triggerTypeSchema.default('manual'),
  trigger_event_id: z.string().nullable().optional(),
  message_class: messageClassSchema.default('marketing'),
  status: workflowStatusSchema.default('draft'),
  conditions: queryBuilderNodeSchema.nullable().optional(),
  /** The campaign whose support levels, gifts and knocks the conditions read. */
  conditions_campaign_id: idSchema.nullable().optional(),
  exit_conditions: z.array(z.enum(WORKFLOW_EXIT_CONDITIONS)).nullable().optional(),
  createdby_id: z.string(),
  updatedby_id: z.string(),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
});

export const AddWorkflowObj = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  description: z.string().nullable().optional(),
  trigger_type: triggerTypeSchema.default('manual'),
  trigger_event_id: z.string().nullable().optional(),
  // Optional at the boundary: the controller derives/normalizes it from the trigger
  // (resolveWorkflowMessageClass), so a client that omits it still gets the right class.
  message_class: messageClassSchema.optional(),
  status: workflowStatusSchema.default('draft').optional(),
  conditions: queryBuilderNodeSchema.nullable().optional(),
  /** The campaign whose support levels, gifts and knocks the conditions read. */
  conditions_campaign_id: idSchema.nullable().optional(),
  exit_conditions: z.array(z.enum(WORKFLOW_EXIT_CONDITIONS)).nullable().optional(),
});

/**
 * `trigger_type` and `status` are re-declared without their create-time defaults. `.partial()`
 * keeps a field's `.default(...)`, so with the Add fields unchanged an update that did not mention
 * them was parsed as `trigger_type: 'manual'` and `status: 'draft'`: renaming an active automation
 * would also have switched it off and reset its trigger. An update changes those two fields only
 * when the caller sends them.
 */
export const UpdateWorkflowObj = AddWorkflowObj.partial().extend({
  trigger_type: triggerTypeSchema.optional(),
  status: workflowStatusSchema.optional(),
});

export type AddWorkflowType = z.infer<typeof AddWorkflowObj>;
export type UpdateWorkflowType = z.infer<typeof UpdateWorkflowObj>;

export const WorkflowStepObj = z.object({
  id: z.string(),
  tenant_id: z.string(),
  workflow_id: z.string(),
  step_number: z.number().int().positive(),
  kind: stepKindSchema,
  config: WorkflowStepConfigObj.nullable().optional(),
  delay_days: z.number().int().nonnegative(),
  delay_unit: z.enum(['days', 'hours']).default('days'),
  subject: z.string().nullable().optional(),
  preview_text: z.string().nullable().optional(),
  html_content: z.string().nullable().optional(),
  plain_text_content: z.string().nullable().optional(),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
});

// Input shape for saveSteps — order is implied by array position, so no step_number here.
export const AddWorkflowStepObj = z.object({
  kind: stepKindSchema,
  config: WorkflowStepConfigObj.nullable().optional(),
  delay_days: stepDelayDaysSchema.default(0),
  delay_unit: stepDelayUnitSchema.default('days'),
  subject: z.string().nullable().optional(),
  preview_text: z.string().nullable().optional(),
  html_content: z.string().nullable().optional(),
  plain_text_content: z.string().nullable().optional(),
});

/**
 * `delay_days` and `delay_unit` are re-declared without their create-time defaults, for the same
 * reason as `UpdateWorkflowObj` above: a step update that did not mention the delay must not be
 * parsed as "no delay, in days".
 */
export const UpdateWorkflowStepObj = AddWorkflowStepObj.partial().extend({
  delay_days: stepDelayDaysSchema.optional(),
  delay_unit: stepDelayUnitSchema.optional(),
});

/** A step as it is saved. The longest wait depends on the unit, so it is checked on the whole step. */
const SavedWorkflowStepObj = AddWorkflowStepObj.refine(
  (step) => step.kind !== 'wait' || step.delay_days <= WORKFLOW_MAX_WAIT[step.delay_unit],
  {
    path: ['delay_days'],
    message: `A wait can be at most ${WORKFLOW_MAX_WAIT.days} days (${WORKFLOW_MAX_WAIT.hours} hours).`,
  },
);

/** The text a new "Send email" step opens with. It must be replaced before the automation can be on. */
export const WORKFLOW_EMAIL_PLACEHOLDER = {
  html: '<p>Hi there,</p><p>…</p>',
  text: 'Hi there,\n\n…',
} as const;

interface StepToCheck {
  kind: string;
  config?: unknown;
  subject?: string | null;
  html_content?: string | null;
  plain_text_content?: string | null;
}

/**
 * The visible text without spaces. The email designer writes a whole document around a text, also when
 * only the size of the text was changed, so the text must be compared without the tags and the head.
 */
function lettersOf(html: string): string {
  return html
    .slice(Math.max(0, html.search(/<body[\s>]/i)))
    .replace(/<!--[\s\S]*?-->|<[^>]*>/g, '')
    .replace(/&nbsp;|\s/g, '')
    .replace(/&hellip;/g, '…');
}

/**
 * What still has to be filled in before a step can run, or null when nothing is missing. An unfinished
 * step may be saved in a draft or a paused automation, and stops the automation from being turned on.
 */
export function workflowStepProblem(step: StepToCheck): string | null {
  const config = (typeof step.config === 'object' && step.config !== null ? step.config : {}) as Record<
    string,
    unknown
  >;
  switch (step.kind) {
    case 'send_email': {
      if (!step.subject?.trim()) return 'Enter a subject for the email.';
      const html = step.html_content?.trim();
      const written = html
        ? lettersOf(html) !== lettersOf(WORKFLOW_EMAIL_PLACEHOLDER.html)
        : !!step.plain_text_content?.trim();
      return written ? null : 'Write the message: select Design email.';
    }
    case 'add_tag':
      return config['tag_id'] ? null : 'Choose the tag to add.';
    case 'add_to_list':
      return config['list_id'] ? null : 'Choose the list to add people to.';
    default:
      return null;
  }
}

/** Input of `newsletters.sendAutomationTest`: the email of one step as it is on the page, saved or not. */
export const WorkflowTestEmailObj = AddWorkflowStepObj.pick({
  subject: true,
  preview_text: true,
  html_content: true,
  plain_text_content: true,
});

export type WorkflowTestEmailType = z.infer<typeof WorkflowTestEmailObj>;

/**
 * Input of `workflows.saveSteps`. The procedure replaces the automation's whole step list with
 * `steps`, in array order.
 *
 * An empty `steps` list on an automation that has steps is refused unless `confirm_remove_all` is
 * true. Removing every step also ends every contact who is part-way through the sequence, so the
 * server does not accept "no steps" as the meaning of a list the client merely failed to load
 * (audit finding COM-3). The editor sends the flag only after it loaded the stored steps and the
 * user removed them all.
 */
export const SaveWorkflowStepsObj = z.object({
  workflowId: idSchema,
  steps: z.array(SavedWorkflowStepObj),
  confirm_remove_all: z.boolean().optional(),
});

export type SaveWorkflowStepsType = z.infer<typeof SaveWorkflowStepsObj>;

/**
 * Inputs of `workflows.addWithSteps` and `workflows.updateWithSteps`: the automation's settings and
 * its whole step list in one request. Both are saved or neither is, so a refused step list cannot
 * leave new settings running with the old steps.
 */
export const AddWorkflowWithStepsObj = z.object({
  workflow: AddWorkflowObj,
  steps: z.array(SavedWorkflowStepObj),
});

export const UpdateWorkflowWithStepsObj = SaveWorkflowStepsObj.extend({ workflow: UpdateWorkflowObj });

export type AddWorkflowStepType = z.infer<typeof AddWorkflowStepObj>;
export type UpdateWorkflowStepType = z.infer<typeof UpdateWorkflowStepObj>;

export const WorkflowEnrollmentObj = z.object({
  id: z.string(),
  tenant_id: z.string(),
  workflow_id: z.string(),
  person_id: z.string(),
  status: z.enum(['active', 'completed', 'cancelled', 'exited']).default('active'),
  current_step_number: z.number().int().nonnegative(),
  next_run_at: z.coerce.date().nullable().optional(),
  enrolled_at: z.coerce.date(),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
});

export const WorkflowRunObj = z.object({
  id: z.string(),
  tenant_id: z.string(),
  workflow_id: z.string(),
  enrollment_id: z.string().nullable().optional(),
  person_id: z.string().nullable().optional(),
  step_number: z.number().int().nullable().optional(),
  step_kind: z.string().nullable().optional(),
  // 'pending' = an automation email that is queued for delivery but has not been handed to the
  // mail provider yet; the delivery handler settles it to success/skipped/failed.
  status: z.enum(['pending', 'success', 'failed', 'skipped']),
  error: z.string().nullable().optional(),
  opened_at: z.coerce.date().nullable().optional(),
  clicked_at: z.coerce.date().nullable().optional(),
  created_at: z.coerce.date(),
});

export type WorkflowRunType = z.infer<typeof WorkflowRunObj>;

// ---------------------------------------------------------------------------
// supporter_lapsed trigger config
// ---------------------------------------------------------------------------

/** The days a `supporter_lapsed` automation waits when none are stored. */
export const LAPSED_DEFAULT_DAYS = 90;
export const LAPSED_MIN_DAYS = 7;
export const LAPSED_MAX_DAYS = 730;

/**
 * The days without an open or click that a `supporter_lapsed` automation waits for, read from its
 * `trigger_event_id`. The daily check and the automation page both use this, so the page shows the
 * number that runs. A number stored above the maximum is kept: lowering it would email people the
 * author left out.
 */
export function lapsedSupporterDays(stored: string | null | undefined): number {
  return Math.max(LAPSED_MIN_DAYS, parseInt(stored ?? '', 10) || LAPSED_DEFAULT_DAYS);
}

/** Whether a number of days may be saved: a whole number from the minimum to the maximum. */
export function isAllowedLapsedDays(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;
  const days = Number(value);
  return days >= LAPSED_MIN_DAYS && days <= LAPSED_MAX_DAYS;
}

// ---------------------------------------------------------------------------
// date_arrives trigger config
// ---------------------------------------------------------------------------

export const DATE_ARRIVES_MAX_DAYS_BEFORE = 365;

/**
 * What a `date_arrives` workflow stores in `trigger_event_id` (as a JSON string, because the
 * column holds one text value and this trigger needs three): fire `days_before` days before
 * `campaign_id`'s end date, enrolling every current member of `list_id`. 0 = on the end date
 * itself. The hourly cron re-reads the campaign's end date at every run, so moving the date
 * moves the firing day with no workflow edit.
 */
export const DateArrivesConfigObj = z.object({
  days_before: z.number().int().min(0).max(DATE_ARRIVES_MAX_DAYS_BEFORE),
  campaign_id: z.string().min(1),
  list_id: z.string().min(1),
});

export type DateArrivesConfigType = z.infer<typeof DateArrivesConfigObj>;

/** Validating encoder — the UI must not save a config the cron would reject. */
export function encodeDateArrivesConfig(config: DateArrivesConfigType): string {
  return JSON.stringify(DateArrivesConfigObj.parse(config));
}

/** Null for anything unparseable — the cron and the editor both treat that as "not configured". */
export function parseDateArrivesConfig(raw: string | null | undefined): DateArrivesConfigType | null {
  if (!raw) return null;
  try {
    return DateArrivesConfigObj.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}
