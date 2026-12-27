import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The automation job queues its own next run; that is not what these tests are about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

import { BaseRepository } from '../../lib/base.repo';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import {
  addAutomation,
  addPeople,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { DonationsService } from '../../modules/donations/services/donations.service';
import { handleProcessDripWorkflows } from './workflows.handlers';

useExclusiveDbLock(DB_TEST_LOCKS.DUE_ENROLLMENTS);

/**
 * E1:EV-08, D3:money-7. The goal "They donate" compared the date the gift was received, which staff
 * type, with the time the person entered the sequence. A cheque dated yesterday and entered today did
 * not end a sequence that began this morning, and the donor was asked again.
 */
describe('the "They donate" goal', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const HOUR_MS = 60 * 60 * 1000;
  const hoursAgo = (hours: number): Date => new Date(Date.now() - hours * HOUR_MS);
  let w: AutomationWorkspace;
  let personId: string;
  let workflowId: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    [personId] = (await addPeople(w, 'Dana')) as [string];
    workflowId = await addAutomation(w, { trigger_type: 'manual', exit_conditions: ['donated'] });
  });

  afterEach(async () => {
    await removeWorkspace(w);
  });

  const enter = (enrolled_at: Date): Promise<unknown> =>
    db
      .insertInto('workflow_enrollments')
      .values({
        tenant_id: w.tenantId,
        workflow_id: workflowId,
        person_id: personId,
        current_step_number: 1,
        enrolled_at,
        next_run_at: new Date('1990-01-01T00:00:00Z'),
      })
      .execute();

  const recordGift = (receivedAt?: Date): Promise<unknown> =>
    new DonationsService().recordSuccessfulDonation(
      w.tenantId,
      personId,
      5000,
      `goal-${personId}`,
      'ON',
      'CA',
      w.userId,
      undefined,
      'check',
      w.campaignId,
      null,
      null,
      receivedAt,
    );

  async function statusAfterRun(): Promise<string> {
    await handleProcessDripWorkflows(db);
    const row = await db
      .selectFrom('workflow_enrollments')
      .select('status')
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
    return row.status;
  }

  it('control: a gift dated today ends the sequence', async () => {
    await enter(hoursAgo(1));
    await recordGift();
    expect(await statusAfterRun()).toBe('exited');
  });

  it('a gift entered during the sequence and dated before it ends the sequence', async () => {
    await enter(hoursAgo(1));
    await recordGift(hoursAgo(24));
    expect(await statusAfterRun()).toBe('exited');
  });

  it('control: a gift entered before the sequence began does not end it', async () => {
    await recordGift(hoursAgo(24));
    await enter(new Date());
    // The only step is a wait, so a sequence that is not ended by the goal is complete after it.
    expect(await statusAfterRun()).toBe('completed');
  });
});

describe('the goals "They open an email" and "They click an email"', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  let w: AutomationWorkspace;
  let people: string[];

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    people = await addPeople(w, 'Dana', 2);
  });

  afterEach(async () => {
    await removeWorkspace(w);
  });

  /** Both people are in the sequence and received its email; only the first one did `engagement`. */
  async function statusesAfter(goal: string, engagement: object): Promise<string[]> {
    const workflowId = await addAutomation(w, { trigger_type: 'manual', exit_conditions: [goal] });
    for (const [index, person_id] of people.entries()) {
      const { id } = await db
        .insertInto('workflow_enrollments')
        .values({
          tenant_id: w.tenantId,
          workflow_id: workflowId,
          person_id,
          current_step_number: 1,
          next_run_at: new Date('1990-01-01T00:00:00Z'),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('workflow_runs')
        .values({
          tenant_id: w.tenantId,
          workflow_id: workflowId,
          enrollment_id: id,
          person_id,
          step_number: 1,
          step_kind: 'send_email',
          status: 'success',
          ...(index === 0 ? engagement : {}),
        })
        .execute();
    }
    await handleProcessDripWorkflows(db);
    const rows: { status: string }[] = await db
      .selectFrom('workflow_enrollments')
      .select('status')
      .where('tenant_id', '=', w.tenantId)
      .orderBy('id')
      .execute();
    return rows.map((r) => r.status);
  }

  // The only step is a wait, so a sequence that is not ended by the goal is complete after it.
  it.each([
    { goal: 'opened_any_email', engagement: { opened_at: new Date() }, first: 'exited' },
    { goal: 'clicked_any_email', engagement: { clicked_at: new Date() }, first: 'exited' },
    { goal: 'clicked_any_email', engagement: { opened_at: new Date() }, first: 'completed' },
    { goal: 'opened_any_email', engagement: { clicked_at: new Date() }, first: 'completed' },
  ])('$goal after $engagement: $first, and never for the other person', async ({ goal, engagement, first }) => {
    expect(await statusesAfter(goal, engagement)).toEqual([first, 'completed']);
    // The page of the automation tells staff why the person left it.
    const exits = await db
      .selectFrom('workflow_runs')
      .select(['person_id', 'error'])
      .where('tenant_id', '=', w.tenantId)
      .where('step_kind', '=', 'exit')
      .execute();
    expect(exits).toEqual(first === 'exited' ? [{ person_id: people[0], error: expect.stringMatching(/email/i) }] : []);
  });
});
