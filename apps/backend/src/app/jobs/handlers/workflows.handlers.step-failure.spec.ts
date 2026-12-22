import { sql } from 'kysely';
import type { Kysely, Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The drip handler reschedules itself through the cron row in background_jobs; that is not
// what these tests are about, so the side effect is stubbed and the real constants flow through.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/jobs/reschedule')>();
  return { ...actual, scheduleNextRun: vi.fn() };
});

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { withCounter } from '../../lib/test-utils/query-counter';
import { NewsletterPreflightService } from '../../modules/newsletters/preflight.service';
import * as sendGuards from '../../modules/newsletters/send-guards';
import { handleProcessDripWorkflows } from './workflows.handlers';

/**
 * Regression coverage for a step that fails with a SQL error inside the drip tick.
 *
 * Postgres aborts the whole transaction on a failed statement. Before each action step ran
 * inside a savepoint, the failed-run insert that followed the error failed too, the enrollment's
 * transaction rolled back, and the enrollment stayed active and due forever with nothing
 * recorded.
 *
 * Isolation: everything runs inside the test's rolled-back transaction. The handler opens one
 * transaction per enrollment with `db.transaction().execute(...)`, which a Transaction cannot do,
 * so the handler gets a stand-in whose `transaction()` opens a savepoint in the test transaction
 * instead — a rollback of that savepoint behaves like the real per-enrollment rollback.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
/** No authusers or tags row has this id: a notification addressed to it violates the foreign key, and a tag step pointing at it finds no tag. */
const MISSING_ID = '987654321987654321';

function asHandlerDb(trx: Transaction<Models>): Kysely<Models> {
  let depth = 0;
  const transaction = (): { execute: <T>(cb: (inner: Transaction<Models>) => Promise<T>) => Promise<T> } => ({
    execute: async <T>(cb: (inner: Transaction<Models>) => Promise<T>): Promise<T> => {
      depth += 1;
      const name = sql.raw(`test_enrollment_tx_${depth}`);
      await sql`SAVEPOINT ${name}`.execute(trx);
      try {
        const result = await cb(trx);
        await sql`RELEASE SAVEPOINT ${name}`.execute(trx);
        return result;
      } catch (err) {
        await sql`ROLLBACK TO SAVEPOINT ${name}`.execute(trx);
        await sql`RELEASE SAVEPOINT ${name}`.execute(trx);
        throw err;
      }
    },
  });
  return new Proxy(trx, {
    get(target, prop): unknown {
      if (prop === 'transaction') return transaction;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as unknown as Kysely<Models>;
}

interface SeedStep {
  kind: string;
  config: Record<string, unknown>;
  subject?: string;
  html_content?: string;
}

async function seed(
  typedTrx: Transaction<Models>,
  customSteps?: SeedStep[],
): Promise<{
  tenantId: string;
  workflowId: string;
  enrollmentId: string;
}> {
  // Untyped on purpose: the generated insert types require every column that has a database
  // default, and these fixtures only set what the test is about (the sibling specs do the same).
  const trx: any = typedTrx;
  const tenantId = rand();
  const userId = rand();
  await trx
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Step failure', subscription_plan: 'grassroots' })
    .execute();
  await trx
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `step-failure-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'Owner',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  const campaignId = rand();
  await trx
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  const householdId = rand();
  await trx
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  const personId = rand();
  await trx
    .insertInto('persons')
    .values({
      id: personId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      household_id: householdId,
      first_name: 'Ada',
      last_name: 'Step',
      email: `ada-${personId}@example.com`,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  const workflowId = rand();
  await trx
    .insertInto('workflows')
    .values({
      id: workflowId,
      tenant_id: tenantId,
      createdby_id: userId,
      updatedby_id: userId,
      name: 'Failing sequence',
      trigger_type: 'manual',
      // Relationship mail needs no subscription, so an email step is not skipped for consent.
      message_class: 'relationship',
      status: 'active',
      trigger_event_id: null,
    })
    .execute();
  const steps: SeedStep[] = customSteps ?? [
    // 1: violates fk_notifications_user — a SQL error that aborts the transaction.
    { kind: 'notify_team', config: { notify_user_id: MISSING_ID } },
    // 2: the configured tag was deleted — skipped, never an insert into map_peoples_tags.
    { kind: 'add_tag', config: { tag_id: MISSING_ID } },
    // 3: an ordinary step that must still run after the two above.
    { kind: 'create_task', config: { task_title: 'Call Ada' } },
  ];
  for (const [i, step] of steps.entries()) {
    await trx
      .insertInto('workflow_steps')
      .values({
        id: rand(),
        tenant_id: tenantId,
        workflow_id: workflowId,
        step_number: i + 1,
        kind: step.kind,
        config: JSON.stringify(step.config),
        subject: step.subject ?? null,
        html_content: step.html_content ?? null,
        delay_days: 0,
        delay_unit: 'days',
      })
      .execute();
  }
  const enrollmentId = rand();
  await trx
    .insertInto('workflow_enrollments')
    .values({
      id: enrollmentId,
      tenant_id: tenantId,
      workflow_id: workflowId,
      person_id: personId,
      status: 'active',
      current_step_number: 1,
      // Long overdue, so the oldest-due-first batch always includes it.
      next_run_at: new Date('1990-01-01T00:00:00Z'),
    })
    .execute();
  return { tenantId, workflowId, enrollmentId };
}

describe('handleProcessDripWorkflows — a step that fails with a SQL error', () => {
  const ctx = useTestTransaction();

  it('records the failure, keeps running the sequence and completes the enrollment', async () => {
    const { tenantId, workflowId, enrollmentId } = await seed(ctx.trx);

    await handleProcessDripWorkflows(asHandlerDb(ctx.trx));

    const runs = await ctx.trx
      .selectFrom('workflow_runs')
      .select(['step_number', 'step_kind', 'status', 'error'])
      .where('tenant_id', '=', tenantId)
      .where('enrollment_id', '=', enrollmentId)
      .orderBy('step_number', 'asc')
      .execute();
    expect(runs.map((r) => [r.step_number, r.step_kind, r.status])).toEqual([
      [1, 'notify_team', 'failed'],
      [2, 'add_tag', 'skipped'],
      [3, 'create_task', 'success'],
    ]);
    expect(runs[1]?.error).toMatch(/tag no longer exists/);

    const enrollment = await ctx.trx
      .selectFrom('workflow_enrollments')
      .select(['status', 'next_run_at'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', enrollmentId)
      .executeTakeFirstOrThrow();
    expect(enrollment.status).toBe('completed');
    expect(enrollment.next_run_at).toBeNull();

    // The failed step left nothing behind; the step after it did its work.
    const notifications = await ctx.trx
      .selectFrom('notifications')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(notifications).toHaveLength(0);
    const tasks = await ctx.trx
      .selectFrom('tasks')
      .select('name')
      .where('tenant_id', '=', tenantId)
      .where('created_by_workflow_id', '=', workflowId)
      .execute();
    expect(tasks.map((t) => t.name)).toEqual(['Call Ada']);
  });
});

describe('handleProcessDripWorkflows — an email that scores too low to send', () => {
  const ctx = useTestTransaction();

  beforeEach(() => {
    vi.spyOn(NewsletterPreflightService.prototype, 'aiReview').mockResolvedValue(null);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const LONG_AGO = new Date('1990-01-01T00:00:00Z');
  const UNFINISHED = '<p>Thank you for signing up.</p><p><a href="https://example.com">Donate</a></p>';
  const FINISHED = '<p>Thank you for signing up.</p><p><a href="https://vote-jane.example.org/give">Donate</a></p>';

  async function runsOf(tenantId: string): Promise<{ step_kind: string; status: string; error: string | null }[]> {
    return ctx.trx
      .selectFrom('workflow_runs')
      .select(['step_kind', 'status', 'error'])
      .where('tenant_id', '=', tenantId)
      .orderBy('id', 'asc')
      .execute();
  }

  async function makeDue(tenantId: string): Promise<void> {
    await ctx.trx
      .updateTable('workflow_enrollments')
      .set({ next_run_at: LONG_AGO })
      .where('tenant_id', '=', tenantId)
      .execute();
  }

  it('keeps the person at the step, records the reason once, and moves on when the email is corrected', async () => {
    const { tenantId, workflowId, enrollmentId } = await seed(ctx.trx, [
      { kind: 'send_email', config: {}, subject: 'Welcome', html_content: UNFINISHED },
    ]);
    const db = asHandlerDb(ctx.trx);
    await handleProcessDripWorkflows(db);
    await makeDue(tenantId);
    await handleProcessDripWorkflows(db);

    const blocked = await runsOf(tenantId);
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ step_kind: 'send_email', status: 'failed' });
    expect(blocked[0]?.error).toMatch(/"Welcome" has a deliverability score of \d+\..*not go to a real page/);
    const waiting = await ctx.trx
      .selectFrom('workflow_enrollments')
      .select(['status', 'current_step_number', 'next_run_at'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', enrollmentId)
      .executeTakeFirstOrThrow();
    expect(waiting).toMatchObject({ status: 'active', current_step_number: 1 });
    expect(new Date(waiting.next_run_at ?? 0).getTime()).toBeGreaterThan(Date.now());

    await ctx.trx
      .updateTable('workflow_steps')
      .set({ html_content: FINISHED })
      .where('tenant_id', '=', tenantId)
      .where('workflow_id', '=', workflowId)
      .execute();
    await makeDue(tenantId);
    await handleProcessDripWorkflows(db);
    // The corrected email passes the content check and stops at the next requirement instead:
    // this workspace has no verified sending domain.
    const after = await runsOf(tenantId);
    expect(after).toHaveLength(2);
    expect(after[1]?.error).toMatch(/Verify a sending domain/);
  });

  it('checks one stored email once, however many times the step runs', async () => {
    const { tenantId } = await seed(ctx.trx, [
      { kind: 'send_email', config: {}, subject: 'Welcome', html_content: UNFINISHED },
    ]);
    const db = asHandlerDb(ctx.trx);
    await handleProcessDripWorkflows(db);
    await makeDue(tenantId);
    await handleProcessDripWorkflows(db);
    expect(vi.mocked(NewsletterPreflightService.prototype.aiReview)).toHaveBeenCalledTimes(1);
  });

  it('does not check a notification to a user', async () => {
    const { tenantId } = await seed(ctx.trx, [
      { kind: 'notify_team', config: { notify_user_id: MISSING_ID }, subject: 'Welcome', html_content: UNFINISHED },
    ]);
    await handleProcessDripWorkflows(asHandlerDb(ctx.trx));
    expect(vi.mocked(NewsletterPreflightService.prototype.aiReview)).not.toHaveBeenCalled();
    const runs = await runsOf(tenantId);
    expect(runs[0]?.error).not.toMatch(/deliverability score/);
  });
});

describe('handleProcessDripWorkflows — a workspace that cannot send right now', () => {
  const ctx = useTestTransaction();
  const LONG_AGO = new Date('1990-01-01T00:00:00Z');
  const EMAIL_THEN_TASK: SeedStep[] = [
    { kind: 'send_email', config: {}, subject: 'Hi', html_content: '<p>Thank you for signing up.</p>' },
    { kind: 'create_task', config: { task_title: 'Call' } },
  ];

  beforeEach(() => {
    vi.spyOn(NewsletterPreflightService.prototype, 'automationEmailProblem').mockResolvedValue(null);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Adds `count` more people to the seeded workflow, due at `stepNumber`. */
  async function enrollMore(
    seeded: { tenantId: string; workflowId: string },
    count: number,
    stepNumber: number,
  ): Promise<void> {
    // Untyped for the same reason as in seed().
    const trx: any = ctx.trx;
    const like = await trx
      .selectFrom('persons')
      .select(['campaign_id', 'household_id', 'createdby_id', 'updatedby_id'])
      .where('tenant_id', '=', seeded.tenantId)
      .limit(1)
      .executeTakeFirstOrThrow();
    const people = await trx
      .insertInto('persons')
      .values(
        Array.from({ length: count }, (_, i) => ({
          ...like,
          tenant_id: seeded.tenantId,
          first_name: 'More',
          email: `more-${stepNumber}-${i}-${seeded.tenantId}@example.com`,
        })),
      )
      .returning('id')
      .execute();
    await trx
      .insertInto('workflow_enrollments')
      .values(
        people.map((p: { id: string }) => ({
          tenant_id: seeded.tenantId,
          workflow_id: seeded.workflowId,
          person_id: p.id,
          status: 'active',
          current_step_number: stepNumber,
          next_run_at: LONG_AGO,
        })),
      )
      .execute();
  }

  async function pauseSending(tenantId: string): Promise<void> {
    await ctx.trx
      .updateTable('tenants')
      .set({ sending_paused_at: new Date(), sending_paused_reason: 'test' })
      .where('id', '=', tenantId)
      .execute();
  }

  async function enrollmentsOf(
    tenantId: string,
  ): Promise<{ status: string; current_step_number: number; next_run_at: Date | null }[]> {
    return ctx.trx
      .selectFrom('workflow_enrollments')
      .select(['status', 'current_step_number', 'next_run_at'])
      .where('tenant_id', '=', tenantId)
      .execute() as never;
  }

  async function stillDue(tenantId: string): Promise<number> {
    return (await enrollmentsOf(tenantId)).filter((e) => e.next_run_at != null && new Date(e.next_run_at) <= new Date())
      .length;
  }

  it('postpones 1,000 waiting emails with a small, fixed number of queries and loses none', async () => {
    const seeded = await seed(ctx.trx, EMAIL_THEN_TASK);
    await enrollMore(seeded, 999, 1);
    await pauseSending(seeded.tenantId);

    const counter = withCounter(ctx.trx);
    await handleProcessDripWorkflows(asHandlerDb(counter.db as Transaction<Models>));

    expect(counter.statements.length).toBeLessThan(30);
    const enrollments = await enrollmentsOf(seeded.tenantId);
    expect(enrollments).toHaveLength(1000);
    expect(enrollments.every((e) => e.status === 'active' && e.current_step_number === 1)).toBe(true);
    expect(await stillDue(seeded.tenantId)).toBe(0);
  });

  it('postpones everyone when the sending allowance is used up', async () => {
    const seeded = await seed(ctx.trx, EMAIL_THEN_TASK);
    await enrollMore(seeded, 50, 1);
    vi.spyOn(sendGuards, 'hasVerifiedSendingDomain').mockResolvedValue(true);
    vi.spyOn(sendGuards, 'needsPhoneVerification').mockReturnValue(false);
    vi.spyOn(sendGuards, 'remainingSendAllowance').mockResolvedValue(0);

    await handleProcessDripWorkflows(asHandlerDb(ctx.trx));

    expect(sendGuards.remainingSendAllowance).toHaveBeenCalledTimes(1);
    expect(await stillDue(seeded.tenantId)).toBe(0);
  });

  it('still runs steps that send no email, and leaves other workspaces alone', async () => {
    const seeded = await seed(ctx.trx, EMAIL_THEN_TASK);
    await enrollMore(seeded, 3, 2);
    await pauseSending(seeded.tenantId);
    const other = await seed(ctx.trx, [{ kind: 'create_task', config: { task_title: 'Call' } }]);

    await handleProcessDripWorkflows(asHandlerDb(ctx.trx));

    const statuses = (await enrollmentsOf(seeded.tenantId)).map((e) => e.status).sort();
    expect(statuses).toEqual(['active', 'completed', 'completed', 'completed']);
    expect((await enrollmentsOf(other.tenantId)).map((e) => e.status)).toEqual(['completed']);
  });
});
