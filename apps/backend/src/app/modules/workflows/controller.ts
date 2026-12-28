import type { WorkflowTriggerType } from '../../../../../../libs/common/src';
import type { getAllOptionsType } from '../../../../../../libs/common/src';
import {
  LAPSED_MAX_DAYS,
  LAPSED_MIN_DAYS,
  isAllowedLapsedDays,
  parseDateArrivesConfig,
  planAllowsFeature,
  resolveWorkflowMessageClass,
  workflowStepProblem,
} from '@common';
import { BaseController } from '../../lib/base.controller';
import {
  assertCampaignsAreCallers,
  assertListsInCallersCampaign,
  assertRecordsInCallersCampaign,
  type CampaignRecordTable,
} from '../../lib/list-campaign';
import { WorkflowsRepo } from './repositories/workflows.repo';
import { WorkflowEnrollmentsRepo } from './repositories/workflow-enrollments.repo';
import { WorkflowRunsRepo } from './repositories/workflow-runs.repo';
import { WorkflowStepsRepo } from './repositories/workflow-steps.repo';
import { Transaction } from 'kysely';
import type { Kysely, Selectable } from 'kysely';
import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import { TRPCError } from '@trpc/server';
import { AppError, BadRequestError, PreconditionFailedError } from '../../errors/app-errors';
import { logger } from '../../logger';
import { automationEmailProblemQuick, type AutomationEmailContent } from '../../lib/mail/automation-email-check';

const NUMERIC_ID = /^\d+$/;
/** The id of a form, which is a UUID. The other records an automation names have a number. */
const FORM_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A record of one campaign that a trigger names. */
interface TriggerRecord {
  table: CampaignRecordTable | 'campaigns';
  id: string;
}

/**
 * The records of one campaign that a trigger names: the list people join, the form that is submitted,
 * the event people register for, or the campaign whose end date enrolls the members of a list.
 */
function triggerRecords(triggerType: string | undefined, triggerEventId: string | null | undefined): TriggerRecord[] {
  if (!triggerEventId) return [];
  switch (triggerType) {
    case 'list_joined':
      return [{ table: 'lists', id: triggerEventId }];
    case 'web_form_submitted':
      return [{ table: 'web_forms', id: triggerEventId }];
    case 'event_registered':
      return [{ table: 'events', id: triggerEventId }];
    case 'date_arrives': {
      const config = parseDateArrivesConfig(triggerEventId);
      if (!config) return [];
      return [
        { table: 'lists', id: config.list_id },
        { table: 'campaigns', id: config.campaign_id },
      ];
    }
    default:
      return [];
  }
}

/** The list an "add to list" step writes to. A stored step has its settings as an object or as JSON text. */
function stepListId(step: { kind: string; config?: unknown }): string | null {
  if (step.kind !== 'add_to_list') return null;
  let config: unknown = step.config;
  if (typeof config === 'string') {
    try {
      config = JSON.parse(config);
    } catch {
      return null;
    }
  }
  const listId = (config as { list_id?: unknown } | null | undefined)?.list_id;
  return listId == null || listId === '' ? null : String(listId);
}

function noStepsError(): PreconditionFailedError {
  return new PreconditionFailedError(
    'An automation that is on needs at least one step. Add a step, or save it as a draft or paused.',
  );
}

function alreadyEnrolledError(): TRPCError {
  return new TRPCError({ code: 'BAD_REQUEST', message: 'This person is already enrolled in this automation.' });
}

export class WorkflowsController extends BaseController<'workflows', WorkflowsRepo> {
  private readonly enrollmentsRepo = new WorkflowEnrollmentsRepo();
  private readonly stepsRepo = new WorkflowStepsRepo();
  private readonly runsRepo = new WorkflowRunsRepo();

  constructor() {
    super(new WorkflowsRepo());
  }

  /**
   * A list named by an automation follows the campaign of the caller (Campaigns §15): somebody who
   * belongs to one campaign may name that campaign's lists only (and its forms, events and the
   * campaign itself: see assertTriggerWithinPin). The automation runs later in a job,
   * which has no caller, so the lists are checked when they are saved. A list the automation named
   * before this save is left alone, so that an automation set up by an administrator can still be edited.
   */
  private async assertListsWithinPin(
    tenantId: string,
    named: (string | null)[],
    alreadyNamed: (string | null)[],
    trx?: Transaction<Models>,
  ): Promise<void> {
    const ids = named.filter((id): id is string => id !== null && NUMERIC_ID.test(id) && !alreadyNamed.includes(id));
    await assertListsInCallersCampaign(trx ?? this.getRepo().db, { tenant_id: tenantId, ids: [...new Set(ids)] });
  }

  /**
   * The same rule for what a trigger names: a list, a form, an event, or the campaign of a date. A
   * record the trigger named before this save is left alone, as for the lists above.
   */
  private async assertTriggerWithinPin(
    tenantId: string,
    named: TriggerRecord[],
    alreadyNamed: TriggerRecord[],
    trx?: Transaction<Models>,
  ): Promise<void> {
    const fresh = named.filter(
      ({ table, id }) =>
        // An id of the wrong form names no record, and the database would refuse it as a parameter.
        (table === 'web_forms' ? FORM_ID : NUMERIC_ID).test(id) &&
        !alreadyNamed.some((before) => before.table === table && before.id === id),
    );
    const idsOf = (table: TriggerRecord['table']): string[] => [
      ...new Set(fresh.filter((record) => record.table === table).map((record) => record.id)),
    ];
    assertCampaignsAreCallers(idsOf('campaigns'));
    for (const table of ['lists', 'web_forms', 'events'] as const) {
      await assertRecordsInCallersCampaign(trx ?? this.getRepo().db, table, { tenant_id: tenantId, ids: idsOf(table) });
    }
  }

  /** node-postgres serializes JS arrays as Postgres array literals, not JSON — a raw
   * exit_conditions array would corrupt the jsonb column. Stringify before the generic path. */
  private static stringifyExitConditions(row: Record<string, unknown>): void {
    if (Array.isArray(row['exit_conditions'])) {
      row['exit_conditions'] = JSON.stringify(row['exit_conditions']);
    }
  }

  /**
   * An ACTIVE date_arrives workflow must carry a valid config (campaign + days-before + list),
   * or the daily cron would sit silently on it — and worse, its NULL trigger_event_id would
   * make it catch every other date workflow's firing through the "Any" match in
   * triggerWorkflow. Draft and paused rows may stay unconfigured while being built.
   */
  private static assertDateArrivesConfig(
    triggerType: string | undefined,
    status: string | null | undefined,
    triggerEventId: string | null | undefined,
  ): void {
    if (triggerType !== 'date_arrives' || status !== 'active') return;
    if (!parseDateArrivesConfig(triggerEventId)) {
      throw new BadRequestError(
        'This automation needs a campaign, a days-before value and a list before it can be turned on.',
      );
    }
  }

  /** A number outside the range ran as a different one (3 ran as 7), so it is refused. None means the default. */
  private static assertLapsedDays(triggerType: string | undefined, triggerEventId: string | null | undefined): void {
    if (triggerType !== 'supporter_lapsed' || !triggerEventId || isAllowedLapsedDays(triggerEventId)) return;
    throw new BadRequestError(`Enter a whole number of days from ${LAPSED_MIN_DAYS} to ${LAPSED_MAX_DAYS}.`);
  }

  public override async add(row: OperationDataType<'workflows', 'insert'>, trx?: Transaction<Models>) {
    WorkflowsController.stringifyExitConditions(row as Record<string, unknown>);
    WorkflowsController.assertLapsedDays(row.trigger_type, row.trigger_event_id);
    WorkflowsController.assertDateArrivesConfig(row.trigger_type, row.status ?? 'draft', row.trigger_event_id);
    await this.assertTriggerWithinPin(
      String(row.tenant_id),
      triggerRecords(row.trigger_type, row.trigger_event_id),
      [],
      trx,
    );
    // Server-side message-class enforcement (REVIEW3 two-class plan): a trigger that determines
    // the class always wins over whatever the client sent — the win-back trigger cannot be made
    // 'relationship' through the API — and an omitted class falls back to the trigger's default.
    row.message_class = resolveWorkflowMessageClass(row.trigger_type, row.message_class ?? null);
    return super.add(row, trx);
  }

  public override async update(input: {
    tenant_id: string;
    id: string;
    row: OperationDataType<'workflows', 'update'>;
  }) {
    await this.normalizeUpdate(input);
    return super.update(input);
  }

  /** Checks an update of the settings and fills in what follows from them, changing `input.row`. */
  private async normalizeUpdate(input: {
    tenant_id: string;
    id: string;
    row: OperationDataType<'workflows', 'update'>;
  }): Promise<void> {
    WorkflowsController.stringifyExitConditions(input.row as Record<string, unknown>);
    const { row } = input;
    // Same guard as add(). A partial update (e.g. a bare status flip to 'active') may carry
    // any subset of the three fields, so the missing ones are read from the stored row.
    if (row.trigger_type !== undefined || row.status !== undefined || row.trigger_event_id !== undefined) {
      const stored = await this.getRepo().findTriggerAndStatus({ tenant_id: input.tenant_id, id: input.id });
      const triggerType = row.trigger_type ?? stored?.trigger_type;
      const triggerEventId = row.trigger_event_id === undefined ? stored?.trigger_event_id : row.trigger_event_id;
      WorkflowsController.assertDateArrivesConfig(triggerType, row.status ?? stored?.status, triggerEventId);
      // Not for a bare status change, which must stay possible with an older number.
      if (row.trigger_type !== undefined || row.trigger_event_id !== undefined) {
        WorkflowsController.assertLapsedDays(triggerType, triggerEventId);
        await this.assertTriggerWithinPin(
          input.tenant_id,
          triggerRecords(triggerType, triggerEventId),
          triggerRecords(stored?.trigger_type, stored?.trigger_event_id),
        );
      }
    }
    // Same enforcement as add(). A partial update may carry only one of the pair, so the
    // missing half is read from the stored row before normalizing.
    if (row.trigger_type !== undefined || row.message_class !== undefined) {
      let trigger = row.trigger_type;
      let requested = row.message_class ?? null;
      if (trigger === undefined || row.message_class === undefined) {
        const existing = await this.getRepo().findTriggerAndMessageClass({ tenant_id: input.tenant_id, id: input.id });
        trigger = trigger ?? existing?.trigger_type;
        requested = requested ?? existing?.message_class ?? null;
      }
      if (trigger !== undefined) {
        row.message_class = resolveWorkflowMessageClass(trigger, requested);
      }
    }
  }

  /**
   * Creates an automation and its steps in one transaction. As two requests, a refused step list
   * left an automation without steps behind, and saving again created a second one.
   */
  public async addWithSteps(
    row: OperationDataType<'workflows', 'insert'>,
    steps: SequenceStepInput[],
    userId: string,
  ): Promise<{ id: string }> {
    const tenantId = String(row.tenant_id);
    if (row.status === 'active') await this.assertStepsReady(tenantId, steps);
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const created = await this.add(row, trx);
        const id = String(created.id);
        await this.replaceSteps(tenantId, id, steps, userId, {}, trx);
        return { id };
      });
  }

  /**
   * Saves the settings and the whole step list in one transaction. As two requests, a refused step
   * list left the new settings running with the old steps.
   */
  public async updateWithSteps(
    input: { tenant_id: string; id: string; row: OperationDataType<'workflows', 'update'> },
    steps: SequenceStepInput[],
    userId: string,
    options: { confirmRemoveAll?: boolean } = {},
  ): Promise<{ success: true }> {
    await this.normalizeUpdate(input);
    const status =
      input.row.status ??
      (await this.getRepo().findTriggerAndStatus({ tenant_id: input.tenant_id, id: input.id }))?.status;
    if (status === 'active' && steps.length > 0) await this.assertStepsReady(input.tenant_id, steps);
    await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        // Refuses an automation that does not exist, so the update below always has a row.
        await this.replaceSteps(input.tenant_id, input.id, steps, userId, options, trx);
        // After it, because it says more about an empty list that was sent by mistake.
        if (status === 'active' && steps.length === 0) throw noStepsError();
        await super.update(input, {}, trx);
      });
    return { success: true };
  }

  public override async getOneById(input: { tenant_id: string; id: string }) {
    const workflow = await super.getOneById(input);
    if (!workflow) return workflow;
    return this.resolveCreatorAndUpdater(input.tenant_id, workflow);
  }

  /**
   * Refuses emails that score too low to send, for an automation that is (or is being) turned on.
   * Drafts and paused automations are not checked, so unfinished work can always be saved. The
   * worker checks again before sending, which also covers automations turned on through update().
   */
  private async assertEmailStepsSendable(
    tenantId: string,
    steps: readonly (AutomationEmailContent & { kind: string })[],
  ): Promise<void> {
    for (const [index, step] of steps.entries()) {
      if (step.kind !== 'send_email') continue;
      const problem = await automationEmailProblemQuick(this.getRepo().db, tenantId, step);
      if (problem !== null) {
        throw new PreconditionFailedError(
          `Step ${index + 1} cannot be used while this automation is on. ${problem} You can save it unfinished while the automation is a draft or paused.`,
        );
      }
    }
  }

  /**
   * Refuses to turn on an automation that would do nothing or fail for everybody: one without steps, or
   * with a step that is not filled in. Then checks its emails.
   */
  private async assertStepsReady(tenantId: string, steps: readonly SequenceStepInput[]): Promise<void> {
    if (steps.length === 0) throw noStepsError();
    for (const [index, step] of steps.entries()) {
      const problem = workflowStepProblem(step);
      if (problem !== null) {
        throw new PreconditionFailedError(
          `Step ${index + 1} is not finished. ${problem} You can save it unfinished while the automation is a draft or paused.`,
        );
      }
    }
    await this.assertStepsSendable(tenantId, steps);
  }

  /** assertEmailStepsSendable for steps not stored yet: checks the same values replaceSteps stores. */
  private assertStepsSendable(tenantId: string, steps: readonly SequenceStepInput[]): Promise<void> {
    return this.assertEmailStepsSendable(
      tenantId,
      steps.map((step) => ({
        kind: step.kind,
        subject: step.subject || null,
        html_content: step.html_content || null,
        plain_text_content: step.plain_text_content || null,
      })),
    );
  }

  public async getSteps(tenantId: string, workflowId: string, trx?: Transaction<Models>) {
    const steps = await this.stepsRepo.findStepsForWorkflow({ tenant_id: tenantId, workflow_id: workflowId }, trx);
    return steps.map((s) => ({
      ...s,
      id: String(s.id),
      workflow_id: String(s.workflow_id),
    }));
  }

  /**
   * Replaces the automation's whole step list with `steps`, in array order, and moves every
   * active enrollment onto the renumbered steps.
   *
   * An empty `steps` list on an automation that has stored steps is refused unless
   * `options.confirmRemoveAll` is true (audit finding COM-3). Removing every step leaves no step
   * for an active enrollment to continue on, so the remap below marks all of them completed. The
   * editor used to send an empty list whenever its own read of the steps had failed or had not
   * returned yet, and that request was indistinguishable from "remove everything". The caller now
   * has to say that removing everything is what it means.
   */
  public async saveSteps(
    tenantId: string,
    workflowId: string,
    steps: SequenceStepInput[],
    userId: string,
    options: { confirmRemoveAll?: boolean } = {},
  ) {
    const current = await this.getRepo().findTriggerAndStatus({ tenant_id: tenantId, id: workflowId });
    if (current?.status === 'active') await this.assertStepsSendable(tenantId, steps);
    await this.getRepo()
      .transaction()
      .execute((trx) => this.replaceSteps(tenantId, workflowId, steps, userId, options, trx));
    return { success: true };
  }

  /** The writes of saveSteps, on the caller's transaction. */
  private async replaceSteps(
    tenantId: string,
    workflowId: string,
    steps: SequenceStepInput[],
    userId: string,
    options: { confirmRemoveAll?: boolean },
    trx: Transaction<Models>,
  ): Promise<void> {
    // 1. Verify workflow exists and belongs to tenant. The lock makes a second save wait for this one.
    const workflow = await this.getRepo().lockWorkflow({ tenant_id: tenantId, id: workflowId }, trx);

    if (!workflow) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'We couldn’t find that automation. It may have been deleted.',
      });
    }

    // Before the steps are read, so that no enrollment moves between this read and the remap below.
    const activeEnrollments = await this.enrollmentsRepo.lockActiveEnrollmentSteps(
      { tenant_id: tenantId, workflow_id: workflowId },
      trx,
    );

    // 2. Snapshot the outgoing steps, then delete them. The snapshot feeds the
    // enrollment remap below (REVIEW4 T1-3): active enrollments store only a
    // step NUMBER, and the delete-and-reinsert renumbers by array position.
    const oldSteps = await this.stepsRepo.findStepContentForWorkflow(
      { tenant_id: tenantId, workflow_id: workflowId },
      trx,
    );

    // Refuse before any write, inside the same transaction as the delete, so a refused save
    // leaves the steps and the enrollments exactly as they were.
    if (steps.length === 0 && oldSteps.length > 0 && options.confirmRemoveAll !== true) {
      throw new BadRequestError(REMOVE_ALL_STEPS_REFUSED_MESSAGE);
    }

    await this.assertListsWithinPin(tenantId, steps.map(stepListId), oldSteps.map(stepListId), trx);

    await this.stepsRepo.deleteStepsForWorkflow({ tenant_id: tenantId, workflow_id: workflowId }, trx);

    // 3. Insert new steps. Spec §16: steps are polymorphic — only `wait` carries a delay,
    // only `send_email` carries subject/body; every other kind stashes its value in `config`.
    if (steps.length > 0) {
      const insertRows = steps.map((step, idx) => {
        const isWait = step.kind === 'wait';
        const isEmail = step.kind === 'send_email';
        return {
          tenant_id: tenantId,
          workflow_id: workflowId,
          step_number: idx + 1,
          kind: step.kind,
          config: step.config ? JSON.stringify(step.config) : null,
          delay_days: isWait ? Number(step.delay_days || 0) : 0,
          delay_unit: isWait ? step.delay_unit || 'days' : 'days',
          subject: isEmail ? step.subject || null : null,
          preview_text: isEmail ? step.preview_text || null : null,
          html_content: isEmail ? step.html_content || null : null,
          plain_text_content: isEmail ? step.plain_text_content || null : null,
        } satisfies OperationDataType<'workflow_steps', 'insert'>;
      });

      await this.stepsRepo.insertSteps(insertRows, trx);
    }

    // 4. Remap active enrollments onto the renumbered steps (REVIEW4 T1-3). Without this,
    // inserting a step re-sends someone the step they just got, deleting one skips a step,
    // and shortening the sequence silently completes people. The incoming payload carries no
    // step ids (AddWorkflowStepObj), so matching runs in two passes: first by content
    // signature (kind + every content-bearing column, first unmatched wins in order —
    // handles inserts, deletes and pure reorders), then the leftovers are paired by
    // position, so a step whose subject/body/delay was edited in place reads as "same step,
    // new content" rather than delete-plus-add. Only old steps unmatched by BOTH passes
    // count as deleted.
    const newSignatures = steps.map((step, idx) => ({
      signature: stepContentSignature(step),
      step_number: idx + 1,
      claimed: false,
    }));
    const stepNumberMap = new Map<number, number>(); // old step_number → new step_number
    for (const old of oldSteps) {
      const sig = stepContentSignature(old);
      const match = newSignatures.find((n) => !n.claimed && n.signature === sig);
      if (match) {
        match.claimed = true;
        stepNumberMap.set(old.step_number, match.step_number);
      }
    }
    // Second pass: edited-in-place steps. Pair remaining old and new steps in order.
    const leftoverOld = oldSteps.filter((o) => !stepNumberMap.has(o.step_number));
    const leftoverNew = newSignatures.filter((n) => !n.claimed);
    for (let i = 0; i < leftoverOld.length; i++) {
      const oldStep = leftoverOld[i];
      const newStep = leftoverNew[i];
      if (oldStep === undefined || newStep === undefined) break;
      newStep.claimed = true;
      stepNumberMap.set(oldStep.step_number, newStep.step_number);
    }

    let remapped = 0;
    let advanced = 0;
    let completedCount = 0;
    for (const enrollment of activeEnrollments) {
      const direct = stepNumberMap.get(enrollment.current_step_number);
      if (direct !== undefined) {
        if (direct !== enrollment.current_step_number) {
          await this.enrollmentsRepo.setCurrentStepNumber(
            { tenant_id: tenantId, id: enrollment.id, current_step_number: direct },
            trx,
          );
          remapped++;
        }
        continue;
      }
      // Their current step was deleted: advance to the next surviving step by OLD ordering.
      let fallback: number | undefined;
      for (const old of oldSteps) {
        if (old.step_number <= enrollment.current_step_number) continue;
        const mapped = stepNumberMap.get(old.step_number);
        if (mapped !== undefined) {
          fallback = mapped;
          break;
        }
      }
      if (fallback !== undefined) {
        await this.enrollmentsRepo.setCurrentStepNumber(
          { tenant_id: tenantId, id: enrollment.id, current_step_number: fallback },
          trx,
        );
        advanced++;
      } else {
        // No surviving later step — complete them (same fields the worker's
        // completeEnrollment sets; previously this happened implicitly on next tick).
        await this.enrollmentsRepo.markCompleted({ tenant_id: tenantId, id: enrollment.id }, trx);
        completedCount++;
      }
    }

    if (activeEnrollments.length > 0) {
      logger.info(
        `saveSteps remap for workflow ${workflowId}: ${activeEnrollments.length} active enrollment(s) — ` +
          `${remapped} renumbered, ${advanced} advanced past a deleted step, ${completedCount} completed (no surviving next step).`,
      );
    }

    // Log update activity
    await this.userActivity.log(
      {
        tenant_id: tenantId,
        user_id: userId,
        activity: 'update',
        entity: 'workflows',
        entity_id: workflowId,
        quantity: 1,
        metadata: { id: workflowId, action: 'save_steps', stepsCount: steps.length },
      },
      trx,
    );
  }

  public async getEnrollments(tenantId: string, workflowId: string, options?: getAllOptionsType) {
    return this.enrollmentsRepo.getEnrollmentsWithPersonDetails({
      tenant_id: tenantId,
      workflow_id: workflowId,
      options,
    });
  }

  public getEnrollmentCounts(tenantId: string, workflowId: string): Promise<{ total: number; active: number }> {
    return this.enrollmentsRepo.countEnrollments({ tenant_id: tenantId, workflow_id: workflowId });
  }

  /**
   * @param triggerKey names one event and this person, when a repeated background job may ask for the
   * same enrollment again. A person this event already enrolled is refused, also after their run ended.
   */
  public async enrollPerson(
    tenantId: string,
    personId: string,
    workflowId: string,
    userId: string,
    trx?: Transaction<Models> | Kysely<Models>,
    triggerKey?: string,
  ) {
    const executeLogic = async (t: Transaction<Models> | Kysely<Models>) => {
      // 1. Verify person exists
      const person = await this.enrollmentsRepo.findPersonSummary({ tenant_id: tenantId, person_id: personId }, t);

      if (!person) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'We couldn’t find that person. They may have been deleted or merged.',
        });
      }

      // 2. Verify workflow exists and is active
      const workflow = await this.getRepo().findWorkflowStatusAndName({ tenant_id: tenantId, id: workflowId }, t);

      if (!workflow) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'We couldn’t find that automation. It may have been deleted.',
        });
      }

      // REVIEW4 T2-16: existence alone is not enough — a draft or paused automation must not
      // gain enrollments (a draft would start sending the moment it has an enroll surface).
      if (workflow.status !== 'active') {
        throw new BadRequestError('This automation is not active. Activate it before enrolling anyone.');
      }

      // 3. Check if already enrolled in an active state
      const existing = await this.enrollmentsRepo.findActiveEnrollmentId(
        { tenant_id: tenantId, workflow_id: workflowId, person_id: personId },
        t,
      );

      if (existing) {
        throw alreadyEnrolledError();
      }

      // 4. Find the first step of this workflow
      const firstStep = await this.stepsRepo.findFirstStepNumber({ tenant_id: tenantId, workflow_id: workflowId }, t);

      if (!firstStep) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'This automation has no steps yet. Add a step first.',
        });
      }

      // 5. Process immediately — the worker interprets a leading `wait` step by rescheduling,
      // and runs action steps in a chain until it reaches a wait or the end (spec §16).
      const nextRunAt = new Date();

      // 6. Insert enrollment
      const insertRow = {
        tenant_id: tenantId,
        workflow_id: workflowId,
        person_id: personId,
        status: 'active',
        current_step_number: firstStep.step_number,
        next_run_at: nextRunAt,
        trigger_key: triggerKey ?? null,
      } as OperationDataType<'workflow_enrollments', 'insert'>;

      // Two triggers can both pass the check above. The unique index lets one insert; the other
      // gets no row back. The same happens when this event already enrolled the person.
      const result = await this.enrollmentsRepo.insertActiveEnrollment(insertRow, t);
      if (!result) throw alreadyEnrolledError();

      // Log user activity
      await this.userActivity.log(
        {
          tenant_id: tenantId,
          user_id: userId,
          activity: 'assign',
          entity: 'workflows',
          entity_id: workflowId,
          quantity: 1,
          metadata: {
            id: workflowId,
            person_id: personId,
            person_name: `${person.first_name || ''} ${person.last_name || ''}`.trim(),
            next_run_at: nextRunAt.toISOString(),
          },
        },
        // On the caller's transaction when there is one. A Transaction also has a `transaction`
        // method, so testing for that method always chose a second connection.
        t instanceof Transaction ? t : undefined,
      );

      return {
        ...result,
        id: String(result.id),
        workflow_id: String(result.workflow_id),
        person_id: String(result.person_id),
      };
    };

    if (trx) {
      // REVIEW4 T2-14: a failed enrollment attempt on the CALLER's transaction would otherwise
      // poison it ("current transaction is aborted") even when the caller swallows the error —
      // e.g. failing an entire public form submission. A savepoint confines the damage to this
      // attempt. A plain (non-transaction) Kysely handle can't hold a savepoint; run bare as before.
      if (!trx.isTransaction) {
        return executeLogic(trx);
      }
      await this.enrollmentsRepo.openEnrollSavepoint(trx);
      try {
        const result = await executeLogic(trx);
        await this.enrollmentsRepo.releaseEnrollSavepoint(trx);
        return result;
      } catch (err) {
        await this.enrollmentsRepo.rollbackToEnrollSavepoint(trx);
        throw err;
      }
    } else {
      return this.getRepo()
        .transaction()
        .execute(async (t) => executeLogic(t));
    }
  }

  public async cancelEnrollment(tenantId: string, enrollmentId: string, userId: string) {
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const enrollment = await this.enrollmentsRepo.findEnrollmentStatus(
          { tenant_id: tenantId, id: enrollmentId },
          trx,
        );

        if (!enrollment) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'We couldn’t find that person in this automation.',
          });
        }

        if (enrollment.status !== 'active') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'This person has already left or finished the automation.',
          });
        }

        await this.enrollmentsRepo.markCancelled({ tenant_id: tenantId, id: enrollmentId }, trx);

        // Look up person's name for log
        const person = await this.enrollmentsRepo.findPersonName(
          { tenant_id: tenantId, person_id: enrollment.person_id },
          trx,
        );

        // Log activity
        await this.userActivity.log(
          {
            tenant_id: tenantId,
            user_id: userId,
            activity: 'unassign',
            entity: 'workflows',
            entity_id: String(enrollment.workflow_id),
            quantity: 1,
            metadata: {
              id: String(enrollment.workflow_id),
              person_id: String(enrollment.person_id),
              person_name: person ? `${person.first_name || ''} ${person.last_name || ''}`.trim() : 'Unknown Contact',
            },
          },
          trx,
        );

        return { success: true };
      });
  }

  /**
   * @param triggerKey see enrollPerson. With it, an enrollment that failed for a reason a later attempt
   * may not meet (a database error, not a refusal) is thrown after every workflow has been tried.
   * @param exceptWorkflowId the automation whose own step caused the event. It is not started again.
   */
  public async triggerWorkflow(
    tenantId: string,
    personId: string,
    triggerType: WorkflowTriggerType,
    triggerEventId: string | null | undefined,
    trx?: Transaction<Models> | Kysely<Models>,
    triggerKey?: string,
    exceptWorkflowId?: string,
  ) {
    const activeWorkflows = await this.getRepo().findActiveWorkflowsForTrigger(
      {
        tenant_id: tenantId,
        trigger_type: triggerType,
        trigger_event_id: triggerEventId,
        except_workflow_id: exceptWorkflowId,
      },
      trx,
    );
    if (activeWorkflows.length === 0) return;

    // Load the person once so we can evaluate each workflow's "ONLY ENROLL IF" conditions
    // (spec §16) before enrolling. Trigger-based enrollment respects conditions; manual
    // enrollment (the enrollPerson path from the UI) intentionally does not.
    const person = await this.enrollmentsRepo.findPersonRow(
      { tenant_id: tenantId, person_id: personId },
      trx || this.getRepo().db,
    );
    if (!person) return;

    // Look up the default tenant admin actor ID
    const tenantRow = await this.getRepo().findTenantAdminId(tenantId, trx);
    if (!tenantRow?.admin_id) {
      logger.warn(`triggerWorkflow: skipping automation for tenant ${tenantId} — admin_id not configured.`);
      return;
    }
    // Automations do not run on this plan. Somebody enrolled now would wait until the workspace upgrades,
    // and then get a welcome or a thank-you months late. A workspace that tries out the demo data still
    // enrolls: it sees who enters, and they wait until that data is removed.
    if (!planAllowsFeature(tenantRow.subscription_plan, 'automations') && tenantRow.demo_mode_at == null) return;
    const creatorId = String(tenantRow.admin_id);

    const failures: unknown[] = [];
    for (const wf of activeWorkflows) {
      try {
        await this.enrollIfConditionsMet(tenantId, person, wf, creatorId, trx, triggerKey);
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  /**
   * Enrolls the person in this one workflow if they meet its "ONLY ENROLL IF" conditions. Returns
   * whether they were enrolled. A failure is logged, not thrown, so a caller can go on to the next;
   * a caller that gives a `triggerKey` can repeat the call, so a failure that is not a refusal is also
   * thrown to it.
   *
   * @param person the full `persons` row: a condition on a column missing from it counts as met.
   * @param triggerKey see enrollPerson
   */
  public async enrollIfConditionsMet(
    tenantId: string,
    person: Selectable<Models['persons']>,
    workflow: { id: unknown; conditions: unknown },
    actorId: string,
    trx?: Transaction<Models> | Kysely<Models>,
    triggerKey?: string,
  ): Promise<boolean> {
    const personId = String(person.id);
    const workflowId = String(workflow.id);
    if (!passesConditions(workflow.conditions, person)) {
      // Not `info`: the daily scan for quiet supporters checks every quiet person.
      logger.debug(`Person ${personId} does not meet conditions for workflow ${workflowId}. Skipping enrollment.`);
      return false;
    }
    try {
      await this.enrollPerson(tenantId, personId, workflowId, actorId, trx, triggerKey);
      return true;
    } catch (err) {
      // Safe check in case they're already enrolled
      if (err instanceof Error && err.message.includes('already enrolled')) {
        logger.info(`Person ${personId} is already enrolled in workflow ${workflowId}. Skipping.`);
      } else {
        logger.error({ err }, `Failed to enroll person ${personId} in workflow ${workflowId}`);
        const refused = err instanceof TRPCError || err instanceof AppError;
        if (triggerKey && !refused) throw err;
      }
      return false;
    }
  }

  public async triggerVolunteerSignup(
    tenantId: string,
    personId: string,
    eventId: string | null | undefined,
    trx: Transaction<Models>,
  ) {
    return this.triggerWorkflow(tenantId, personId, 'volunteer_signup', eventId, trx);
  }

  public async triggerTagAdded(
    tenantId: string,
    personId: string,
    tagId: string,
    _tagName: string,
    ...source: readonly [trx?: Transaction<Models> | Kysely<Models>, triggerKey?: string, exceptWorkflowId?: string]
  ) {
    // General tag_added trigger (filtered by tagId, or any tag if no filter).
    // The legacy subscriber/unsubscribed tag special-cases moved to
    // triggerSubscriptionChanged — consent is a campaign_subscriptions write
    // now (§15), not a tag attach.
    await this.triggerWorkflow(tenantId, personId, 'tag_added', tagId, ...source);
  }

  /**
   * The tag_added trigger for one tag added to many people. The enrolments are left to background
   * jobs (the ones a CSV import uses), because each takes several queries. Nothing is queued when
   * no active automation listens to this tag. `byWorkflowId` is the automation whose step added the
   * tag, if one did: it does not start itself, or an "any tag" automation would run twice for the person.
   */
  public async queueTagAddedTriggers(
    input: { tenantId: string; tagId: string; tagName: string; personIds: string[]; byWorkflowId?: string },
    db: Transaction<Models> | Kysely<Models>,
  ): Promise<void> {
    const { tenantId, tagId, tagName, personIds, byWorkflowId } = input;
    if (personIds.length === 0) return;
    const listening = await this.getRepo().findActiveWorkflowsForTrigger(
      { tenant_id: tenantId, trigger_type: 'tag_added', trigger_event_id: tagId, except_workflow_id: byWorkflowId },
      db,
    );
    if (listening.length === 0) return;
    await this.getRepo().queueTagAddedJobs(
      { tenant_id: tenantId, tag_id: tagId, tag_name: tagName, personIds, by_workflow_id: byWorkflowId },
      db,
    );
  }

  /** New consent state → the same automations the legacy subscriber tags fired. */
  public async triggerSubscriptionChanged(
    tenantId: string,
    personId: string,
    status: 'subscribed' | 'unsubscribed',
    trx?: Transaction<Models> | Kysely<Models>,
  ) {
    const trigger = status === 'subscribed' ? 'new_subscriber' : 'new_unsubscriber';
    await this.triggerWorkflow(tenantId, personId, trigger, null, trx);
  }

  // Spec §16 list — the STATUS toggle. "Pausing stops new runs immediately — nothing queues
  // while paused." Setting `paused` only gates new enrollment (see triggerWorkflow's
  // status='active' filter) and the worker (which skips paused workflows); it does not touch
  // enrollments already mid-sequence.
  public async setStatus(tenantId: string, workflowId: string, status: 'active' | 'paused', userId: string) {
    if (status === 'active') {
      // Before the steps are judged: an automation that is gone has none, and must be reported as gone.
      const current = await this.getRepo().findTriggerAndStatus({ tenant_id: tenantId, id: workflowId });
      if (current) {
        WorkflowsController.assertDateArrivesConfig(current.trigger_type, status, current.trigger_event_id);
        const steps = await this.stepsRepo.findStepsForWorkflow({ tenant_id: tenantId, workflow_id: workflowId });
        await this.assertStepsReady(
          tenantId,
          steps.map((step) => ({ ...step, config: asConfig(step.config) })),
        );
      }
    }
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const workflow = await this.getRepo().findWorkflowName({ tenant_id: tenantId, id: workflowId }, trx);
        if (!workflow) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'We couldn’t find that automation. It may have been deleted.',
          });
        }
        // Same guard as add() and update(): without it the list page's switch turned on a date
        // automation that has no date, which then never ran.
        const stored = await this.getRepo().findTriggerAndStatus({ tenant_id: tenantId, id: workflowId }, trx);
        WorkflowsController.assertDateArrivesConfig(stored?.trigger_type, status, stored?.trigger_event_id);

        await this.getRepo().setWorkflowStatus({ tenant_id: tenantId, id: workflowId, status, user_id: userId }, trx);

        await this.userActivity.log(
          {
            tenant_id: tenantId,
            user_id: userId,
            activity: 'update',
            entity: 'workflows',
            entity_id: workflowId,
            quantity: 1,
            metadata: { id: workflowId, action: status === 'paused' ? 'pause' : 'resume' },
          },
          trx,
        );

        return { success: true, status };
      });
  }

  // Spec §16 right rail RECENT RUNS + the editor's failure narration: the last N executed steps.
  public async getRuns(tenantId: string, workflowId: string, limit = 20) {
    const rows = await this.runsRepo.findRecentRunsWithPerson({ tenant_id: tenantId, workflow_id: workflowId, limit });
    return rows.map((r) => ({ ...r, id: String(r.id), workflow_id: String(r.workflow_id) }));
  }

  // Spec §16 list (/automations): every automation with the data the row needs — the recipe
  // sentence (built client-side from trigger + steps + conditions), the RUNS 30D count, and the
  // LAST RUN (status + failing step for the inline error line).
  public async getWorkflowsList(tenantId: string) {
    const thirtyDaysAgo = new Date(Date.now() - THIRTY_DAYS_MS);

    const workflows = await this.getRepo().findWorkflowsForList(tenantId);

    if (workflows.length === 0) {
      return { rows: [] as WorkflowListRow[], summary: { total: 0, active: 0, runs30d: 0 } };
    }

    const workflowIds = workflows.map((w) => String(w.id));

    const steps = await this.stepsRepo.findListStepsForWorkflows({ tenant_id: tenantId, workflow_ids: workflowIds });

    // The page needs only the 30-day count per workflow, so count in SQL rather than loading
    // every run row from the window just to add them up in JS (REVIEW6 T1-2).
    const runCounts = await this.runsRepo.countRunsPerWorkflowSince({
      tenant_id: tenantId,
      workflow_ids: workflowIds,
      since: thirtyDaysAgo,
    });

    // DISTINCT ON with the newest-first index (idx_workflow_runs_tenant_workflow_created). The
    // previous shape read every run row the workspace ever produced and kept the first per
    // workflow in JS (REVIEW6 T1-2). DISTINCT ON alone still walks every index entry (Postgres
    // below 18 has no skip-scan), so the date bound is what makes it genuinely bounded — 90
    // days, matching the retention sweep (WORKFLOW_RUN_RETENTION_DAYS): older rows are deleted
    // nightly anyway, so the bound can only hide a run the sweep is about to remove
    // (REVIEW7 B7).
    const lastRunWindowStart = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const lastRuns = await this.runsRepo.findLatestRunPerWorkflowSince({
      tenant_id: tenantId,
      workflow_ids: workflowIds,
      since: lastRunWindowStart,
    });

    const stepsByWorkflow = new Map<string, WorkflowListStep[]>();
    for (const s of steps) {
      const key = String(s.workflow_id);
      const list = stepsByWorkflow.get(key) ?? [];
      list.push({
        step_number: s.step_number,
        kind: s.kind,
        config: s.config,
        delay_days: s.delay_days,
        delay_unit: s.delay_unit,
        subject: s.subject,
      });
      stepsByWorkflow.set(key, list);
    }

    const runs30dByWorkflow = new Map<string, number>();
    for (const r of runCounts) {
      runs30dByWorkflow.set(String(r.workflow_id), Number(r.runs));
    }

    const lastRunByWorkflow = new Map<string, (typeof lastRuns)[number]>();
    for (const r of lastRuns) {
      // DISTINCT ON already reduced this to one newest row per workflow.
      lastRunByWorkflow.set(String(r.workflow_id), r);
    }

    const rows: WorkflowListRow[] = workflows.map((w) => {
      const key = String(w.id);
      const last = lastRunByWorkflow.get(key);
      return {
        id: key,
        name: w.name,
        description: w.description,
        trigger_type: w.trigger_type,
        trigger_event_id: w.trigger_event_id,
        status: w.status,
        conditions: w.conditions,
        steps: stepsByWorkflow.get(key) ?? [],
        runs_30d: runs30dByWorkflow.get(key) ?? 0,
        last_run_at: last ? last.created_at : null,
        last_run_status: last ? last.status : null,
        // Failure AND consent-skip narration surface inline on the list row.
        last_run_error: last && (last.status === 'failed' || last.status === 'skipped') ? last.error : null,
      };
    });

    const summary = {
      total: rows.length,
      active: rows.filter((r) => r.status === 'active').length,
      runs30d: rows.reduce((sum, r) => sum + r.runs_30d, 0),
    };

    return { rows, summary };
  }
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/** What `saveSteps` answers when it is sent an empty step list for an automation that has steps
 * and the request does not confirm that removing all of them is intended. */
export const REMOVE_ALL_STEPS_REFUSED_MESSAGE =
  'This save would remove every step of the automation, so it was not applied and nothing was changed. ' +
  'Reload the page and try again.';

// REVIEW4 T1-3 — content identity of a step for the saveSteps enrollment remap's FIRST pass.
// An in-place subject/body/delay edit changes this signature, which is why the remap runs a
// second, position-based pass over the leftovers — without it, editing an email's text would
// read as delete-plus-add and bump everyone mid-sequence off that step.
//
// REVIEW5 T1-6 — every content-bearing column has to be in here, not just `kind` and `config`.
// An email's text lives in subject/preview_text/html_content/plain_text_content and a wait's
// delay in delay_days/delay_unit, while the editor sends `config: null` for waits and for
// emails with no engagement condition. On `kind` + `config` alone every email in a sequence had
// the identical signature, so the first pass paired the k-th old email with the k-th new one
// and inserts/deletes silently shifted people onto the wrong step.
//
// The normalization below must stay identical to the one the insert in saveSteps applies
// (email columns nulled for non-email kinds, delay columns zeroed for non-wait kinds, empty
// text stored as null) — the incoming payload and the row read back from Postgres are compared
// against each other, so a difference on either side means nothing ever matches.
function stepContentSignature(step: StepContentFields): string {
  const isWait = step.kind === 'wait';
  const isEmail = step.kind === 'send_email';
  return canonicalJson({
    kind: step.kind,
    config: step.config ?? null,
    delay_days: isWait ? Number(step.delay_days || 0) : 0,
    delay_unit: isWait ? step.delay_unit || 'days' : 'days',
    subject: isEmail ? step.subject || null : null,
    preview_text: isEmail ? step.preview_text || null : null,
    html_content: isEmail ? step.html_content || null : null,
    plain_text_content: isEmail ? step.plain_text_content || null : null,
  });
}

/** The columns `stepContentSignature` reads — satisfied both by an incoming `SequenceStepInput`
 * and by a `workflow_steps` row read back from Postgres. */
interface StepContentFields {
  kind: string;
  config?: unknown;
  delay_days?: number | null;
  delay_unit?: string | null;
  subject?: string | null;
  preview_text?: string | null;
  html_content?: string | null;
  plain_text_content?: string | null;
}

// JSON with recursively sorted object keys, so `{a:1,b:2}` from the client equals the same
// document read back from a jsonb column (Postgres does not preserve key order).
function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const entries: [string, unknown][] = Object.entries(value);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

function asConfig(config: unknown): Record<string, unknown> | null {
  return typeof config === 'object' && config !== null ? (config as Record<string, unknown>) : null;
}

export interface SequenceStepInput {
  kind: 'wait' | 'send_email' | 'add_tag' | 'create_task' | 'notify_team' | 'add_to_list';
  config?: Record<string, unknown> | null;
  delay_days?: number;
  delay_unit?: 'days' | 'hours';
  subject?: string | null;
  preview_text?: string | null;
  html_content?: string | null;
  plain_text_content?: string | null;
}

interface WorkflowListStep {
  step_number: number;
  kind: string;
  config: unknown;
  delay_days: number;
  delay_unit: string;
  subject: string | null;
}

interface WorkflowListRow {
  id: string;
  name: string;
  description: string | null;
  trigger_type: string;
  trigger_event_id: string | null;
  status: string;
  conditions: unknown;
  steps: WorkflowListStep[];
  runs_30d: number;
  last_run_at: Date | null;
  // 'pending' = an automation email queued for delivery whose outcome is not known yet.
  last_run_status: 'pending' | 'success' | 'failed' | 'skipped' | null;
  last_run_error: string | null;
}

// Spec §16 "ONLY ENROLL IF" — best-effort evaluation of a QueryBuilder group against a person
// row. We resolve scalar person columns only; a rule that names a field we can't read is skipped
// (permissive) rather than silently blocking enrollment. Supported ops: is / is_not / contains /
// at_least (>=, numeric; not met unless both sides are numbers). TODO(§16): richer field sources (tags, lists, donation totals) once the
// enrollment context carries them — evaluating those needs joins this person-row check doesn't do.
function passesConditions(conditions: unknown, person: Record<string, unknown>): boolean {
  if (conditions == null || typeof conditions !== 'object') return true;
  const group = conditions as { conjunction?: string; rules?: unknown[] };
  if (!Array.isArray(group.rules) || group.rules.length === 0) return true;

  const results = group.rules.map((node) => {
    if (node != null && typeof node === 'object' && (node as { kind?: string }).kind === 'group') {
      return passesConditions(node, person);
    }
    return evaluateRule(node, person);
  });

  const conjunction = group.conjunction === 'OR' ? 'OR' : 'AND';
  return conjunction === 'OR' ? results.some(Boolean) : results.every(Boolean);
}

/** The number that a value holds, or null when it is missing, blank or not a number. */
function toNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function evaluateRule(node: unknown, person: Record<string, unknown>): boolean {
  if (node == null || typeof node !== 'object') return true;
  const rule = node as { field?: string; op?: string; value?: unknown };
  if (!rule.field || !rule.op) return true;
  if (!(rule.field in person)) return true; // unresolvable field — don't block.

  const actual = person[rule.field];
  // A space before or after is not something the author can see, on either side.
  const actualStr = actual == null ? '' : String(actual).trim().toLowerCase();
  const expected = rule.value == null ? '' : String(rule.value).trim().toLowerCase();

  switch (rule.op) {
    case 'is':
    case 'equals':
      return actualStr === expected;
    case 'is_not':
    case 'notEquals':
      return actualStr !== expected;
    case 'contains':
      return actualStr.includes(expected);
    case 'at_least':
    case 'gte': {
      // Not met when either side is missing or not a number: "last name is at least Price" has no
      // answer, and counting it as met would start the automation for everybody.
      const a = toNumber(actual);
      const b = toNumber(rule.value);
      return a !== null && b !== null && a >= b;
    }
    default:
      return true; // unknown op — don't block.
  }
}
