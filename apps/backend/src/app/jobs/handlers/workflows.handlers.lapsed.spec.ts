import type { Transaction } from 'kysely';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The daily scan queues its own next run, which is not what these tests are about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';
import { WorkflowsController } from '../../modules/workflows/controller';
import { handleDetectLapsedSupporters } from './workflows.handlers';

const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);
const onlyFirstName = (value: string) => ({
  kind: 'group',
  conjunction: 'AND',
  rules: [{ kind: 'rule', field: 'first_name', op: 'is', value }],
});

/**
 * The daily "Supporter goes quiet" scan (sweep findings mail-jobs-2 and mail-jobs-6). It enrolled
 * people in other automations on the same trigger, and it took the first 500 quiet people without
 * looking at the automation's conditions.
 */
describe('handleDetectLapsedSupporters', () => {
  const ctx = useTestTransaction();
  // Untyped on purpose: the insert types require every column that has a database default.
  let trx: any;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let audit: { createdby_id: string; updatedby_id: string };

  beforeEach(async () => {
    trx = ctx.trx as Transaction<Models>;
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    householdId = rand();
    audit = { createdby_id: userId, updatedby_id: userId };
    await trx
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Lapsed scan', subscription_plan: 'grassroots' })
      .execute();
    await trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `lapsed-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'Owner',
        verified: true,
        ...audit,
      })
      .execute();
    await trx.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await trx
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...audit })
      .execute();
    await trx
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...audit })
      .execute();
  });

  /** Subscribed long ago, no opens or clicks since. Returned in id order. */
  async function addQuietPeople(firstName: string, count: number): Promise<string[]> {
    const people: { id: string; email: string }[] = await trx
      .insertInto('persons')
      .values(
        Array.from({ length: count }, (_, i) => ({
          tenant_id: tenantId,
          campaign_id: campaignId,
          household_id: householdId,
          first_name: firstName,
          email: `${firstName.toLowerCase()}-${i}-${tenantId}@example.com`,
          ...audit,
        })),
      )
      .returning(['id', 'email'])
      .execute();
    await trx
      .insertInto('campaign_subscriptions')
      .values(
        people.map((p) => ({
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: p.id,
          email: p.email,
          status: 'subscribed',
          consent_at: daysAgo(400),
          ...audit,
        })),
      )
      .execute();
    return people.map((p) => String(p.id));
  }

  async function addWorkflow(conditions: object | null): Promise<string> {
    const id = rand();
    await trx
      .insertInto('workflows')
      .values({
        id,
        tenant_id: tenantId,
        name: 'Win back',
        trigger_type: 'supporter_lapsed',
        trigger_event_id: '90',
        status: 'active',
        conditions: conditions ? JSON.stringify(conditions) : null,
        ...audit,
      })
      .execute();
    await trx
      .insertInto('workflow_steps')
      .values({
        tenant_id: tenantId,
        workflow_id: id,
        step_number: 1,
        kind: 'wait',
        config: '{}',
        delay_days: 5,
        delay_unit: 'days',
      })
      .execute();
    return id;
  }

  async function enrolledIn(workflowId: string): Promise<string[]> {
    const rows = await trx
      .selectFrom('workflow_enrollments')
      .select('person_id')
      .where('tenant_id', '=', tenantId)
      .where('workflow_id', '=', workflowId)
      .execute();
    return rows.map((r: { person_id: unknown }) => String(r.person_id));
  }

  it('enrolls nobody while automations do not run in the workspace', async () => {
    const [pat] = await addQuietPeople('Pat', 1);
    const workflowId = await addWorkflow(null);
    const setTenant = (values: object) => trx.updateTable('tenants').set(values).where('id', '=', tenantId).execute();

    await setTenant({ subscription_plan: 'free' });
    await handleDetectLapsedSupporters(ctx.trx);
    expect(await enrolledIn(workflowId)).toEqual([]);

    await setTenant({ subscription_plan: 'grassroots' });
    await handleDetectLapsedSupporters(ctx.trx);
    expect(await enrolledIn(workflowId)).toEqual([pat]);
  });

  it('goes on with the next automation when one cannot be scanned', async () => {
    const [pat] = await addQuietPeople('Pat', 1);
    const automations = [await addWorkflow(null), await addWorkflow(null)];
    const enroll = vi.spyOn(WorkflowsController.prototype, 'enrollIfConditionsMet');
    enroll.mockRejectedValueOnce(new Error('The first automation is broken'));

    await handleDetectLapsedSupporters(ctx.trx);
    enroll.mockRestore();

    const enrolled = [...(await enrolledIn(automations[0] ?? '')), ...(await enrolledIn(automations[1] ?? ''))];
    expect(enrolled).toEqual([pat]);
  });

  it('enrolls a person in the scanned automation only, not in another one they recently finished', async () => {
    const [pat] = await addQuietPeople('Pat', 1);
    const failing = await addWorkflow(onlyFirstName('Sam'));
    const passing = await addWorkflow(onlyFirstName('Pat'));
    await trx
      .insertInto('workflow_enrollments')
      .values({
        tenant_id: tenantId,
        workflow_id: passing,
        person_id: pat,
        status: 'completed',
        current_step_number: 1,
        created_at: daysAgo(10),
      })
      .execute();

    await handleDetectLapsedSupporters(ctx.trx);

    expect(await enrolledIn(passing)).toEqual([pat]);
    expect(await enrolledIn(failing)).toEqual([]);
  });

  it('enrolls once a person who meets the conditions and was not enrolled before', async () => {
    const [pat] = await addQuietPeople('Pat', 1);
    const failing = await addWorkflow(onlyFirstName('Sam'));
    const passing = await addWorkflow(onlyFirstName('Pat'));

    await handleDetectLapsedSupporters(ctx.trx);
    await handleDetectLapsedSupporters(ctx.trx);

    expect(await enrolledIn(passing)).toEqual([pat]);
    expect(await enrolledIn(failing)).toEqual([]);
  });

  it('continues with the other people when one still has an older active enrollment', async () => {
    const [first, second] = await addQuietPeople('Pat', 2);
    const workflowId = await addWorkflow(null);
    await trx
      .insertInto('workflow_enrollments')
      .values({
        tenant_id: tenantId,
        workflow_id: workflowId,
        person_id: first,
        status: 'active',
        current_step_number: 1,
        created_at: daysAgo(300),
      })
      .execute();

    await handleDetectLapsedSupporters(ctx.trx);

    expect((await enrolledIn(workflowId)).sort()).toEqual([first, second].sort());
  });

  it('finds the one matching person behind 501 quiet people who fail the conditions', async () => {
    await addQuietPeople('Other', 501);
    const [match] = await addQuietPeople('Pat', 1);
    const workflowId = await addWorkflow(onlyFirstName('Pat'));

    await handleDetectLapsedSupporters(ctx.trx);

    expect(await enrolledIn(workflowId)).toEqual([match]);
  });

  it('enrolls at most 500 people in one run and the rest in the next', async () => {
    await addQuietPeople('Pat', 501);
    const workflowId = await addWorkflow(onlyFirstName('Pat'));

    await handleDetectLapsedSupporters(ctx.trx);
    expect(await enrolledIn(workflowId)).toHaveLength(500);

    await handleDetectLapsedSupporters(ctx.trx);
    expect(new Set(await enrolledIn(workflowId)).size).toBe(501);
  });

  // A05-7: the webhook stores opens and clicks of automation emails on workflow_runs only.
  it.each([
    ['clicked yesterday', { opened_at: daysAgo(1), clicked_at: daysAgo(1) }, false],
    ['opened yesterday', { opened_at: daysAgo(1), clicked_at: null }, false],
    ['opened before the window', { opened_at: daysAgo(120), clicked_at: null }, true],
    ['not opened', { opened_at: null, clicked_at: null }, true],
  ])('a person who has an automation email %s: enrolled', async (_name, engagement, expected) => {
    const [reader, quiet] = (await addQuietPeople('Pat', 2)) as [string, string];
    const series = rand();
    await trx
      .insertInto('workflows')
      .values({ id: series, tenant_id: tenantId, name: 'Welcome', trigger_type: 'manual', status: 'active', ...audit })
      .execute();
    await trx
      .insertInto('workflow_runs')
      .values({
        tenant_id: tenantId,
        workflow_id: series,
        person_id: reader,
        step_number: 1,
        step_kind: 'send_email',
        status: 'success',
        ...engagement,
      })
      .execute();
    const winBack = await addWorkflow(null);

    await handleDetectLapsedSupporters(ctx.trx);

    const enrolled = await enrolledIn(winBack);
    expect(enrolled).toContain(quiet);
    expect(enrolled.includes(reader)).toBe(expected);
  });

  it('leaves out people who gave, sent in a form or came to an event, though they read no email', async () => {
    const [giver, longAgo, guest, noShow, writer, quiet] = await addQuietPeople('Dana', 6);
    const gift = (person_id: string | undefined, days: number) => ({
      tenant_id: tenantId,
      campaign_id: campaignId,
      person_id,
      amount: 1000,
      status: 'succeeded',
      created_at: daysAgo(days),
    });
    await trx
      .insertInto('donations')
      .values([gift(giver, 10), gift(longAgo, 200)])
      .execute();
    const eventId = rand();
    await trx
      .insertInto('events')
      .values({
        id: eventId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Rally',
        slug: `rally-${eventId}`,
        start_time: daysAgo(20),
        end_time: daysAgo(19),
        ...audit,
      })
      .execute();
    const registration = (person_id: string | undefined, status: string) => ({
      tenant_id: tenantId,
      event_id: eventId,
      person_id,
      status,
      created_at: daysAgo(120),
      ...audit,
    });
    await trx
      .insertInto('event_registrations')
      .values([registration(guest, 'attended'), registration(noShow, 'no_show')])
      .execute();
    const form = await trx
      .insertInto('web_forms')
      .values({ tenant_id: tenantId, campaign_id: campaignId, name: 'Survey', slug: `survey-${rand()}`, ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('form_submissions')
      .values({ tenant_id: tenantId, form_id: form.id, person_id: writer, answers: '{}' })
      .execute();

    const workflowId = await addWorkflow(null);
    await handleDetectLapsedSupporters(trx);
    expect([...(await enrolledIn(workflowId))].sort()).toEqual([longAgo, noShow, quiet].sort());
  });
});
