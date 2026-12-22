import { sql } from 'kysely';
import type { Kysely, Transaction } from 'kysely';
import { describe, expect, it, vi } from 'vitest';

// The drip handler reschedules itself through the cron row in background_jobs; that is not
// what these tests are about, so the side effect is stubbed and the real constants flow through.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/jobs/reschedule')>();
  return { ...actual, scheduleNextRun: vi.fn() };
});

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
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

async function seed(typedTrx: Transaction<Models>): Promise<{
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
      status: 'active',
      trigger_event_id: null,
    })
    .execute();
  const steps: { kind: string; config: Record<string, unknown> }[] = [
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
