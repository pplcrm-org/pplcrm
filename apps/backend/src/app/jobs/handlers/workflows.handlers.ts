import type { Kysely, RawBuilder, Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';
import {
  WORKFLOW_EXIT_CONDITIONS,
  WORKFLOW_SEND_CONDITIONS,
  calculateWorkingTimeMs,
  getPlanDef,
  parseDateArrivesConfig,
  planAllowsFeature,
  lapsedSupporterDays,
} from '@common';
import type { IAuthKeyPayload, WorkflowExitCondition, WorkflowMessageClass, WorkflowSendCondition } from '@common';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { logger } from '../../logger';
import { emitDomainEvent } from '../../lib/domain-events';
import { AUTOMATION_STEP_FAILED_MESSAGE, refusalText } from '../../lib/failure-text';
import { loadTenantTimeZone, localDayAndHourReader } from '../../lib/local-time';
import { automationEmailHash } from '../../lib/mail/automation-email-check';
import { cleanEmailDocument, tooComplexToSend } from '../../lib/mail/sanitize-util';
import { asksForGivingPage, automationSubject, renderAutomationParts } from '../../lib/mail/automation-render';
import { taskAssignedEmail } from '../../lib/mail/messages/staff';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { markNewsletterImagesSent } from '../../lib/newsletter-images';
import { notificationEnabled } from '../../lib/profile-preferences';
import { findUserToNotify } from '../../lib/tenant-members';
import { LOCK_TIMEOUT, runAgainAfterCollision } from '../../lib/run-again';
import { escapeHtml } from '../../lib/html-escape';
import { LONG_STATEMENT_TIMEOUT_MS, executeWithStatementTimeout } from '../../lib/statement-timeout';
import { SLA_SETTING_KEYS, type SlaPolicy, settingsMapFrom, slaPolicyFrom } from '../../lib/sla-policy';
import {
  AUTOMATION_PHONE_UNVERIFIED_MESSAGE,
  assertTenantSendingNotBlocked,
  hasOrganizationAddress,
  hasVerifiedSendingDomain,
  loadSendingTenant,
  needsPhoneVerification,
  remainingSendAllowance,
} from '../../modules/newsletters/send-guards';
import { newsletterPreflight } from '../../modules/newsletters/preflight.service';
import { personNotOptedOut } from '../../lib/email-opt-outs.repo';
import { unsubscribeUrlFor } from '../../modules/newsletters/unsubscribe-token';
import { donorPortalUrl } from '../../modules/donor-portal/portal-url';
import { PortalLinksRepo } from '../../modules/donor-portal/repositories/portal-links.repo';
import { resolveAutomationSendConsent } from '../../modules/workflows/automation-consent';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import { DAY_MS, HOUR_MS, scheduleNextRun } from '../../lib/jobs/reschedule';

/** How many people one run of the automation job takes, over all workspaces together. */
const ENROLLMENT_BATCH_SIZE = 500;

/** How long a person whose steps could not be run waits for the next attempt. */
const FAILED_ENROLLMENT_RETRY_MS = 15 * 60 * 1000;

/** The recipient must not be emailed (unsubscribed/suppressed/DNC). Recorded as a 'skipped'
 * run — not a failure — and the sequence advances past the step. */
class SkipStepError extends Error {}

/** The step cannot run until somebody changes the automation, the contact or the workspace. Its
 * message is written for them and shown on the automation page; see stepFailureText for the rest. */
class StepRefusedError extends Error {}

/** The tenant temporarily can't send (paused/suspended/payment hold/allowance exhausted).
 * The enrollment is deferred an hour WITHOUT advancing — the email is delayed, never lost. */
class RetryLaterError extends Error {}

/** The workspace itself can't send, whoever the recipient is. Everyone else in it who is due at an
 * email step is postponed together (see postponeDueEnrollments). */
class TenantSendingBlockedError extends RetryLaterError {}

/** The step's own content scores too low to send. The person waits at the step, as with
 * RetryLaterError, and the reason is recorded once so the automation's owner can see it. Once the
 * email is corrected, everyone waiting receives the corrected version. */
class ContentBlockedError extends RetryLaterError {}

/** What is known of one "Send email" step before anybody's step runs. */
interface EmailCheck {
  /** The reason the email must not be sent, or null when it may be. */
  problem: string | null;
  /** The step's cleaned HTML, or null when it is too complex to clean. */
  cleanedHtml: string | null;
}

/** The checks of one workflow's "Send email" steps, by content hash. */
type EmailChecks = ReadonlyMap<string, EmailCheck>;

/**
 * Checks and cleans every "Send email" step of a workflow that is switched on. Runs before the
 * enrollment's transaction opens, because a first check of new content can wait many seconds for the
 * AI review, and cleaning can take seconds too.
 */
async function checkWorkflowEmails(db: Kysely<Models>, tenantId: string, workflowId: string): Promise<EmailChecks> {
  const steps = await db
    .selectFrom('workflow_steps')
    .innerJoin('workflows', (join) =>
      join
        .onRef('workflows.id', '=', 'workflow_steps.workflow_id')
        .onRef('workflows.tenant_id', '=', 'workflow_steps.tenant_id'),
    )
    .select(['workflow_steps.subject', 'workflow_steps.html_content', 'workflow_steps.plain_text_content'])
    .where('workflow_steps.tenant_id', '=', tenantId)
    .where('workflow_steps.workflow_id', '=', workflowId)
    .where('workflow_steps.kind', '=', 'send_email')
    .where('workflows.status', '!=', 'paused')
    .execute();
  const checks = new Map<string, EmailCheck>();
  for (const step of steps) {
    checks.set(automationEmailHash(step), {
      problem: await newsletterPreflight.automationEmailProblem(db, tenantId, step),
      cleanedHtml: await cleanEmailDocument(step.html_content, { tenantId, from: 'job' }),
    });
  }
  return checks;
}

/** Records why an email is being held back, once per person, step and reason. */
async function recordContentBlockOnce(trx: Transaction<Models>, run: Parameters<typeof recordRun>[1]): Promise<void> {
  const existing = await trx
    .selectFrom('workflow_runs')
    .select('id')
    .where('tenant_id', '=', run.tenantId)
    .where('enrollment_id', '=', run.enrollmentId)
    .where('step_number', '=', run.stepNumber)
    .where('status', '=', 'failed')
    .where('error', '=', run.error)
    .limit(1)
    .executeTakeFirst();
  if (!existing) await recordRun(trx, run);
}

/** Enrollments postponed at a time, so that each statement stays short. */
const POSTPONE_CHUNK_SIZE = 5000;

/**
 * Postpones by one hour the due enrollments of a workspace that cannot go on: all of them when its plan
 * has no automations, or those whose current step is an email when it cannot send. Checking them one by
 * one takes several queries each and gives the same answer for all of them. With `emailStepsOnly`,
 * enrollments at any other step are left due: a tag or a task does not depend on the sending limit.
 */
async function postponeDueEnrollments(
  db: Kysely<Models>,
  tenantId: string,
  dueBy: Date,
  { emailStepsOnly }: { emailStepsOnly: boolean },
): Promise<number> {
  let postponed = 0;
  for (;;) {
    // Two statements on purpose. As one UPDATE with this query inside it, Postgres can rescan the
    // table for every row when its size estimates are out of date (minutes for 100,000 people).
    const due = await db
      .selectFrom('workflow_enrollments as e')
      .innerJoin('workflows as w', (join) =>
        join.onRef('w.id', '=', 'e.workflow_id').onRef('w.tenant_id', '=', 'e.tenant_id'),
      )
      .$if(emailStepsOnly, (qb) =>
        qb
          .innerJoin('workflow_steps as s', (join) =>
            join
              .onRef('s.workflow_id', '=', 'e.workflow_id')
              .onRef('s.tenant_id', '=', 'e.tenant_id')
              .onRef('s.step_number', '=', 'e.current_step_number'),
          )
          .where('s.kind', '=', 'send_email'),
      )
      .select('e.id')
      .where('e.tenant_id', '=', tenantId)
      .where('e.status', '=', 'active')
      .where('e.next_run_at', '<=', dueBy)
      .where('w.status', '!=', 'paused')
      .limit(POSTPONE_CHUNK_SIZE)
      .execute();
    if (due.length === 0) return postponed;
    const dueIds = due.map((row) => row.id);
    postponed += await db.transaction().execute(async (trx) => {
      // Locked in id order, as a save of the steps locks them, so the two cannot block each other.
      await trx
        .selectFrom('workflow_enrollments')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('id', 'in', dueIds)
        .orderBy('id')
        .forUpdate()
        .execute();
      const result = await trx
        .updateTable('workflow_enrollments')
        .set({ next_run_at: new Date(Date.now() + HOUR_MS), updated_at: new Date() })
        .where('tenant_id', '=', tenantId)
        .where('id', 'in', dueIds)
        // Checked again: another process may have moved or finished one since it was read.
        .where('status', '=', 'active')
        .where('next_run_at', '<=', dueBy)
        .executeTakeFirst();
      return Number(result.numUpdatedRows);
    });
    if (due.length < POSTPONE_CHUNK_SIZE) return postponed;
  }
}

/**
 * Whether a workspace's automations run now: its plan includes them, and it is not an unpaid
 * workspace in demo mode. A paying customer who has not yet removed the demo data is a real customer
 * whose automations must keep running — the same paid exemption the contact-mail guard applies
 * (REVIEW7 C3).
 */
function automationsRunFor(
  tenant: Pick<Selectable<Models['tenants']>, 'subscription_plan' | 'demo_mode_at'> | undefined,
): boolean {
  const paid = getPlanDef(tenant?.subscription_plan)?.purchasable === true;
  return planAllowsFeature(tenant?.subscription_plan, 'automations') && (paid || tenant?.demo_mode_at == null);
}

// Guard against a malformed sequence (e.g. an accidental cycle of zero-delay steps) monopolising
// a worker tick. A real sequence pauses at each `wait`, so this only ever bites pathological data.
const MAX_ACTIONS_PER_TICK = 50;
/** Savepoint each action step runs inside — see the step loop in handleProcessDripWorkflows. */
const STEP_SAVEPOINT = 'workflow_action_step';

// Spec §16 execution: process active enrollments whose next_run_at is due. A step's `kind`
// decides what happens — `wait` reschedules and pauses the sequence; every action kind executes
// immediately (chaining through consecutive actions in one tick) and writes a workflow_runs row
// so the list's RUNS 30D / LAST RUN and the editor's RECENT RUNS reflect reality. Paused
// automations are skipped: "Pausing stops new runs immediately — nothing queues while paused."
export async function handleProcessDripWorkflows(db: Kysely<Models>): Promise<void> {
  const now = new Date();
  // NOTE: unscoped by design — this is the cron scan that drains due enrollments for EVERY
  // tenant in one pass; each row carries the tenant_id that scopes all downstream work.
  // eslint-disable-next-line local/no-unscoped-db-query
  const pendingEnrollments = await db
    .selectFrom('workflow_enrollments')
    .select(['id', 'tenant_id', 'workflow_id'])
    .where('status', '=', 'active')
    .where('next_run_at', '<=', now)
    // The people in a paused automation stay due and use up no run. They go on in the first run after
    // the automation is switched on again.
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('workflows')
            .select('workflows.id')
            .whereRef('workflows.tenant_id', '=', 'workflow_enrollments.tenant_id')
            .whereRef('workflows.id', '=', 'workflow_enrollments.workflow_id')
            .where('workflows.status', '=', 'paused'),
        ),
      ),
    )
    // The workspaces take turns: first the person of each workspace who has been due longest, then the
    // second of each, and so on until the run is full. A workspace with few people due is served
    // completely, and the others share the places it leaves. Within a workspace: longest due first.
    .orderBy((eb) =>
      eb.fn
        .agg<string>('row_number')
        .over((window) => window.partitionBy('tenant_id').orderBy('next_run_at', 'asc').orderBy('id', 'asc')),
    )
    .orderBy('next_run_at', 'asc')
    .orderBy('id', 'asc')
    .limit(ENROLLMENT_BATCH_SIZE)
    .execute();

  // Plan gate, checked at processing time (once per tenant per tick): a tenant downgraded
  // below the 'automations' feature's minimum plan must not keep running the automations it
  // built while entitled. Ungated enrollments behave exactly like a paused workflow — nothing
  // sends, nothing advances, nothing is deleted — and resume cleanly on re-upgrade.
  //
  // Demo mode is deliberately checked on top of the STORED plan, the opposite of the tRPC
  // gate (which resolves demo as `DEMO_MODE_EFFECTIVE_PLAN` so the builder is fully usable):
  // processing an enrollment ends in outbound email, the seeded demo contacts are reserved
  // example.com addresses that can only bounce, and a paying workspace mid-demo is one
  // wizard step away from having those contacts removed. So demo workspaces defer here —
  // exactly like a plan miss — and their enrollments start running once the demo data is gone.
  const automationsAllowedByTenant = new Map<string, boolean>();
  const emailChecksByWorkflow = new Map<string, EmailChecks>();
  const blockedTenants = new Set<string>();
  /** Enrollments of this batch that postponeDueEnrollments already moved to a later run. */
  const postponedIds = new Set<string>();

  for (const enrollment of pendingEnrollments) {
    if (postponedIds.has(String(enrollment.id))) continue;
    try {
      const tenantId = String(enrollment.tenant_id);
      let automationsAllowed = automationsAllowedByTenant.get(tenantId);
      if (automationsAllowed === undefined) {
        const tenantRow = await db
          .selectFrom('tenants')
          .select(['subscription_plan', 'demo_mode_at'])
          .where('id', '=', tenantId)
          .executeTakeFirst();
        automationsAllowed = automationsRunFor(tenantRow);
        automationsAllowedByTenant.set(tenantId, automationsAllowed);
        if (!automationsAllowed) {
          const postponed = await postponeDueEnrollments(db, tenantId, now, { emailStepsOnly: false });
          logger.info(
            {
              tenantId,
              postponed,
              plan: tenantRow?.subscription_plan ?? null,
              demoMode: tenantRow?.demo_mode_at != null,
            },
            '[plan-gate] Tenant plan does not include automations (or workspace is in demo mode) — drip enrollments deferred, not run',
          );
        }
      }
      if (!automationsAllowed) continue;

      const workflowKey = `${tenantId}:${enrollment.workflow_id}`;
      let emailChecks = emailChecksByWorkflow.get(workflowKey);
      if (!emailChecks) {
        emailChecks = await checkWorkflowEmails(db, tenantId, String(enrollment.workflow_id));
        emailChecksByWorkflow.set(workflowKey, emailChecks);
      }

      let sendingBlocked = false;
      const runDueSteps = (willRunAgain: (err: unknown) => boolean) =>
        db.transaction().execute(async (trx) => {
          // Before the enrollment, in the order replaceSteps takes its locks. A save of the steps
          // renumbers them and moves the enrollments; this job must run entirely before or after it.
          const workflow = await trx
            .selectFrom('workflows')
            .select(['id', 'name', 'status', 'createdby_id', 'exit_conditions', 'message_class'])
            .where('tenant_id', '=', enrollment.tenant_id)
            .where('id', '=', enrollment.workflow_id)
            .forShare()
            .executeTakeFirst();

          const lockedEnrollment = await trx
            .selectFrom('workflow_enrollments')
            .selectAll()
            .where('tenant_id', '=', enrollment.tenant_id)
            .where('id', '=', enrollment.id)
            .where('status', '=', 'active')
            .where('next_run_at', '<=', now)
            .forUpdate()
            .skipLocked()
            .executeTakeFirst();

          if (!lockedEnrollment) return;

          // Workflow gone, or paused since the batch was read → do not run. It resumes cleanly when un-paused.
          if (!workflow) {
            await completeEnrollment(trx, lockedEnrollment.tenant_id, lockedEnrollment.id);
            return;
          }
          if (workflow.status === 'paused') return;

          const person = await trx
            .selectFrom('persons')
            .select(['id', 'email', 'first_name', 'last_name', 'mobile', 'home_phone'])
            .where('tenant_id', '=', lockedEnrollment.tenant_id)
            .where('id', '=', lockedEnrollment.person_id)
            .executeTakeFirst();

          // Sequence-level goals: the moment one is met the enrollment ends — a supporter who
          // already donated must not get the rest of the ask sequence.
          const exitReason = await findMetExitCondition(trx, {
            tenantId: lockedEnrollment.tenant_id,
            enrollmentId: lockedEnrollment.id,
            personId: lockedEnrollment.person_id,
            enrolledAt: new Date(lockedEnrollment.enrolled_at),
            exitConditions: workflow.exit_conditions,
          });
          if (exitReason) {
            await recordRun(trx, {
              tenantId: lockedEnrollment.tenant_id,
              workflowId: lockedEnrollment.workflow_id,
              enrollmentId: lockedEnrollment.id,
              personId: lockedEnrollment.person_id,
              stepNumber: null,
              stepKind: 'exit',
              status: 'success',
              error: exitReason,
            });
            await trx
              .updateTable('workflow_enrollments')
              .set({ status: 'exited', next_run_at: null, updated_at: new Date() })
              .where('tenant_id', '=', lockedEnrollment.tenant_id)
              .where('id', '=', lockedEnrollment.id)
              .execute();
            return;
          }

          const actorId = workflow.createdby_id ? String(workflow.createdby_id) : null;
          let currentStepNumber = lockedEnrollment.current_step_number;

          for (let i = 0; i < MAX_ACTIONS_PER_TICK; i++) {
            const step = await trx
              .selectFrom('workflow_steps')
              .selectAll()
              .where('tenant_id', '=', lockedEnrollment.tenant_id)
              .where('workflow_id', '=', lockedEnrollment.workflow_id)
              .where('step_number', '=', currentStepNumber)
              .executeTakeFirst();

            if (!step) {
              await completeEnrollment(trx, lockedEnrollment.tenant_id, lockedEnrollment.id);
              return;
            }

            const nextStep = await trx
              .selectFrom('workflow_steps')
              .select(['step_number'])
              .where('tenant_id', '=', lockedEnrollment.tenant_id)
              .where('workflow_id', '=', lockedEnrollment.workflow_id)
              .where('step_number', '>', currentStepNumber)
              .orderBy('step_number', 'asc')
              .limit(1)
              .executeTakeFirst();

            // `wait`: schedule the delay, advance past the wait, and stop for this tick.
            if (step.kind === 'wait') {
              const delayMs =
                step.delay_unit === 'hours' ? step.delay_days * 60 * 60 * 1000 : step.delay_days * 24 * 60 * 60 * 1000;
              if (nextStep) {
                await trx
                  .updateTable('workflow_enrollments')
                  .set({
                    current_step_number: nextStep.step_number,
                    next_run_at: new Date(Date.now() + delayMs),
                    updated_at: new Date(),
                  })
                  .where('tenant_id', '=', lockedEnrollment.tenant_id)
                  .where('id', '=', lockedEnrollment.id)
                  .execute();
              } else {
                await completeEnrollment(trx, lockedEnrollment.tenant_id, lockedEnrollment.id);
              }
              return;
            }

            // Action step: execute, record the run (success, skipped, or failed), then advance.
            // send_email records its own run first (the delivery job carries the run id for
            // engagement stamping); every other kind is recorded here after executing.
            //
            // The step runs inside a savepoint. A SQL error in a step (a foreign-key violation, say)
            // aborts the whole Postgres transaction; without the savepoint the failed-run insert
            // below would itself fail, the transaction would roll back, and the enrollment would
            // stay due forever with nothing recorded. Rolling back to the savepoint undoes only the
            // step's own writes and leaves the transaction usable.
            await sql`SAVEPOINT ${sql.raw(STEP_SAVEPOINT)}`.execute(trx);
            try {
              const outcome = await executeActionStep(trx, {
                tenantId: lockedEnrollment.tenant_id,
                workflowId: lockedEnrollment.workflow_id,
                workflowName: workflow.name,
                enrollmentId: lockedEnrollment.id,
                actorId,
                person: person ?? null,
                step,
                messageClass: workflow.message_class,
                emailChecks,
              });
              if (!outcome.runRecorded) {
                await recordRun(trx, {
                  tenantId: lockedEnrollment.tenant_id,
                  workflowId: lockedEnrollment.workflow_id,
                  enrollmentId: lockedEnrollment.id,
                  personId: lockedEnrollment.person_id,
                  stepNumber: step.step_number,
                  stepKind: step.kind,
                  status: 'success',
                  error: null,
                });
              }
              await sql`RELEASE SAVEPOINT ${sql.raw(STEP_SAVEPOINT)}`.execute(trx);
            } catch (err) {
              // Undo whatever the step wrote (and clear an aborted-transaction state) before
              // recording the outcome; a skipped or deferred step must leave nothing behind either.
              await sql`ROLLBACK TO SAVEPOINT ${sql.raw(STEP_SAVEPOINT)}`.execute(trx);
              await sql`RELEASE SAVEPOINT ${sql.raw(STEP_SAVEPOINT)}`.execute(trx);
              // Cancelled by the database because of other work on this person, such as a merge. Nothing
              // is wrong with the step: undo this transaction and run it again. After the last run the step
              // is recorded as failed, below, so that it cannot hold the person up for ever.
              if (willRunAgain(err)) throw err;
              // Tenant-level sending block: defer the whole enrollment an hour without advancing
              // or recording a run — a welcome email during a payment hold is late, not lost.
              if (err instanceof RetryLaterError) {
                sendingBlocked = err instanceof TenantSendingBlockedError;
                if (err instanceof ContentBlockedError) {
                  await recordContentBlockOnce(trx, {
                    tenantId: lockedEnrollment.tenant_id,
                    workflowId: lockedEnrollment.workflow_id,
                    enrollmentId: lockedEnrollment.id,
                    personId: lockedEnrollment.person_id,
                    stepNumber: step.step_number,
                    stepKind: step.kind,
                    status: 'failed',
                    error: err.message,
                  });
                }
                await trx
                  .updateTable('workflow_enrollments')
                  .set({ next_run_at: new Date(Date.now() + HOUR_MS), updated_at: new Date() })
                  .where('tenant_id', '=', lockedEnrollment.tenant_id)
                  .where('id', '=', lockedEnrollment.id)
                  .execute();
                logger.info(
                  { workflowId: lockedEnrollment.workflow_id, reason: err.message },
                  'Automation send deferred — sending blocked, allowance exhausted, or email content not sendable',
                );
                return;
              }
              await recordRun(trx, {
                tenantId: lockedEnrollment.tenant_id,
                workflowId: lockedEnrollment.workflow_id,
                enrollmentId: lockedEnrollment.id,
                personId: lockedEnrollment.person_id,
                stepNumber: step.step_number,
                stepKind: step.kind,
                status: err instanceof SkipStepError ? 'skipped' : 'failed',
                error: stepFailureText(err),
              });
              if (!(err instanceof SkipStepError)) {
                logger.error({ err }, `Workflow ${lockedEnrollment.workflow_id} step ${step.step_number} failed`);
              }
              // Narrate-and-continue: the failing/skipped step is recorded; the sequence advances
              // so one bad step doesn't wedge the enrollment forever (spec §16).
            }

            if (!nextStep) {
              await completeEnrollment(trx, lockedEnrollment.tenant_id, lockedEnrollment.id);
              return;
            }
            currentStepNumber = nextStep.step_number;
            await trx
              .updateTable('workflow_enrollments')
              .set({ current_step_number: currentStepNumber, next_run_at: new Date(), updated_at: new Date() })
              .where('tenant_id', '=', lockedEnrollment.tenant_id)
              .where('id', '=', lockedEnrollment.id)
              .execute();
          }
        });
      // A run that is undone has queued and recorded nothing: every step writes through the transaction.
      await runAgainAfterCollision(runDueSteps, { also: [LOCK_TIMEOUT] });

      // Once per workspace and run. Runs after the commit, so that it holds no lock while it works.
      if (sendingBlocked && !blockedTenants.has(tenantId)) {
        blockedTenants.add(tenantId);
        const postponed = await postponeDueEnrollments(db, tenantId, now, { emailStepsOnly: true });
        const inBatch = pendingEnrollments.filter((e) => String(e.tenant_id) === tenantId).map((e) => String(e.id));
        const notDue = await db
          .selectFrom('workflow_enrollments')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .where('id', 'in', inBatch)
          .where('next_run_at', '>', now)
          .execute();
        for (const row of notDue) postponedIds.add(String(row.id));
        logger.info(
          { tenantId, postponed },
          'Workspace cannot send right now — all its due automation emails postponed',
        );
      }
    } catch (err) {
      logger.error({ err }, `Failed to process workflow enrollment ${enrollment.id}`);
      // Left due, the people who fail would be the first of their workspace in every run, and would keep
      // the others of that workspace from ever being reached.
      try {
        await db
          .updateTable('workflow_enrollments')
          .set({ next_run_at: new Date(Date.now() + FAILED_ENROLLMENT_RETRY_MS), updated_at: new Date() })
          .where('tenant_id', '=', enrollment.tenant_id)
          .where('id', '=', enrollment.id)
          .where('status', '=', 'active')
          .where('next_run_at', '<=', now)
          .execute();
      } catch (postponeErr) {
        logger.error({ err: postponeErr }, `Could not postpone workflow enrollment ${enrollment.id}`);
      }
    }
  }

  // A full batch means there is likely more work waiting — requeue immediately.
  const delayMs = pendingEnrollments.length === ENROLLMENT_BATCH_SIZE ? 0 : CRON_JOBS.process_drip_workflows;
  await scheduleNextRun(db, 'process_drip_workflows', delayMs);
}

const MAX_LAPSED_ENROLLMENTS_PER_RUN = 500;
/** How many quiet people are read at a time while their conditions are checked. */
const LAPSED_SCAN_PAGE_SIZE = 500;

/**
 * Whether the person in `persons` did something for the campaign after `cutoff`, other than reading its
 * email. A door where nobody answered is something the campaign did, so only a talk counts.
 */
function activeSince(tenantId: string, cutoff: Date): RawBuilder<boolean> {
  return sql<boolean>`(
    EXISTS (SELECT 1 FROM donations AS d
      WHERE d.tenant_id = ${tenantId} AND d.person_id = persons.id
        AND d.status = 'succeeded' AND d.created_at > ${cutoff})
    OR EXISTS (SELECT 1 FROM event_registrations AS er
      JOIN events AS ev ON ev.id = er.event_id AND ev.tenant_id = er.tenant_id
      WHERE er.tenant_id = ${tenantId} AND er.person_id = persons.id
        AND (er.status = 'attended' AND ev.start_time > ${cutoff}
          OR er.status IN ('registered', 'attended') AND er.created_at > ${cutoff}))
    OR EXISTS (SELECT 1 FROM volunteer_shifts AS vs
      JOIN volunteer_events AS ve ON ve.id = vs.event_id AND ve.tenant_id = vs.tenant_id
      WHERE vs.tenant_id = ${tenantId} AND vs.person_id = persons.id
        AND (vs.status = 'attended' AND ve.start_time > ${cutoff}
          OR vs.status IN ('signed_up', 'attended') AND vs.created_at > ${cutoff}))
    OR EXISTS (SELECT 1 FROM canvass_shifts AS cs
      WHERE cs.tenant_id = ${tenantId} AND cs.volunteer_person_id = persons.id AND cs.last_activity_at > ${cutoff})
    OR EXISTS (SELECT 1 FROM form_submissions AS fs
      WHERE fs.tenant_id = ${tenantId} AND fs.person_id = persons.id AND fs.created_at > ${cutoff})
    OR EXISTS (SELECT 1 FROM turf_knocks AS k
      WHERE k.tenant_id = ${tenantId} AND k.person_id = persons.id
        AND k.outcome = 'conversation' AND k.knocked_at > ${cutoff})
  )`;
}

/**
 * Daily scan behind the `supporter_lapsed` trigger ("Supporter goes quiet"). For each active
 * workflow on that trigger, find subscribed people whose consent predates the workflow's
 * inactivity window (trigger_event_id, days; default 90) and who have no opens/clicks inside
 * it, then enroll those who meet the workflow's conditions, in that workflow only. Going through
 * `triggerWorkflow` instead would enroll them in every other workflow on this trigger too, without
 * the re-enrollment check below, which looks at the scanned workflow.
 *
 * Re-enrollment hygiene: `enrollPerson` only blocks people with an ACTIVE enrollment, so a
 * completed win-back sequence would otherwise re-enroll the same person every day. Anyone
 * enrolled in this workflow within the last 2×N days is excluded — a person gets at most one
 * win-back per two windows. People who fail the conditions leave no such record, so the scan reads
 * past them in id order instead of stopping at a fixed number of candidates. First activation on a
 * big stale list is capped at 500 enrollments per workflow per day (the sends are additionally
 * metered by the tenant's caps).
 *
 * So does a gift, an event they registered for or attended, a volunteer shift, a canvassing outing, a
 * form they sent in and a talk at their door: see `activeSince`.
 *
 * An open or click of an automation email counts as activity too. Those are stored on workflow_runs,
 * which is kept for 90 days, so a longer window sees only the last 90 days of them.
 */
export async function handleDetectLapsedSupporters(db: Kysely<Models>): Promise<void> {
  const now = new Date();
  // NOTE: unscoped by design — the daily cron enumerates every tenant's active supporter_lapsed
  // workflows in one pass; each row carries the tenant_id that scopes all downstream work.
  // eslint-disable-next-line local/no-unscoped-db-query
  const lapsedWorkflows = await db
    .selectFrom('workflows')
    .select(['id', 'tenant_id', 'trigger_event_id', 'conditions', 'conditions_campaign_id'])
    .where('trigger_type', '=', 'supporter_lapsed')
    .where('status', '=', 'active')
    .execute();

  if (lapsedWorkflows.length > 0) {
    const { WorkflowsController } = await import('../../modules/workflows/controller');
    const controller = new WorkflowsController();

    for (const wf of lapsedWorkflows) {
      const tenantId = String(wf.tenant_id);
      const workflowId = String(wf.id);
      const days = lapsedSupporterDays(wf.trigger_event_id);
      const cutoff = new Date(now.getTime() - days * DAY_MS);
      const dedupeCutoff = new Date(now.getTime() - 2 * days * DAY_MS);

      try {
        const tenant = await db
          .selectFrom('tenants')
          .select(['admin_id', 'subscription_plan', 'demo_mode_at'])
          .where('id', '=', tenantId)
          .executeTakeFirst();
        if (!tenant?.admin_id) {
          logger.warn({ workflowId, tenantId }, '[supporter-lapsed] Skipped: the workspace has no admin_id');
          continue;
        }
        // Somebody enrolled now would wait until the workspace upgrades, and may no longer be quiet by then.
        if (!automationsRunFor(tenant)) continue;
        const actorId = String(tenant.admin_id);
        // Without a step nobody can be enrolled, so do not read the whole audience to find that out.
        const firstStep = await db
          .selectFrom('workflow_steps')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .where('workflow_id', '=', workflowId)
          .limit(1)
          .executeTakeFirst();
        if (!firstStep) continue;

        const candidatesQuery = db
          .selectFrom('persons')
          .selectAll('persons')
          .where('persons.tenant_id', '=', tenantId)
          .where('persons.email', 'is not', null)
          .where('persons.email', '!=', '')
          // An organization-wide unsubscribe overrides every subscription.
          .where(personNotOptedOut())
          // Subscribed long enough ago that "quiet since then" is meaningful.
          .where(({ exists, selectFrom }) =>
            exists(
              selectFrom('campaign_subscriptions')
                .select('campaign_subscriptions.id')
                .where('campaign_subscriptions.tenant_id', '=', tenantId)
                .where('campaign_subscriptions.status', '=', 'subscribed')
                .where('campaign_subscriptions.consent_at', '<', cutoff)
                .whereRef('campaign_subscriptions.person_id', '=', 'persons.id'),
            ),
          )
          // No engagement inside the window — rollups first, then any un-pruned raw events.
          .where(({ not, exists, selectFrom }) =>
            not(
              exists(
                selectFrom('person_newsletter_engagements')
                  .select('person_newsletter_engagements.email')
                  .where('person_newsletter_engagements.tenant_id', '=', tenantId)
                  .whereRef('person_newsletter_engagements.email', '=', 'persons.email')
                  .where((inner) =>
                    inner.or([
                      inner('person_newsletter_engagements.last_opened_at', '>', cutoff),
                      inner('person_newsletter_engagements.last_clicked_at', '>', cutoff),
                    ]),
                  ),
              ),
            ),
          )
          .where(({ not, exists, selectFrom }) =>
            not(
              exists(
                selectFrom('newsletter_events')
                  .select('newsletter_events.id')
                  .where('newsletter_events.tenant_id', '=', tenantId)
                  .whereRef('newsletter_events.email', '=', 'persons.email')
                  .where('newsletter_events.event_type', 'in', ['open', 'click'])
                  .where('newsletter_events.timestamp', '>', cutoff),
              ),
            ),
          )
          // Somebody who gave, came, volunteered or answered a form has not gone quiet, whatever they read.
          .where(sql<boolean>`NOT ${activeSince(tenantId, cutoff)}`)
          // Not enrolled in this workflow within the last two windows (any status).
          .where(({ not, exists, selectFrom }) =>
            not(
              exists(
                selectFrom('workflow_enrollments')
                  .select('workflow_enrollments.id')
                  .where('workflow_enrollments.tenant_id', '=', tenantId)
                  .where('workflow_enrollments.workflow_id', '=', workflowId)
                  .whereRef('workflow_enrollments.person_id', '=', 'persons.id')
                  .where('workflow_enrollments.created_at', '>', dedupeCutoff),
              ),
            ),
          )
          .orderBy('persons.id')
          .limit(LAPSED_SCAN_PAGE_SIZE);

        // Read once and not joined above: workflow_runs has no index on the person.
        const readers = await executeWithStatementTimeout(
          db,
          LONG_STATEMENT_TIMEOUT_MS,
          db
            .selectFrom('workflow_runs')
            .select('person_id')
            .distinct()
            .where('tenant_id', '=', tenantId)
            .where('person_id', 'is not', null)
            .where((eb) => eb.or([eb('opened_at', '>', cutoff), eb('clicked_at', '>', cutoff)])),
        );
        const readerIds = new Set(readers.map((row) => String(row.person_id)));

        let enrolled = 0;
        let lastPersonId = '0';
        let morePages = true;
        while (morePages && enrolled < MAX_LAPSED_ENROLLMENTS_PER_RUN) {
          const candidates = await executeWithStatementTimeout(
            db,
            LONG_STATEMENT_TIMEOUT_MS,
            candidatesQuery.where('persons.id', '>', lastPersonId),
          );
          morePages = candidates.length === LAPSED_SCAN_PAGE_SIZE;
          const meeting = await controller.whoMeetsConditions(tenantId, candidates, wf, db);
          for (const candidate of candidates) {
            if (enrolled >= MAX_LAPSED_ENROLLMENTS_PER_RUN) break;
            lastPersonId = String(candidate.id);
            if (readerIds.has(lastPersonId) || !meeting.has(lastPersonId)) continue;
            // Each enrollment gets its own transaction, unless the caller is already inside one.
            const trx = db.isTransaction ? db : undefined;
            if (await controller.enrollIfConditionsMet(tenantId, candidate, wf, actorId, trx)) enrolled += 1;
          }
        }
        if (enrolled > 0) {
          logger.info({ workflowId, tenantId, enrolled, days }, '[supporter-lapsed] Enrolled quiet supporters');
        }
      } catch (err) {
        logger.error({ err, workflowId }, '[supporter-lapsed] Failed to scan workflow');
      }
    }
  }

  await scheduleNextRun(db, 'detect_lapsed_supporters', CRON_JOBS.detect_lapsed_supporters);
}

/** How many list members are read at a time while they are enrolled. */
const DATE_ARRIVES_PAGE_SIZE = 500;
const DATE_ARRIVES_GRACE_DAYS = 2;
const DATE_ARRIVES_DEDUPE_DAYS = 7;
/** The hour of the workspace's day from which people are enrolled, so that no email goes out at night. */
const DATE_ARRIVES_START_HOUR = 8;

/**
 * Hourly scan behind the `date_arrives` trigger ("A campaign date arrives"). Each active
 * workflow stores a DateArrivesConfigObj JSON blob in trigger_event_id: fire `days_before`
 * days before `campaign_id`'s end date, enrolling every current member of `list_id` (people
 * lists only — enrollments are person rows). The end date is re-read at every run, so moving
 * the campaign's date moves the firing day with no workflow edit.
 *
 * Days are those of the workspace's own time zone, and nobody is enrolled before
 * DATE_ARRIVES_START_HOUR. A workflow fires on its target day OR up to
 * DATE_ARRIVES_GRACE_DAYS after it — a worker outage on election-day-minus-14 must not
 * silently skip the countdown send — but never once the end date itself is over: nobody should
 * get "today is election day" the day after. Anyone enrolled in this workflow within the last
 * DATE_ARRIVES_DEDUPE_DAYS is passed over, and each enrollment carries a key made of the end date, the
 * number of days and the person, so neither the grace window nor a repeated run enrolls a person twice.
 *
 * One run goes through the whole list, a page at a time, and enrolls into the scanned workflow
 * only. Going through `triggerWorkflow` instead would enroll the person in every other workflow
 * with the same settings too, without the check above, which looks at the scanned workflow.
 */
export async function handleDetectDateArrivals(db: Kysely<Models>): Promise<void> {
  const now = new Date();
  // NOTE: unscoped by design — the cron enumerates every tenant's active date_arrives
  // workflows in one pass; each row carries the tenant_id that scopes all downstream work.
  // eslint-disable-next-line local/no-unscoped-db-query
  const dateWorkflows = await db
    .selectFrom('workflows')
    .select(['id', 'tenant_id', 'trigger_event_id', 'conditions', 'conditions_campaign_id'])
    .where('trigger_type', '=', 'date_arrives')
    .where('status', '=', 'active')
    .execute();

  if (dateWorkflows.length > 0) {
    const { WorkflowsController } = await import('../../modules/workflows/controller');
    const { ListsController } = await import('../../modules/lists/controller');
    const workflowsCtrl = new WorkflowsController();
    const listsCtrl = new ListsController();

    for (const wf of dateWorkflows) {
      const tenantId = String(wf.tenant_id);
      const workflowId = String(wf.id);
      try {
        const config = parseDateArrivesConfig(wf.trigger_event_id);
        if (!config) {
          logger.warn({ workflowId, tenantId }, '[date-arrives] Active workflow has no valid config; skipping');
          continue;
        }

        const campaign = await db
          .selectFrom('campaigns')
          // As text: the driver turns a `date` column into a Date object at local midnight.
          .select(['status', sql<string | null>`enddate::text`.as('enddate')])
          .where('tenant_id', '=', tenantId)
          .where('id', '=', config.campaign_id)
          .executeTakeFirst();
        if (!campaign || campaign.status === 'archived' || !campaign.enddate) continue;
        // Both days are written as midnight UTC, so that they can be subtracted.
        const endMs = Date.parse(`${campaign.enddate}T00:00:00Z`);
        if (Number.isNaN(endMs)) {
          logger.warn(
            { workflowId, tenantId, enddate: campaign.enddate },
            '[date-arrives] The end date of the campaign cannot be read; skipping',
          );
          continue;
        }
        const local = localDayAndHourReader(await loadTenantTimeZone(db, tenantId))(now);
        if (local.hour < DATE_ARRIVES_START_HOUR) continue;
        const todayMs = Date.parse(`${local.day}T00:00:00Z`);
        if (todayMs > endMs) continue;
        const daysPastTarget = Math.floor((todayMs - (endMs - config.days_before * DAY_MS)) / DAY_MS);
        if (daysPastTarget < 0 || daysPastTarget > DATE_ARRIVES_GRACE_DAYS) continue;

        // getCurrentMembers and the enrollments need an acting user; the tenant admin is the same
        // actor triggerWorkflow uses.
        const tenantRow = await db
          .selectFrom('tenants')
          .select(['admin_id', 'subscription_plan', 'demo_mode_at'])
          .where('id', '=', tenantId)
          .executeTakeFirst();
        if (!tenantRow?.admin_id) {
          logger.warn({ workflowId, tenantId }, '[date-arrives] Tenant has no admin user; skipping');
          continue;
        }
        // An enrollment made now would wait until the workspace upgrades, and then send its countdown
        // emails long after the date.
        if (!automationsRunFor(tenantRow)) continue;
        const actorId = String(tenantRow.admin_id);
        const auth = { tenant_id: tenantId, user_id: actorId, session_id: '' } as IAuthKeyPayload;

        const members = await listsCtrl.getCurrentMembers(auth, config.list_id);
        if (members.object !== 'people') {
          logger.warn({ workflowId, tenantId }, '[date-arrives] Configured list is a household list; skipping');
          continue;
        }

        const dedupeCutoff = new Date(now.getTime() - DATE_ARRIVES_DEDUPE_DAYS * DAY_MS);
        // Each enrollment gets its own transaction, unless the caller is already inside one.
        const trx = db.isTransaction ? db : undefined;
        let enrolled = 0;
        for (let start = 0; start < members.ids.length; start += DATE_ARRIVES_PAGE_SIZE) {
          // Asked again for every page: a long list takes minutes, and pausing must stop new runs.
          if (!(await canEnrollInto(db, tenantId, workflowId))) break;
          const pageIds = members.ids.slice(start, start + DATE_ARRIVES_PAGE_SIZE);
          const recent = await db
            .selectFrom('workflow_enrollments')
            .select(['person_id'])
            .where('tenant_id', '=', tenantId)
            .where('workflow_id', '=', workflowId)
            .where('person_id', 'in', pageIds)
            .where('created_at', '>', dedupeCutoff)
            .execute();
          const recentIds = new Set(recent.map((r) => String(r.person_id)));
          // The usual case in all runs of a day but the first.
          if (pageIds.every((id) => recentIds.has(String(id)))) continue;
          const people = await db
            .selectFrom('persons')
            .selectAll()
            .where('tenant_id', '=', tenantId)
            .where('id', 'in', pageIds)
            .execute();
          const meeting = await workflowsCtrl.whoMeetsConditions(tenantId, people, wf, db);
          for (const person of people) {
            if (recentIds.has(String(person.id)) || !meeting.has(String(person.id))) continue;
            const triggerKey = ['date', campaign.enddate, config.days_before, String(person.id)].join(':');
            try {
              if (await workflowsCtrl.enrollIfConditionsMet(tenantId, person, wf, actorId, trx, triggerKey)) {
                enrolled += 1;
              }
            } catch (err) {
              // The next hourly scan tries this person again.
              logger.warn({ err, workflowId, personId: String(person.id) }, '[date-arrives] Could not enroll a person');
            }
          }
        }
        if (enrolled > 0) {
          logger.info({ workflowId, tenantId, enrolled, daysPastTarget }, '[date-arrives] Enrolled list members');
        }
      } catch (err) {
        logger.error({ err, workflowId }, '[date-arrives] Failed to scan workflow');
      }
    }
  }

  await scheduleNextRun(db, 'detect_date_arrivals', CRON_JOBS.detect_date_arrivals);
}

/** Whether a workflow is still switched on and has a step, so that people can be enrolled in it. */
async function canEnrollInto(db: Kysely<Models>, tenantId: string, workflowId: string): Promise<boolean> {
  const row = await db
    .selectFrom('workflows')
    .innerJoin('workflow_steps', (join) =>
      join
        .onRef('workflow_steps.workflow_id', '=', 'workflows.id')
        .onRef('workflow_steps.tenant_id', '=', 'workflows.tenant_id'),
    )
    .select('workflows.id')
    .where('workflows.tenant_id', '=', tenantId)
    .where('workflows.id', '=', workflowId)
    .where('workflows.status', '=', 'active')
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** Self-rescheduling hourly scan behind the `task_sla_breach` trigger ("Task breaches SLA"). */
export async function handleDetectTaskSlaBreaches(db: Kysely<Models>): Promise<void> {
  await detectTaskSlaBreaches(db);

  await scheduleNextRun(db, 'detect_task_sla_breaches', CRON_JOBS.detect_task_sla_breaches);
}

const TASK_SLA_SCAN_CHUNK_SIZE = 500;

/**
 * How long after enrolling a person through the `task_sla_breach` trigger that trigger refuses to
 * enroll the same person again. Second layer of the loop damping described on
 * `detectTaskSlaBreaches`: even if a marked task slips through (an automation that creates tasks
 * some other way, a task marked before this column existed), a person can be pulled into a
 * breach automation at most once a week.
 */
const TASK_SLA_REENROLLMENT_COOLDOWN_DAYS = 7;

/**
 * Hourly scan behind the `task_sla_breach` trigger (spec §4 → §16). For every open task not
 * yet marked breached, compute its working-hours age against the tenant's SLA target
 * (`sla.tasks_hours` + working days/hours — the same math as the sidebar badge's
 * countSlaBreaches). The first time a task crosses the target it is stamped
 * `sla_breached_at` (the once-only marker — later ticks skip stamped tasks), then the
 * task's linked person is enrolled through the normal trigger path (conditions respected).
 * Tasks with no linked person are stamped but skip enrollment: automations enroll persons.
 *
 * Two things stop a `task_sla_breach` automation that contains a `create_task` step from feeding
 * itself (breach → enroll → the automation creates another task for the same person → that task
 * breaches → enroll again → …, with no end):
 *   1. Tasks carrying `created_by_workflow_id` were made by an automation and are never scanned.
 *   2. A person enrolled through this trigger within the last
 *      TASK_SLA_REENROLLMENT_COOLDOWN_DAYS days is not enrolled again. Enrollment on its own only
 *      blocks a person with a CURRENTLY ACTIVE enrollment, so a completed sequence would happily
 *      restart. This mirrors the two-window cooldown the `supporter_lapsed` scan already applies.
 *
 * Keyset-paginated by task id (ascending `WHERE id > cursor`, not OFFSET) in chunks of
 * TASK_SLA_SCAN_CHUNK_SIZE, looping until a chunk comes back short — an unbounded, un-stamped
 * open-task backlog across every tenant must never be loaded into memory in one query. Each
 * chunk is grouped by tenant and scanned inside its own try/catch (same as before pagination),
 * so one tenant's failure only drops that slice of that chunk — it never kills the rest of the
 * chunk, later chunks, or other tenants' scans.
 */
export async function detectTaskSlaBreaches(db: Kysely<Models>): Promise<void> {
  const now = new Date();
  const { WorkflowsController } = await import('../../modules/workflows/controller');
  const controller = new WorkflowsController();
  const slaConfigByTenant = new Map<string, Awaited<ReturnType<typeof loadTaskSlaConfig>>>();

  let cursor: string | null = null;
  for (;;) {
    let chunkQuery = db
      .selectFrom('tasks')
      .select(['id', 'tenant_id', 'created_at', 'person_id'])
      .where('status', 'not in', ['done', 'archived'])
      .where('sla_breached_at', 'is', null)
      // A task an automation created is not a task anyone is late on — and scanning it is how a
      // `task_sla_breach` automation with a `create_task` step re-triggers itself endlessly.
      .where('created_by_workflow_id', 'is', null)
      .orderBy('id', 'asc')
      .limit(TASK_SLA_SCAN_CHUNK_SIZE);
    if (cursor !== null) {
      chunkQuery = chunkQuery.where('id', '>', cursor);
    }
    const chunk = await chunkQuery.execute();
    if (chunk.length === 0) break;
    const lastTask = chunk.at(-1);
    // Unreachable: the length check above guarantees an element; satisfies noUncheckedIndexedAccess.
    if (!lastTask) break;
    cursor = String(lastTask.id);

    const byTenant = new Map<string, typeof chunk>();
    for (const task of chunk) {
      const tenantId = String(task.tenant_id);
      const list = byTenant.get(tenantId) ?? [];
      list.push(task);
      byTenant.set(tenantId, list);
    }

    for (const [tenantId, tasks] of byTenant.entries()) {
      try {
        let config = slaConfigByTenant.get(tenantId);
        if (!config) {
          config = await loadTaskSlaConfig(db, tenantId);
          slaConfigByTenant.set(tenantId, config);
        }
        const slaMs = config.taskSlaHours * HOUR_MS;

        for (const task of tasks) {
          const workingMs = calculateWorkingTimeMs(
            new Date(task.created_at),
            now,
            config.workingDays,
            config.workingHoursStart,
            config.workingHoursEnd,
            config.timeZone,
          );
          if (workingMs <= slaMs) continue;

          // Stamp before enrolling: even if enrollment fails, the trigger fires at most once
          // per task. The `is null` guard makes concurrent ticks race-safe — only the tick
          // that flips the marker proceeds to enroll.
          const stamped = await db
            .updateTable('tasks')
            .set({ sla_breached_at: now })
            .where('tenant_id', '=', tenantId)
            .where('id', '=', String(task.id))
            .where('sla_breached_at', 'is', null)
            .returning('id')
            .executeTakeFirst();
          if (!stamped) continue;

          if (!task.person_id) {
            logger.info(
              { tenantId, taskId: String(task.id) },
              '[task-sla] Task breached SLA but has no linked person — skipping automation enrollment',
            );
            continue;
          }

          // Re-enrollment cooldown. Enrollment only refuses a person who is CURRENTLY enrolled,
          // so once a breach sequence completes the same person can be pulled straight back in.
          // Anyone enrolled through this trigger inside the cooldown window is left alone.
          const personId = String(task.person_id);
          const cooldownCutoff = new Date(now.getTime() - TASK_SLA_REENROLLMENT_COOLDOWN_DAYS * DAY_MS);
          const recentEnrollment = await db
            .selectFrom('workflow_enrollments')
            .select('workflow_enrollments.id')
            .where('workflow_enrollments.tenant_id', '=', tenantId)
            .where('workflow_enrollments.person_id', '=', personId)
            .where('workflow_enrollments.created_at', '>', cooldownCutoff)
            .where(({ exists, selectFrom }) =>
              exists(
                selectFrom('workflows')
                  .select('workflows.id')
                  .where('workflows.tenant_id', '=', tenantId)
                  .where('workflows.trigger_type', '=', 'task_sla_breach')
                  .whereRef('workflows.id', '=', 'workflow_enrollments.workflow_id'),
              ),
            )
            .limit(1)
            .executeTakeFirst();
          if (recentEnrollment) {
            logger.info(
              { tenantId, taskId: String(task.id), personId, cooldownDays: TASK_SLA_REENROLLMENT_COOLDOWN_DAYS },
              '[task-sla] Contact was already enrolled in a task-breach automation recently — not enrolling again',
            );
            continue;
          }

          try {
            await controller.triggerWorkflow(tenantId, personId, 'task_sla_breach', null);
          } catch (err) {
            logger.error(
              { err, tenantId, taskId: String(task.id) },
              '[task-sla] Failed to fire task_sla_breach trigger',
            );
          }
        }
      } catch (err) {
        logger.error({ err, tenantId }, '[task-sla] Failed to scan tenant for task SLA breaches');
      }
    }

    if (chunk.length < TASK_SLA_SCAN_CHUNK_SIZE) break;
  }
}

/** The tenant's working-hours SLA settings, with the same fallbacks used tenant-wide. */
async function loadTaskSlaConfig(db: Kysely<Models>, tenantId: string): Promise<SlaPolicy> {
  const rows = await db
    .selectFrom('settings')
    .select(['key', 'value'])
    .where('tenant_id', '=', tenantId)
    .where('key', 'in', [...SLA_SETTING_KEYS])
    .execute();
  return slaPolicyFrom(settingsMapFrom(rows));
}

async function completeEnrollment(trx: Transaction<Models>, tenantId: string, enrollmentId: string): Promise<void> {
  await trx
    .updateTable('workflow_enrollments')
    .set({ status: 'completed', next_run_at: null, updated_at: new Date() })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', enrollmentId)
    .execute();
}

interface RunRecord {
  tenantId: string;
  workflowId: string;
  enrollmentId: string;
  personId: string;
  stepNumber: number | null;
  stepKind: string;
  status: 'success' | 'failed' | 'skipped';
  error: string | null;
}

async function recordRun(trx: Transaction<Models>, run: RunRecord): Promise<void> {
  await trx
    .insertInto('workflow_runs')
    .values({
      tenant_id: run.tenantId,
      workflow_id: run.workflowId,
      enrollment_id: run.enrollmentId,
      person_id: run.personId,
      step_number: run.stepNumber,
      step_kind: run.stepKind,
      status: run.status,
      error: run.error,
    })
    .execute();
}

interface StepPerson {
  id: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  mobile?: string | null;
  home_phone?: string | null;
}

export interface ActionContext {
  tenantId: string;
  workflowId: string;
  workflowName?: string;
  enrollmentId: string;
  actorId: string | null;
  person: StepPerson | null;
  step: Selectable<Models['workflow_steps']>;
  /** The workflow's message class — decides which consent branch and which send gates apply. */
  messageClass: WorkflowMessageClass;
  /** This workflow's emails, checked and cleaned (see checkWorkflowEmails). */
  emailChecks?: EmailChecks;
}

interface ActionOutcome {
  /** True when the step already wrote its own workflow_runs row (send_email does, so the
   * delivery job can carry the run id). */
  runRecorded: boolean;
}

function readConfig(config: unknown): Record<string, unknown> {
  if (config == null) return {};
  if (typeof config === 'string') {
    try {
      const parsed: unknown = JSON.parse(config);
      return parsed != null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof config === 'object' ? (config as Record<string, unknown>) : {};
}

function str(value: unknown): string | null {
  return value == null ? null : String(value);
}

/** Enqueued-but-unsent automation deliveries for the tenant. Quota is metered on actual
 * delivery, so these are invisible to `remainingSendAllowance` — the enqueue-time check
 * subtracts them to stay honest about what is already committed to go out. */
async function pendingAutomationSendCount(trx: Transaction<Models>, tenantId: string): Promise<number> {
  const row = await trx
    .selectFrom('background_jobs')
    .select((eb) => eb.fn.countAll<string>().as('total'))
    .where('tenant_id', '=', tenantId)
    .where('status', 'in', ['pending', 'processing'])
    .where(sql`payload->>'type'`, '=', 'send-automation-email')
    .executeTakeFirst();
  return Number(row?.total ?? 0);
}

// Executes a single action step. Throws with a human-readable message on failure so the caller
// records a failed run whose `error` narrates what went wrong (surfaced on the list + editor).
// Exported for unit tests (the drip handler is the only production caller).
/** What the automation page says about a step that did not run. The error itself goes to the log. */
function stepFailureText(err: unknown): string {
  if (err instanceof SkipStepError || err instanceof StepRefusedError) return err.message;
  return refusalText(err, AUTOMATION_STEP_FAILED_MESSAGE);
}

/**
 * A fresh link to the recipient's giving page, made with the email in one transaction: an email that is
 * not queued leaves no link behind. The page shows gifts, so the link never goes in a shared text.
 */
async function makeGivingPageUrl(trx: Transaction<Models>, tenantId: string, personId: string): Promise<string> {
  const tenant = await trx.selectFrom('tenants').select('slug').where('id', '=', tenantId).executeTakeFirst();
  if (!tenant?.slug) throw new StepRefusedError('This workspace has no public address, so it has no giving pages.');
  const minted = await new PortalLinksRepo().mint(
    { tenant_id: tenantId, person_id: personId, createdby_id: null },
    trx,
  );
  return donorPortalUrl(String(tenant.slug), minted.token);
}

export async function executeActionStep(trx: Transaction<Models>, ctx: ActionContext): Promise<ActionOutcome> {
  const { step, person } = ctx;
  const config = readConfig(step.config);

  switch (step.kind) {
    case 'send_email': {
      if (!person?.email) throw new StepRefusedError('This person has no email address, so nothing was sent.');
      // An empty step must fail loudly, not fall back to a canned "this is an automated
      // message" body — a placeholder email to a real supporter damages trust.
      // Cleaned and filled in here because the delivery handler sends the payload as it is.
      const unsubscribeUrl = unsubscribeUrlFor({
        tenantId: ctx.tenantId,
        personId: person.id,
        email: person.email,
      });
      const givingPageUrl = asksForGivingPage(step) ? await makeGivingPageUrl(trx, ctx.tenantId, person.id) : undefined;
      const recipient = { ...person, email: person.email, unsubscribeUrl, givingPageUrl };
      const check = ctx.emailChecks?.get(automationEmailHash(step));
      // Edited after this run checked it: the next attempt checks and cleans the new content.
      if (ctx.emailChecks && !check) throw new RetryLaterError('The email changed while this step was running');
      const cleanedHtml = check
        ? check.cleanedHtml
        : await cleanEmailDocument(step.html_content, { tenantId: ctx.tenantId, from: 'job' });
      if (cleanedHtml === null) throw tooComplexToSend();
      const { html, text } = renderAutomationParts({ ...step, cleanedHtml }, recipient, env.appUrl);
      if (!text && !html)
        throw new StepRefusedError('This email step has no content. Edit the step and add a message.');
      // Uploaded images in this step are now in a sent email and must never be swept.
      await markNewsletterImagesSent(trx, ctx.tenantId, step.html_content);

      // Engagement gate first — the sequence author said not to send in this case, so it
      // outranks even consent checks (delay-then-check drip: pair with a preceding wait step).
      const sendCondition = parseSendCondition(config['send_condition']);
      if (sendCondition) {
        // Only a run the delivery handler settled as 'success' counts as an email the person
        // actually received. A 'pending' run is still queued, and 'skipped'/'failed' runs were
        // dropped or never delivered — treating any of those as "sent but not opened" is what
        // made a dropped email silently gate the follow-up.
        const previous = await trx
          .selectFrom('workflow_runs')
          .select(['opened_at', 'clicked_at'])
          .where('tenant_id', '=', ctx.tenantId)
          .where('enrollment_id', '=', ctx.enrollmentId)
          .where('step_kind', '=', 'send_email')
          .where('status', '=', 'success')
          // By run, not by step number: editing the steps renumbers them, and a recorded run keeps
          // the number its step had when it ran. This step itself has no successful run yet.
          .orderBy('id', 'desc')
          .limit(1)
          .executeTakeFirst();
        const verdict = evaluateSendCondition(sendCondition, previous ?? null);
        if (!verdict.send) throw new SkipStepError(verdict.reason);
      }

      // Consent (unsubscribed/suppressed/DNC — plus, for marketing-class automations, "must be
      // a subscribed contact") → skip this recipient, honestly narrated.
      // The enrollment id is passed because the consent module keys its one deliberate
      // exception — a single goodbye email for an automation on the `new_unsubscriber` trigger —
      // on the enrollment's trigger. Every other automation is unaffected by passing it.
      const consent = await resolveAutomationSendConsent(
        trx,
        ctx.tenantId,
        { id: person.id, email: person.email },
        ctx.messageClass,
        { enrollmentId: ctx.enrollmentId },
      );
      if (!consent.ok) throw new SkipStepError(consent.reason);

      // This email goes to a contact, so it must reach the same minimum score as a newsletter.
      // (notify_team only writes an in-app notification for a user and is not checked.)
      if (check && check.problem !== null) throw new ContentBlockedError(check.problem);

      // Automation emails obey the same tenant sending gates and caps as newsletters — an
      // automation must not be a side-channel around pauses, holds, or the plan meter.
      const tenant = await loadSendingTenant(trx, ctx.tenantId);
      try {
        assertTenantSendingNotBlocked(tenant);
      } catch (err) {
        throw new TenantSendingBlockedError(err instanceof Error ? err.message : String(err));
      }

      // Same identity gates as newsletters, in the newsletter path's order: a verified sending
      // domain (automation emails send from the tenant's own domain via SendGrid, never a
      // platform address), and on Free a verified mobile number. Both need the user to act, so
      // the run fails with the fix named rather than deferring forever.
      if (!(await hasVerifiedSendingDomain(trx, ctx.tenantId))) {
        throw new StepRefusedError(
          'Verify a sending domain (Workspace → Domain verification) and choose a From address (Workspace → Communications) so automation emails can send. This email was not sent.',
        );
      }
      if (needsPhoneVerification(tenant)) {
        throw new StepRefusedError(AUTOMATION_PHONE_UNVERIFIED_MESSAGE);
      }
      // Marketing-class automations are commercial mail, so they carry the same postal-address
      // requirement as newsletters (CAN-SPAM/CASL footer). Relationship mail is transactional
      // and does not. Like the domain/phone gates this needs the user to act, so fail the run
      // with the fix named rather than deferring forever.
      switch (ctx.messageClass) {
        case 'marketing':
          if (!(await hasOrganizationAddress(trx, ctx.tenantId))) {
            throw new StepRefusedError(
              'Set your organization’s mailing address (Workspace → Organization) so marketing automation emails can send. Anti-spam laws such as CAN-SPAM and CASL require it in the footer. This email was not sent.',
            );
          }
          break;
        case 'relationship':
          break;
        default: {
          const _exhaustive: never = ctx.messageClass;
          throw new Error(`Unknown automation message class: ${String(_exhaustive)}`);
        }
      }

      // Caps: quota is metered on actual delivery (the send-automation-email handler writes
      // newsletter_send_log), so enqueued-but-unsent jobs are invisible to the meter — count
      // them against the allowance here so a burst of due enrollments can't enqueue past it.
      const pendingSends = await pendingAutomationSendCount(trx, ctx.tenantId);
      if ((await remainingSendAllowance(trx, tenant, new Date())) - pendingSends < 1) {
        throw new TenantSendingBlockedError('Sending allowance exhausted for now');
      }

      // Record the run BEFORE enqueueing the delivery job — the job carries the run id as a
      // SendGrid custom arg, and the event webhook stamps opens/clicks back onto this row.
      // Same transaction, so a rollback takes both the run and the job (no ghosts either way).
      //
      // It is written as 'pending', not 'success': nothing has been sent yet. The delivery
      // handler (send-automation-email) settles it — 'success' once SendGrid accepts the
      // message, 'skipped' when it deliberately drops the send, 'failed' when the send throws.
      // Claiming success here made a dropped or failed message read as delivered, both in the
      // automations screens and to the "did they open the previous email?" step condition.
      const run = await trx
        .insertInto('workflow_runs')
        .values({
          tenant_id: ctx.tenantId,
          workflow_id: ctx.workflowId,
          enrollment_id: ctx.enrollmentId,
          person_id: person.id,
          step_number: step.step_number,
          step_kind: step.kind,
          status: 'pending',
          error: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      await trx
        .insertInto('background_jobs')
        .values({
          tenant_id: ctx.tenantId,
          queue: 'default',
          status: 'pending',
          payload: JSON.stringify({
            type: 'send-automation-email',
            tenantId: ctx.tenantId,
            workflowRunId: String(run.id),
            to: person.email,
            subject: automationSubject(step.subject, recipient),
            text,
            html,
            unsubscribeUrl,
            // The workflow's message class rides in the payload so the delivery-time consent
            // re-check applies the same branch without joining back to workflows.
            messageClass: ctx.messageClass,
            // Quota is metered by the delivery handler after SendGrid accepts the send — a job
            // that exhausts its retries must not consume allowance. The flag marks payloads
            // enqueued under that scheme; legacy jobs without it were already metered here at
            // enqueue time and must not be counted twice.
            meterOnSend: true,
          }),
          run_at: new Date(),
          max_attempts: 5,
        })
        .execute();
      return { runRecorded: true };
    }

    case 'add_tag': {
      if (!person) throw new StepRefusedError('There was no person to tag.');
      const tagId = str(config['tag_id']);
      if (!tagId) throw new StepRefusedError('This step has no tag. Edit the step and choose one.');
      if (!ctx.actorId) throw new StepRefusedError('This automation has no owner, so the tag was not added.');
      // The tag may have been deleted after the step was saved. Inserting the mapping would then
      // violate the foreign key, so check first and skip the step with an honest reason.
      const tag = await trx
        .selectFrom('tags')
        .select(['name', 'type'])
        .where('tenant_id', '=', ctx.tenantId)
        .where('id', '=', tagId)
        .executeTakeFirst();
      if (!tag) throw new SkipStepError('The tag in this step no longer exists, so no tag was added.');
      const added = await trx
        .insertInto('map_peoples_tags')
        .values({
          tenant_id: ctx.tenantId,
          person_id: person.id,
          tag_id: tagId,
          createdby_id: ctx.actorId,
          updatedby_id: ctx.actorId,
        })
        .onConflict((oc) => oc.doNothing())
        .returning('person_id')
        .executeTakeFirst();
      // Only a tag the person did not have is announced. No step removes a tag, so automations that
      // start each other end when the person has all their tags. The enrolments are queued as a job, not
      // written here: this transaction then holds no lock on another automation, and the job's id keeps
      // a repeated job from starting one twice.
      if (added) {
        await emitDomainEvent(
          {
            type: 'people.tag_added',
            tenantId: ctx.tenantId,
            personIds: [String(person.id)],
            tagId,
            tagName: tag.name,
            tagType: tag.type,
            byWorkflowId: String(ctx.workflowId),
          },
          trx,
        );
      }
      return { runRecorded: false };
    }

    case 'add_to_list': {
      if (!person) throw new StepRefusedError('There was no person to add to the list.');
      const listId = str(config['list_id']);
      if (!listId) throw new StepRefusedError('This step has no list. Edit the step and choose one.');
      if (!ctx.actorId) throw new StepRefusedError('This automation has no owner, so the list was not changed.');
      const list = await trx
        .selectFrom('lists')
        .select(['id', 'is_dynamic', 'object'])
        .where('tenant_id', '=', ctx.tenantId)
        .where('id', '=', listId)
        .executeTakeFirst();
      if (!list)
        throw new StepRefusedError('The list in this step no longer exists. Edit the step and choose another one.');
      // Smart lists compute their own members from rules; hand-adding a row would be
      // overwritten by the next refresh. The editor only offers static people lists, but the
      // list could have been swapped out from under a saved step — refuse honestly.
      if (list.is_dynamic)
        throw new StepRefusedError(
          'The list in this step is a smart list, which picks its own members. Edit the step and choose a static list.',
        );
      if (list.object !== 'people')
        throw new StepRefusedError(
          'The list in this step holds households. Edit the step and choose a list of people.',
        );
      const added = await trx
        .insertInto('map_lists_persons')
        .values({
          tenant_id: ctx.tenantId,
          list_id: listId,
          person_id: person.id,
          createdby_id: ctx.actorId,
          updatedby_id: ctx.actorId,
        })
        // Somebody may be adding them to the list at this moment. They are then on it, which is the aim.
        .onConflict((oc) => oc.doNothing())
        .returning('person_id')
        .executeTakeFirst();
      if (added) {
        // A genuinely new static-list member fires list_joined, same as the web-form
        // target-list path — so list-joined automations chain off this step. Re-enrollment
        // loops are bounded: an existing membership inserts nothing and fires nothing.
        try {
          const { WorkflowsController } = await import('../../modules/workflows/controller');
          await new WorkflowsController().triggerWorkflow(ctx.tenantId, String(person.id), 'list_joined', listId, trx);
        } catch (err) {
          logger.error({ err, listId }, 'add_to_list step failed to fire list_joined');
        }
      }
      return { runRecorded: false };
    }

    case 'create_task': {
      if (!ctx.actorId) throw new StepRefusedError('This automation has no owner, so the task was not created.');
      const title = str(config['task_title'])?.trim() || 'Follow up';
      // The description is shown as HTML, and the name may have been typed into a public form.
      const details = [person ? `Automation task for ${escapeHtml(contactLabel(person))}` : null];
      // The foreign key accepts a user of any workspace, and the user may have left since the step was
      // saved. The task is still needed then, so it is created without an assignee and says why.
      const chosenAssigneeId = str(config['task_assignee_id']);
      const assignee = chosenAssigneeId ? await findUserToNotify(trx, ctx.tenantId, chosenAssigneeId) : undefined;
      const assigneeId = assignee ? chosenAssigneeId : null;
      if (chosenAssigneeId && !assignee) {
        details.push(
          'It has no assignee, because the person chosen in the automation is no longer an active user of this workspace.',
        );
      }
      const task = await trx
        .insertInto('tasks')
        .values({
          tenant_id: ctx.tenantId,
          name: title,
          details: details.filter((line) => line !== null).join(' ') || undefined,
          assigned_to: assigneeId,
          due_at: await taskDueDate(trx, ctx.tenantId, config['task_due_days']),
          status: 'todo',
          priority: 'medium',
          position: 0,
          // Link the task to the enrolled contact so the task shows on their record (spec §4).
          person_id: person ? String(person.id) : null,
          // Record which automation made this task. The SLA-breach scan skips marked tasks: an
          // automation triggered by `task_sla_breach` that also creates a task would otherwise
          // feed itself forever (breach → enroll → new task → breach → enroll → …).
          created_by_workflow_id: ctx.workflowId,
          createdby_id: ctx.actorId,
          updatedby_id: ctx.actorId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (assignee && assigneeId) {
        await notifyTaskAssignee(trx, ctx, { id: assigneeId, ...assignee }, { id: String(task.id), name: title });
      }
      return { runRecorded: false };
    }

    case 'notify_team': {
      const chosenUserId = str(config['notify_user_id']);
      const targetUserId = chosenUserId || ctx.actorId;
      if (!targetUserId)
        throw new StepRefusedError('This step has no one to notify. Edit the step and choose a teammate.');
      // The foreign key accepts a user of any workspace, so check whose user this is.
      const user = await trx
        .selectFrom('authusers')
        .select('id')
        .where('tenant_id', '=', ctx.tenantId)
        .where('id', '=', targetUserId)
        .where('deleted_at', 'is', null)
        .where('deactivated_at', 'is', null)
        .executeTakeFirst();
      if (!user) {
        const who = chosenUserId ? 'The person to notify' : 'The owner of this automation';
        throw new StepRefusedError(
          `${who} is no longer an active user of this workspace. Edit the step and choose someone else.`,
        );
      }
      // The message is the same for everybody who reaches this step, so the notification says who it is about.
      const contactName = person ? contactLabel(person) : 'a contact';
      const written = str(config['notify_message'])?.trim();
      const message = written ? `${contactName}: ${written}` : `${contactName} reached the “Notify team” step.`;
      await trx
        .insertInto('notifications')
        .values({
          tenant_id: ctx.tenantId,
          user_id: targetUserId,
          title: ctx.workflowName ? `Automation: ${ctx.workflowName}` : 'Automation notification',
          message,
          type: 'info',
          read: false,
          link: person ? `/people/${person.id}` : null,
        })
        .execute();
      return { runRecorded: false };
    }

    case 'wait':
      // Handled by the caller before reaching here.
      return { runRecorded: false };

    default: {
      const _exhaustive: never = step.kind;
      throw new Error(`Unknown step kind: ${String(_exhaustive)}`);
    }
  }
}

/** What to call a contact in a task or a notification: their name, or else their email address. */
function contactLabel(person: StepPerson): string {
  return `${person.first_name || ''} ${person.last_name || ''}`.trim() || person.email || 'a contact without a name';
}

/**
 * The due date of a task that is due a number of days from now, or null when the step names none. A due date
 * is a calendar day, stored as midnight UTC, and "today" is the day in the workspace's own time zone.
 */
async function taskDueDate(trx: Transaction<Models>, tenantId: string, dueDays: unknown): Promise<Date | null> {
  if (typeof dueDays !== 'number' || !Number.isFinite(dueDays)) return null;
  const today = localDayAndHourReader(await loadTenantTimeZone(trx, tenantId))(new Date()).day;
  return new Date(Date.parse(`${today}T00:00:00Z`) + dueDays * DAY_MS);
}

/** Tells a user about a task an automation gave them, as for one a colleague assigns (their preferences apply). */
async function notifyTaskAssignee(
  trx: Transaction<Models>,
  ctx: ActionContext,
  assignee: { id: string; email: string | null; first_name: string | null; profile_preferences: unknown },
  task: { id: string; name: string },
): Promise<void> {
  if (notificationEnabled(assignee.profile_preferences, 'task_assigned_in_app')) {
    await trx
      .insertInto('notifications')
      .values({
        tenant_id: ctx.tenantId,
        user_id: assignee.id,
        title: 'Task Assigned',
        message: ctx.person ? `${task.name} (${contactLabel(ctx.person)})` : task.name,
        type: 'task',
        read: false,
        link: `/tasks/${task.id}`,
      })
      .execute();
  }
  if (assignee.email && notificationEnabled(assignee.profile_preferences, 'task_assigned')) {
    await new TransactionalEmailService().enqueueMail(
      {
        to: assignee.email,
        tenant_id: ctx.tenantId,
        notificationSettingsLink: true,
        ...taskAssignedEmail({
          firstName: assignee.first_name,
          assignedBy: ctx.workflowName ? `The automation “${ctx.workflowName}”` : 'An automation',
          task,
          description: null,
        }),
      },
      trx,
    );
  }
}

/* ── Engagement-reactive primitives ──────────────────────────────────────────── */

export interface SendConditionInput {
  opened_at: Date | string | null;
  clicked_at: Date | string | null;
}

export type SendConditionVerdict = { send: true } | { send: false; reason: string };

function parseSendCondition(value: unknown): WorkflowSendCondition | null {
  return typeof value === 'string' && (WORKFLOW_SEND_CONDITIONS as readonly string[]).includes(value)
    ? (value as WorkflowSendCondition)
    : null;
}

/**
 * Gate a send_email step on what the recipient did with the PREVIOUS email in this sequence.
 * `previous` is the most recent successfully-sent email run for the enrollment, or null when
 * this is the first email — in which case "did engage" conditions can never hold (skip) and
 * "did not engage" conditions trivially hold (send). Pure, for unit tests.
 */
export function evaluateSendCondition(
  condition: WorkflowSendCondition,
  previous: SendConditionInput | null,
): SendConditionVerdict {
  const opened = previous?.opened_at != null;
  const clicked = previous?.clicked_at != null;
  switch (condition) {
    case 'previous_not_opened':
      return opened
        ? { send: false, reason: 'They opened the previous email, so this follow-up was skipped' }
        : { send: true };
    case 'previous_not_clicked':
      return clicked
        ? { send: false, reason: 'They clicked the previous email, so this follow-up was skipped' }
        : { send: true };
    case 'previous_opened':
      if (!previous)
        return { send: false, reason: 'No earlier email in this sequence to check, so this step was skipped' };
      return opened
        ? { send: true }
        : { send: false, reason: 'The previous email was not opened, so this step was skipped' };
    case 'previous_clicked':
      if (!previous)
        return { send: false, reason: 'No earlier email in this sequence to check, so this step was skipped' };
      return clicked
        ? { send: true }
        : { send: false, reason: 'The previous email was not clicked, so this step was skipped' };
    default: {
      const _exhaustive: never = condition;
      throw new Error(`Unknown send condition: ${String(_exhaustive)}`);
    }
  }
}

function parseExitConditions(value: unknown): WorkflowExitCondition[] {
  let parsed: unknown = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((v): v is WorkflowExitCondition =>
    (WORKFLOW_EXIT_CONDITIONS as readonly string[]).includes(String(v)),
  );
}

interface ExitContext {
  tenantId: string;
  enrollmentId: string;
  personId: string;
  enrolledAt: Date;
  exitConditions: unknown;
}

/**
 * The first met sequence goal, as a human-readable narration, or null when none is met.
 * 'donated' looks for a standing (non-refunded) gift entered after enrollment, whatever date it was
 * received on (`created_at` holds that date, which staff type); the engagement
 * goals read the opens/clicks the event webhook stamped onto this enrollment's email runs.
 */
async function findMetExitCondition(trx: Transaction<Models>, ctx: ExitContext): Promise<string | null> {
  const conditions = parseExitConditions(ctx.exitConditions);
  if (conditions.length === 0) return null;

  if (conditions.includes('donated')) {
    const gift = await trx
      .selectFrom('donations')
      .select('id')
      .where('tenant_id', '=', ctx.tenantId)
      .where('person_id', '=', ctx.personId)
      .where('recorded_at', '>', ctx.enrolledAt)
      .where('refunded_at', 'is', null)
      .limit(1)
      .executeTakeFirst();
    if (gift) return 'Goal met: they donated. The rest of the sequence was skipped.';
  }

  if (conditions.includes('clicked_any_email')) {
    const clicked = await trx
      .selectFrom('workflow_runs')
      .select('id')
      .where('tenant_id', '=', ctx.tenantId)
      .where('enrollment_id', '=', ctx.enrollmentId)
      .where('clicked_at', 'is not', null)
      .limit(1)
      .executeTakeFirst();
    if (clicked) return 'Goal met: they clicked an email in this sequence. The rest was skipped.';
  }

  if (conditions.includes('opened_any_email')) {
    const opened = await trx
      .selectFrom('workflow_runs')
      .select('id')
      .where('tenant_id', '=', ctx.tenantId)
      .where('enrollment_id', '=', ctx.enrollmentId)
      .where('opened_at', 'is not', null)
      .limit(1)
      .executeTakeFirst();
    if (opened) return 'Goal met: they opened an email in this sequence. The rest was skipped.';
  }

  return null;
}
