import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { WORKFLOW_EMAIL_PLACEHOLDER } from '@common';

import { BaseRepository } from '../../lib/base.repo';
import { WorkflowsController } from './controller';

// NOTE on useTestTransaction(): WorkflowsController.enrollPerson (and, transitively,
// triggerWorkflow/triggerTagAdded) always logs user activity through the module-level
// DB singleton -- the trx it's given is never forwarded to userActivity.log (see
// controller.ts's `executeLogic`, which checks `typeof (t as any).transaction ===
// 'undefined'`; both a `Transaction` and a `Kysely` instance expose `.transaction()`,
// so that check is always false and the activity-log write always lands on the real
// connection pool). Mixing an open `useTestTransaction()` transaction with that
// singleton-pool write produces cross-connection FK lock contention (the activity
// log's FK lookups on `authusers`/`tenants` block on -- and can deadlock against --
// row locks held by the still-open outer transaction). To keep this spec reliable,
// every test here uses the same manual seed/cleanup pattern as the other controller
// specs in this module set (e.g. tags/controller.spec.ts, imports/controller.spec.ts)
// instead of forcing trx-based isolation.
const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);

function getDb() {
  return (BaseRepository as any)._db;
}

async function seedTenantAndUser(db: ReturnType<typeof getDb>) {
  const tenantId = rand();
  const userId = rand();

  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Test Tenant Workflows', subscription_plan: 'grassroots' })
    .execute();

  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `test-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();

  const campaignId = rand();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Test Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  const householdId = rand();
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  return { tenantId, userId, campaignId, householdId };
}

async function cleanTenant(db: ReturnType<typeof getDb>, tenantId: string) {
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('workflow_enrollments').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('workflow_steps').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('workflows').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

async function seedPerson(
  db: ReturnType<typeof getDb>,
  args: { tenantId: string; campaignId: string; householdId: string; userId: string },
) {
  const personId = rand();
  await db
    .insertInto('persons')
    .values({
      id: personId,
      tenant_id: args.tenantId,
      campaign_id: args.campaignId,
      household_id: args.householdId,
      first_name: 'Wanda',
      last_name: 'Worker',
      email: `wanda-${personId}@example.com`,
      createdby_id: args.userId,
      updatedby_id: args.userId,
    })
    .execute();
  return personId;
}

async function seedWorkflow(
  db: ReturnType<typeof getDb>,
  args: { tenantId: string; userId: string; triggerType?: string; status?: string; triggerEventId?: string | null },
) {
  const workflowId = rand();
  await db
    .insertInto('workflows')
    .values({
      id: workflowId,
      tenant_id: args.tenantId,
      createdby_id: args.userId,
      updatedby_id: args.userId,
      name: 'Test Workflow',
      trigger_type: args.triggerType ?? 'manual',
      status: args.status ?? 'active',
      trigger_event_id: args.triggerEventId ?? null,
    })
    .execute();
  return workflowId;
}

async function seedStep(
  db: ReturnType<typeof getDb>,
  args: { tenantId: string; workflowId: string; stepNumber?: number; delayDays?: number },
) {
  const stepId = rand();
  await db
    .insertInto('workflow_steps')
    .values({
      id: stepId,
      tenant_id: args.tenantId,
      workflow_id: args.workflowId,
      step_number: args.stepNumber ?? 1,
      kind: 'send_email',
      config: null,
      delay_days: args.delayDays ?? 0,
      delay_unit: 'days',
      subject: 'Follow up',
    })
    .execute();
  return stepId;
}

describe('WorkflowsController Integration', () => {
  const controller = new WorkflowsController();
  const db = getDb();
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;

  beforeEach(async () => {
    const seed = await seedTenantAndUser(db);
    tenantId = seed.tenantId;
    userId = seed.userId;
    campaignId = seed.campaignId;
    householdId = seed.householdId;
  });

  afterEach(async () => {
    await cleanTenant(db, tenantId);
  });

  it('should return steps ordered by step_number with stringified ids', async () => {
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    await seedStep(db, { tenantId, workflowId, stepNumber: 2, delayDays: 2 });
    await seedStep(db, { tenantId, workflowId, stepNumber: 1, delayDays: 0 });

    const steps = await controller.getSteps(tenantId, workflowId);

    expect(steps).toHaveLength(2);
    expect(steps[0].step_number).toBe(1);
    expect(steps[1].step_number).toBe(2);
    expect(steps[0].id).toBeTypeOf('string');
    expect(steps[0].workflow_id).toBe(workflowId);
  });

  it('should enroll a person in a workflow starting at the first step', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    await seedStep(db, { tenantId, workflowId, stepNumber: 1, delayDays: 1 });

    const beforeEnroll = Date.now();
    const enrollment = await controller.enrollPerson(tenantId, personId, workflowId, userId);
    const afterEnroll = Date.now();

    expect(enrollment.id).toBeTypeOf('string');
    expect(enrollment.workflow_id).toBe(workflowId);
    expect(enrollment.person_id).toBe(personId);
    expect(enrollment.status).toBe('active');
    expect(enrollment.current_step_number).toBe(1);
    expect(enrollment.next_run_at).toBeDefined();
    // The first step is processed immediately: next_run_at is "now" at enrol time, not now + the
    // step's delay (the worker reschedules a leading wait step itself).
    const nextRunMs = new Date(enrollment.next_run_at as unknown as string | Date).getTime();
    expect(nextRunMs).toBeGreaterThanOrEqual(beforeEnroll - 5000);
    expect(nextRunMs).toBeLessThanOrEqual(afterEnroll + 5000);
  });

  it('should throw NOT_FOUND when enrolling a person that does not exist', async () => {
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    await seedStep(db, { tenantId, workflowId });

    await expect(controller.enrollPerson(tenantId, '999999999', workflowId, userId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'We couldn’t find that person. They may have been deleted or merged.',
    });
  });

  it('should throw NOT_FOUND when enrolling into a workflow that does not exist', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });

    await expect(controller.enrollPerson(tenantId, personId, '999999999', userId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'We couldn’t find that automation. It may have been deleted.',
    });
  });

  it('should throw BAD_REQUEST when the person is already actively enrolled', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    await seedStep(db, { tenantId, workflowId });

    await controller.enrollPerson(tenantId, personId, workflowId, userId);

    await expect(controller.enrollPerson(tenantId, personId, workflowId, userId)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'This person is already enrolled in this automation.',
    });
  });

  it('keeps one active enrollment when two triggers enroll the same person at the same moment', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    await seedStep(db, { tenantId, workflowId });

    const attempts = await Promise.allSettled(
      Array.from({ length: 5 }, () => controller.enrollPerson(tenantId, personId, workflowId, userId)),
    );

    const refused = attempts.filter((a): a is PromiseRejectedResult => a.status === 'rejected');
    expect(refused).toHaveLength(4);
    for (const { reason } of refused) {
      expect(reason).toMatchObject({ message: 'This person is already enrolled in this automation.' });
    }
    const active = await db
      .selectFrom('workflow_enrollments')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'active')
      .execute();
    expect(active).toHaveLength(1);
  });

  it('should throw BAD_REQUEST when the workflow has no steps', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId });

    await expect(controller.enrollPerson(tenantId, personId, workflowId, userId)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'This automation has no steps yet. Add a step first.',
    });
  });

  it('should enroll a matching person when triggerWorkflow finds an active workflow with no event filter', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId, triggerType: 'tag_added', status: 'active' });
    await seedStep(db, { tenantId, workflowId });

    await controller.triggerWorkflow(tenantId, personId, 'tag_added', null);

    const enrollment = await db
      .selectFrom('workflow_enrollments')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('workflow_id', '=', workflowId)
      .where('person_id', '=', personId)
      .executeTakeFirst();

    expect(enrollment).toBeDefined();
    expect(enrollment?.status).toBe('active');
    expect(enrollment?.person_id).toBe(personId);
    expect(enrollment?.current_step_number).toBe(1);
  });

  it('enrolls nobody while the plan of the workspace has no automations', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId, triggerType: 'contact_created' });
    await seedStep(db, { tenantId, workflowId });
    const enrolled = () => controller.getEnrollmentCounts(tenantId, workflowId);

    await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', tenantId).execute();
    await controller.triggerWorkflow(tenantId, personId, 'contact_created', null);
    expect((await enrolled()).total).toBe(0);

    await db.updateTable('tenants').set({ subscription_plan: 'grassroots' }).where('id', '=', tenantId).execute();
    await controller.triggerWorkflow(tenantId, personId, 'contact_created', null);
    expect((await enrolled()).total).toBe(1);
  });

  it('enrolls people in a demo workspace, whose plan is free', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId, triggerType: 'contact_created' });
    await seedStep(db, { tenantId, workflowId });
    await db
      .updateTable('tenants')
      .set({ subscription_plan: 'free', demo_mode_at: new Date() })
      .where('id', '=', tenantId)
      .execute();
    await controller.triggerWorkflow(tenantId, personId, 'contact_created', null);
    expect((await controller.getEnrollmentCounts(tenantId, workflowId)).total).toBe(1);
  });

  it('should not enroll anyone when triggerWorkflow finds no matching active workflow', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    // Seed a workflow with a *different* trigger type so it should not match.
    await seedWorkflow(db, { tenantId, userId, triggerType: 'manual', status: 'active' });

    await controller.triggerWorkflow(tenantId, personId, 'tag_added', null);

    const enrollment = await db
      .selectFrom('workflow_enrollments')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .executeTakeFirst();

    expect(enrollment).toBeUndefined();
  });

  it('should enroll a person into the specialized new_subscriber workflow when they subscribe', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId, triggerType: 'new_subscriber', status: 'active' });
    await seedStep(db, { tenantId, workflowId });

    // Consent is a campaign_subscriptions write (§15), not a tag attach.
    await controller.triggerSubscriptionChanged(tenantId, personId, 'subscribed');

    const enrollment = await db
      .selectFrom('workflow_enrollments')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('workflow_id', '=', workflowId)
      .where('person_id', '=', personId)
      .executeTakeFirst();

    expect(enrollment).toBeDefined();
    expect(enrollment?.status).toBe('active');
    expect(enrollment?.person_id).toBe(personId);
    expect(enrollment?.current_step_number).toBe(1);
  });

  it('should replace all steps and log update activity on saveSteps', async () => {
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    await seedStep(db, { tenantId, workflowId, stepNumber: 1 });

    const result = await controller.saveSteps(
      tenantId,
      workflowId,
      [
        // Spec §16: only a `wait` step carries a delay; action steps (send_email) do not.
        { kind: 'wait', delay_days: 2, delay_unit: 'hours' },
        { kind: 'send_email', delay_days: 0, delay_unit: 'days', subject: 'Step B' },
      ],
      userId,
    );

    expect(result).toEqual({ success: true });

    const steps = await db
      .selectFrom('workflow_steps')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('workflow_id', '=', workflowId)
      .orderBy('step_number', 'asc')
      .execute();

    expect(steps).toHaveLength(2);
    expect(steps[0].kind).toBe('wait');
    expect(steps[0].delay_days).toBe(2);
    expect(steps[0].delay_unit).toBe('hours');
    expect(steps[1].kind).toBe('send_email');
    expect(steps[1].subject).toBe('Step B');
    expect(steps[1].step_number).toBe(2);

    const activity = await db
      .selectFrom('user_activity')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'workflows')
      .where('activity', '=', 'update')
      .executeTakeFirst();
    expect(activity).toBeDefined();
    expect(activity?.entity_id).toBe(workflowId);
    expect(activity?.user_id).toBe(userId);
  });

  it('should throw NOT_FOUND from saveSteps when the workflow does not exist', async () => {
    await expect(controller.saveSteps(tenantId, '999999999', [], userId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'We couldn’t find that automation. It may have been deleted.',
    });
  });

  describe('saving the settings and the steps together', () => {
    const wait = { kind: 'wait' as const, delay_days: 1, delay_unit: 'days' as const };
    const unfinished = {
      kind: 'send_email' as const,
      subject: 'Welcome',
      html_content: '<p>Thank you.</p><p><a href="https://example.com">Donate</a></p>',
    };
    const workflows = () => db.selectFrom('workflows').selectAll().where('tenant_id', '=', tenantId).execute();
    const newRow = (over: Record<string, unknown> = {}) => ({
      tenant_id: tenantId,
      name: 'Welcome series',
      trigger_type: 'manual' as const,
      status: 'draft' as const,
      createdby_id: userId,
      updatedby_id: userId,
      ...over,
    });

    it('creates the automation with its steps', async () => {
      const { id } = await controller.addWithSteps(newRow(), [wait], userId);

      expect((await workflows()).map((row: any) => [String(row.id), row.name])).toEqual([[id, 'Welcome series']]);
      expect(await controller.getSteps(tenantId, id)).toHaveLength(1);
    });

    it('creates nothing when a step cannot be stored', async () => {
      // The table allows only the known kinds, so this step is refused after the automation is added.
      const broken = { ...wait, kind: 'not a kind' as 'wait' };
      await expect(controller.addWithSteps(newRow(), [wait, broken], userId)).rejects.toThrow();
      expect(await workflows()).toEqual([]);
    });

    it('creates nothing when it would be on with an email that cannot be sent', async () => {
      await expect(controller.addWithSteps(newRow({ status: 'active' }), [unfinished], userId)).rejects.toThrow(
        /deliverability score/,
      );
      expect(await workflows()).toEqual([]);
    });

    describe('turning on an automation that is not finished', () => {
      const tag = (tag_id: string | null) => ({ kind: 'add_tag' as const, config: { tag_id } });
      const placeholder = {
        kind: 'send_email' as const,
        subject: 'Welcome',
        html_content: WORKFLOW_EMAIL_PLACEHOLDER.html,
        plain_text_content: WORKFLOW_EMAIL_PLACEHOLDER.text,
      };

      it.each([
        ['no steps', [], /at least one step/],
        ['a tag step without a tag', [wait, tag(null)], /Step 2 is not finished\. Choose the tag/],
        ['the text an email step opens with', [placeholder], /Step 1 is not finished\. Write the message/],
        ['an email without a subject', [{ ...unfinished, subject: '' }], /Step 1 is not finished\. Enter a subject/],
      ])('is refused with %s, by the editor and by the switch in the list', async (_what, steps, message) => {
        await expect(controller.addWithSteps(newRow({ status: 'active' }), steps, userId)).rejects.toThrow(message);
        expect(await workflows()).toEqual([]);

        const { id } = await controller.addWithSteps(newRow(), steps, userId);
        await expect(controller.setStatus(tenantId, id, 'active', userId)).rejects.toThrow(message);
        await expect(
          controller.updateWithSteps({ tenant_id: tenantId, id, row: { status: 'active' } }, steps, userId),
        ).rejects.toThrow(message);
        expect((await workflows())[0].status).toBe('draft');
      });

      it('is allowed once the step is filled in', async () => {
        const { id } = await controller.addWithSteps(newRow(), [tag(null)], userId);
        await controller.updateWithSteps({ tenant_id: tenantId, id, row: { status: 'active' } }, [tag('7')], userId);
        expect((await workflows())[0].status).toBe('active');
      });
    });

    it('updates both, and logs who did it', async () => {
      const id = await seedWorkflow(db, { tenantId, userId });
      await controller.updateWithSteps(
        { tenant_id: tenantId, id, row: { name: 'Renamed', updatedby_id: userId } },
        [wait, wait],
        userId,
      );

      expect((await workflows())[0].name).toBe('Renamed');
      expect(await controller.getSteps(tenantId, id)).toHaveLength(2);
      const log = await db.selectFrom('user_activity').selectAll().where('tenant_id', '=', tenantId).execute();
      expect(log.filter((row: any) => row.activity === 'update')).toHaveLength(2);
    });

    it('keeps the old settings and steps when either part is refused', async () => {
      const id = await seedWorkflow(db, { tenantId, userId });
      await seedStep(db, { tenantId, workflowId: id, stepNumber: 1 });
      const [before] = await workflows();
      const save = (row: Record<string, unknown>, steps: any[]) =>
        controller.updateWithSteps({ tenant_id: tenantId, id, row: { updatedby_id: userId, ...row } }, steps, userId);

      await expect(save({ name: 'Renamed' }, [])).rejects.toThrow(/remove every step/);
      await expect(save({ name: 'Renamed', status: 'active' }, [unfinished])).rejects.toThrow(/deliverability score/);
      // The settings are refused by the database after the steps were replaced.
      await expect(save({ name: null }, [wait, wait])).rejects.toThrow();

      expect((await workflows())[0]).toEqual(before);
      expect(await controller.getSteps(tenantId, id)).toHaveLength(1);
    });

    it('replaces the steps of this automation and of no other', async () => {
      const [id, other] = [await seedWorkflow(db, { tenantId, userId }), await seedWorkflow(db, { tenantId, userId })];
      await seedStep(db, { tenantId, workflowId: id, stepNumber: 1 });
      await seedStep(db, { tenantId, workflowId: other, stepNumber: 1 });

      await controller.updateWithSteps(
        { tenant_id: tenantId, id, row: { updatedby_id: userId } },
        [wait, wait],
        userId,
      );

      expect(await controller.getSteps(tenantId, id)).toHaveLength(2);
      expect(await controller.getSteps(tenantId, other)).toHaveLength(1);
    });

    // A win-back email asks people who went quiet: as "relationship" it would also go to those who never subscribed.
    it('keeps a win-back automation marketing, whatever is sent', async () => {
      const id = await seedWorkflow(db, { tenantId, userId });
      const row = { trigger_type: 'supporter_lapsed', trigger_event_id: '90', message_class: 'relationship' } as const;
      await controller.updateWithSteps(
        { tenant_id: tenantId, id, row: { ...row, updatedby_id: userId } },
        [wait],
        userId,
      );
      expect((await workflows())[0].message_class).toBe('marketing');
    });

    it('refuses an automation of another workspace', async () => {
      await expect(
        controller.updateWithSteps({ tenant_id: tenantId, id: '999999999', row: { name: 'x' } }, [wait], userId),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  it('should cancel an active enrollment', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    const enrollmentId = rand();
    await db
      .insertInto('workflow_enrollments')
      .values({
        id: enrollmentId,
        tenant_id: tenantId,
        workflow_id: workflowId,
        person_id: personId,
        status: 'active',
        current_step_number: 1,
      })
      .execute();

    const result = await controller.cancelEnrollment(tenantId, enrollmentId, userId);
    expect(result).toEqual({ success: true });

    const updated = await db
      .selectFrom('workflow_enrollments')
      .selectAll()
      .where('id', '=', enrollmentId)
      .executeTakeFirstOrThrow();
    expect(updated.status).toBe('cancelled');
    expect(updated.next_run_at).toBeNull();
  });

  it('cancels one enrollment and leaves the others running', async () => {
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    const nextRun = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const enroll = async (): Promise<string> => {
      const id = rand();
      await db
        .insertInto('workflow_enrollments')
        .values({
          id,
          tenant_id: tenantId,
          workflow_id: workflowId,
          person_id: await seedPerson(db, { tenantId, campaignId, householdId, userId }),
          status: 'active',
          current_step_number: 1,
          next_run_at: nextRun,
        })
        .execute();
      return id;
    };
    const [cancelled, other] = [await enroll(), await enroll()];

    await controller.cancelEnrollment(tenantId, cancelled, userId);

    const rows = await db
      .selectFrom('workflow_enrollments')
      .select(['id', 'status', 'next_run_at'])
      .where('tenant_id', '=', tenantId)
      .execute();
    const stateOf = (id: string) => rows.find((row) => String(row.id) === id);
    expect(rows).toHaveLength(2);
    expect(stateOf(cancelled)).toMatchObject({ status: 'cancelled', next_run_at: null });
    expect(stateOf(other)).toMatchObject({ status: 'active', next_run_at: nextRun });
  });

  it('refuses an email that scores too low while the automation is on, and saves it while paused', async () => {
    const unfinished = [
      {
        kind: 'send_email' as const,
        subject: 'Welcome',
        html_content: '<p>Thank you.</p><p><a href="https://example.com">Donate</a></p>',
      },
    ];
    const activeId = await seedWorkflow(db, { tenantId, userId, status: 'active' });
    await expect(controller.saveSteps(tenantId, activeId, unfinished, userId)).rejects.toThrow(
      /Step 1 cannot be used while this automation is on.*deliverability score/,
    );
    expect(await controller.getSteps(tenantId, activeId)).toHaveLength(0);

    await controller.setStatus(tenantId, activeId, 'paused', userId);
    await controller.saveSteps(tenantId, activeId, unfinished, userId);
    expect(await controller.getSteps(tenantId, activeId)).toHaveLength(1);
    await expect(controller.setStatus(tenantId, activeId, 'active', userId)).rejects.toThrow(/deliverability score/);
  });

  it('should throw NOT_FOUND when cancelling a missing enrollment', async () => {
    await expect(controller.cancelEnrollment(tenantId, '999999999', userId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'We couldn’t find that person in this automation.',
    });
  });

  it('should throw BAD_REQUEST when cancelling an enrollment that is not active', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    const enrollmentId = rand();
    await db
      .insertInto('workflow_enrollments')
      .values({
        id: enrollmentId,
        tenant_id: tenantId,
        workflow_id: workflowId,
        person_id: personId,
        status: 'completed',
        current_step_number: 1,
      })
      .execute();

    await expect(controller.cancelEnrollment(tenantId, enrollmentId, userId)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'This person has already left or finished the automation.',
    });
  });

  it('should list enrollments with joined person details via getEnrollments', async () => {
    const personId = await seedPerson(db, { tenantId, campaignId, householdId, userId });
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    await db
      .insertInto('workflow_enrollments')
      .values({
        id: rand(),
        tenant_id: tenantId,
        workflow_id: workflowId,
        person_id: personId,
        status: 'active',
        current_step_number: 1,
      })
      .execute();

    const enrollments = await controller.getEnrollments(tenantId, workflowId);

    expect(enrollments).toHaveLength(1);
    expect(enrollments[0].person_id).toBe(personId);
    expect((enrollments[0] as any).person_first_name).toBe('Wanda');
  });

  // P1:FE-3. The list answers one page of rows, so the editor needs the totals from the server.
  it('counts every enrollment of the automation, and the active ones, whatever the page size', async () => {
    const workflowId = await seedWorkflow(db, { tenantId, userId });
    const otherWorkflowId = await seedWorkflow(db, { tenantId, userId });
    const enroll = (workflow_id: string, person_id: string, status: string) =>
      db
        .insertInto('workflow_enrollments')
        .values({ id: rand(), tenant_id: tenantId, workflow_id, person_id, status, current_step_number: 1 })
        .execute();
    for (const status of ['active', 'active', 'completed', 'cancelled', 'exited']) {
      await enroll(workflowId, await seedPerson(db, { tenantId, campaignId, householdId, userId }), status);
    }
    await enroll(otherWorkflowId, await seedPerson(db, { tenantId, campaignId, householdId, userId }), 'active');

    expect(await controller.getEnrollments(tenantId, workflowId, { startRow: 0, endRow: 2 })).toHaveLength(2);
    expect(await controller.getEnrollmentCounts(tenantId, workflowId)).toEqual({ total: 5, active: 2 });
    expect(await controller.getEnrollmentCounts('1', workflowId)).toEqual({ total: 0, active: 0 });
  });

  it('should resolve creator/updater names on getOneById', async () => {
    const workflowId = await seedWorkflow(db, { tenantId, userId });

    const workflow = await controller.getOneById({ tenant_id: tenantId, id: workflowId });

    expect(workflow).toBeDefined();
    expect(workflow).toMatchObject({ id: workflowId, tenant_id: tenantId });
    expect((workflow as any).created_by_name).toBe('Test User');
    expect((workflow as any).updated_by_name).toBe('Test User');
  });
});

describe('WorkflowsController — date_arrives activation guard', () => {
  const controller = new WorkflowsController();
  const db = getDb();
  let tenantId: string;
  let userId: string;
  let campaignId: string;

  beforeEach(async () => {
    const seed = await seedTenantAndUser(db);
    tenantId = seed.tenantId;
    userId = seed.userId;
    campaignId = seed.campaignId;
  });

  afterEach(async () => {
    await cleanTenant(db, tenantId);
  });

  const validConfig = () => JSON.stringify({ days_before: 14, campaign_id: campaignId, list_id: '1' });

  function row(overrides: Record<string, unknown>) {
    return {
      tenant_id: tenantId,
      name: `Date wf ${rand()}`,
      trigger_type: 'date_arrives',
      createdby_id: userId,
      updatedby_id: userId,
      ...overrides,
    } as Parameters<WorkflowsController['add']>[0];
  }

  it('refuses to CREATE an active date_arrives workflow without a valid config', async () => {
    await expect(controller.add(row({ status: 'active', trigger_event_id: null }))).rejects.toThrow(
      /campaign, a days-before value and a list/,
    );
    await expect(controller.add(row({ status: 'active', trigger_event_id: 'not json' }))).rejects.toThrow(
      /campaign, a days-before value and a list/,
    );
  });

  it('allows an unconfigured DRAFT (built later) and a configured ACTIVE one', async () => {
    const draft = await controller.add(row({ status: 'draft', trigger_event_id: null }));
    expect(draft).toBeDefined();
    expect(draft).toMatchObject({ tenant_id: tenantId, status: 'draft', trigger_type: 'date_arrives' });
    expect((draft as { trigger_event_id: unknown }).trigger_event_id).toBeNull();
    const active = await controller.add(row({ status: 'active', trigger_event_id: validConfig() }));
    expect(active).toBeDefined();
    expect(active).toMatchObject({ tenant_id: tenantId, status: 'active', trigger_type: 'date_arrives' });
    expect(JSON.parse(String((active as { trigger_event_id: unknown }).trigger_event_id))).toEqual({
      days_before: 14,
      campaign_id: campaignId,
      list_id: '1',
    });
  });

  it('refuses a bare status flip to active while the stored config is missing', async () => {
    const draft = await controller.add(row({ status: 'draft', trigger_event_id: null }));
    await expect(
      controller.update({ tenant_id: tenantId, id: String((draft as { id: unknown }).id), row: { status: 'active' } }),
    ).rejects.toThrow(/campaign, a days-before value and a list/);
  });

  it('refuses the list page’s status switch while the stored config is missing', async () => {
    const draft = await controller.add(row({ status: 'draft', trigger_event_id: null }));
    const id = String((draft as { id: unknown }).id);
    await expect(controller.setStatus(tenantId, id, 'active', userId)).rejects.toThrow(
      /campaign, a days-before value and a list/,
    );
    await expect(controller.setStatus(tenantId, id, 'paused', userId)).resolves.toMatchObject({ status: 'paused' });
  });

  it('lets the same flip through once the stored config is valid', async () => {
    const draft = await controller.add(row({ status: 'draft', trigger_event_id: validConfig() }));
    const updated = await controller.update({
      tenant_id: tenantId,
      id: String((draft as { id: unknown }).id),
      row: { status: 'active' },
    });
    expect(updated).toBeDefined();
    expect(updated).toMatchObject({ id: (draft as { id: unknown }).id, tenant_id: tenantId, status: 'active' });
  });
});

// C4:MAIL-6. The daily check uses at least 7 days, so a saved 3 ran as 7 and the page kept showing 3.
describe('WorkflowsController — days of a "Supporter goes quiet" automation', () => {
  const controller = new WorkflowsController();
  const db = getDb();
  const refusal = 'Enter a whole number of days from 7 to 730.';
  let tenantId: string;
  let userId: string;

  beforeEach(async () => {
    ({ tenantId, userId } = await seedTenantAndUser(db));
  });

  afterEach(async () => {
    await cleanTenant(db, tenantId);
  });

  const add = (trigger_event_id: string | null, trigger_type = 'supporter_lapsed') =>
    controller.add({
      tenant_id: tenantId,
      name: `Quiet ${rand()}`,
      trigger_type,
      trigger_event_id,
      createdby_id: userId,
      updatedby_id: userId,
    } as Parameters<WorkflowsController['add']>[0]);

  it.each(['3', '6', '0', '-7', '731', '30.5', 'soon', '7 days'])('refuses to save %s', async (days) => {
    await expect(add(days)).rejects.toThrow(refusal);
  });

  it.each(['7', '90', '730', null])('control: saves %s', async (days) => {
    await expect(add(days)).resolves.toMatchObject({ trigger_event_id: days });
  });

  it('leaves the target of other triggers alone', async () => {
    await expect(add('3', 'tag_added')).resolves.toMatchObject({ trigger_event_id: '3' });
  });

  it('refuses an update that sets a number outside the range, whichever field it sends', async () => {
    const quiet = await seedWorkflow(db, { tenantId, userId, triggerType: 'supporter_lapsed', triggerEventId: '90' });
    const tagged = await seedWorkflow(db, { tenantId, userId, triggerType: 'tag_added', triggerEventId: '3' });
    const update = (id: string, row: Parameters<WorkflowsController['update']>[0]['row']) =>
      controller.update({ tenant_id: tenantId, id, row });

    await expect(update(quiet, { trigger_event_id: '5' })).rejects.toThrow(refusal);
    await expect(update(tagged, { trigger_type: 'supporter_lapsed' })).rejects.toThrow(refusal);
    await expect(update(quiet, { trigger_event_id: '30' })).resolves.toMatchObject({ trigger_event_id: '30' });
  });

  it('still renames and pauses an automation that holds an older number outside the range', async () => {
    const id = await seedWorkflow(db, { tenantId, userId, triggerType: 'supporter_lapsed', triggerEventId: '3' });
    await expect(
      controller.update({ tenant_id: tenantId, id, row: { name: 'Renamed', status: 'paused' } }),
    ).resolves.toMatchObject({ name: 'Renamed', status: 'paused', trigger_event_id: '3' });
  });
});
