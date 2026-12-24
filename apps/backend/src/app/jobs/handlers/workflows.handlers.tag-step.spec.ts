import type { Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The automation job queues its own next run; that is not what these tests are about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../lib/base.repo';
import type { AutomationSeed, AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import {
  addAutomation,
  addPeople,
  completeEnrollments,
  enrolledIn,
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { PersonsService } from '../../modules/persons/services/persons.service';
import { executeJob } from '../job-handlers';
import { handleProcessDripWorkflows } from './workflows.handlers';

useExclusiveDbLock(DB_TEST_LOCKS.DUE_ENROLLMENTS);

/**
 * S3:MAIL-4, E1:EV-03. A tag added by an "Add tag" step started no "Tag added" automation and was not
 * sent to Zapier. Owner decision 2026-12-23: it does both, only when the tag is new to the person.
 */
describe('the "Add tag" step', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  /** More rounds than any of the circles below can need. A circle without an end reaches it. */
  const MAX_ROUNDS = 12;
  let w: AutomationWorkspace;
  let personId: string;
  let vip: string;
  let donor: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    [personId] = (await addPeople(w, 'Dana')) as [string];
    [vip, donor] = [await addTag('vip'), await addTag('donor')];
    await db
      .insertInto('zapier_subscriptions')
      .values({ tenant_id: w.tenantId, event_type: 'person_tag_added', webhook_url: 'https://hooks.example.com/t' })
      .execute();
  });

  afterEach(async () => {
    await removeWorkspace(w);
  });

  async function addTag(name: string): Promise<string> {
    const id = randomId();
    await db
      .insertInto('tags')
      .values({ id, tenant_id: w.tenantId, name, type: 'issue', createdby_id: w.userId, updatedby_id: w.userId })
      .execute();
    return id;
  }

  const givesTag = (tag_id: string) => ({ kind: 'add_tag', config: { tag_id } });
  const onTag = (tag: string | null, steps?: AutomationSeed['steps']): Promise<string> =>
    addAutomation(w, { trigger_type: 'tag_added', trigger_event_id: tag, ...(steps ? { steps } : {}) });

  const enter = (workflow_id: string): Promise<unknown> =>
    db
      .insertInto('workflow_enrollments')
      .values({
        tenant_id: w.tenantId,
        workflow_id,
        person_id: personId,
        current_step_number: 1,
        next_run_at: new Date('1990-01-01T00:00:00Z'),
      })
      .execute();

  /** Puts the person in a new automation that adds the tag, and runs it. */
  async function runTagStep(tagId = vip): Promise<void> {
    await enter(await addAutomation(w, { trigger_type: 'manual', steps: [givesTag(tagId)] }));
    await handleProcessDripWorkflows(db);
  }

  async function giveTag(tag_id: string): Promise<void> {
    const by = { createdby_id: w.userId, updatedby_id: w.userId };
    await db
      .insertInto('map_peoples_tags')
      .values({ tenant_id: w.tenantId, person_id: personId, tag_id, ...by })
      .execute();
  }

  async function tagsOfPerson(): Promise<string[]> {
    const rows = await db
      .selectFrom('map_peoples_tags')
      .select('tag_id')
      .where('tenant_id', '=', w.tenantId)
      .where('person_id', '=', personId)
      .execute();
    return rows.map((r: { tag_id: unknown }) => String(r.tag_id)).sort();
  }

  async function queued(type: string): Promise<{ id: string; payload: any }[]> {
    const rows: { id: unknown; payload: any }[] = await db
      .selectFrom('background_jobs')
      .select(['id', 'payload'])
      .where('tenant_id', '=', w.tenantId)
      .where('status', '=', 'pending')
      .orderBy('id')
      .execute();
    return rows.filter((r) => r.payload.type === type).map((r) => ({ id: String(r.id), payload: r.payload }));
  }

  /** Runs the queued trigger jobs. Returns them. */
  async function runTriggerJobs() {
    const jobs = await queued('trigger_tag_added');
    for (const job of jobs) {
      await executeJob(job.payload, db, job.id);
      await db.updateTable('background_jobs').set({ status: 'completed' }).where('id', '=', job.id).execute();
    }
    return jobs;
  }

  /** Runs trigger jobs and automations in turn until no trigger job is left. Returns the number of rounds. */
  async function runUntilQuiet(): Promise<number> {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if ((await runTriggerJobs()).length === 0) return round;
      await handleProcessDripWorkflows(db);
    }
    return MAX_ROUNDS;
  }

  it('starts the "Tag added" automations for this tag and for any tag', async () => {
    const [forTag, forAny, forOther] = [await onTag(vip), await onTag(null), await onTag(donor)];
    await runTagStep();
    await runTriggerJobs();

    expect(await tagsOfPerson()).toEqual([vip]);
    expect(await enrolledIn(w, forTag)).toEqual([personId]);
    expect(await enrolledIn(w, forAny)).toEqual([personId]);
    expect(await enrolledIn(w, forOther)).toEqual([]);
  });

  it('tells Zapier once, with the name and type of the tag', async () => {
    await runTagStep();
    expect((await queued('zapier_trigger')).map((job) => job.payload.data)).toEqual([
      { person_id: personId, tag_name: 'vip', tag_type: 'issue' },
    ]);
  });

  it('starts nothing and tells Zapier nothing when the person has the tag already', async () => {
    await onTag(vip);
    await giveTag(vip);
    await runTagStep();
    expect(await queued('trigger_tag_added')).toEqual([]);
    expect(await queued('zapier_trigger')).toEqual([]);
  });

  it('does not start an automation twice when the queued job is run again', async () => {
    const forTag = await onTag(vip);
    await runTagStep();
    const [job] = await runTriggerJobs();
    await completeEnrollments(w);
    await executeJob(job?.payload, db, job?.id);
    expect(await enrolledIn(w, forTag)).toEqual([personId]);
  });

  it('leaves neither the tag nor a queued job when its transaction is rolled back', async () => {
    await onTag(vip);
    await enter(await addAutomation(w, { trigger_type: 'manual', steps: [givesTag(vip)] }));
    const { executeActionStep } = await import('./workflows.handlers');
    const step = await db
      .selectFrom('workflow_steps')
      .selectAll()
      .where('tenant_id', '=', w.tenantId)
      .where('kind', '=', 'add_tag')
      .executeTakeFirstOrThrow();
    const rolledBack = db.transaction().execute(async (trx: Transaction<Models>) => {
      await executeActionStep(trx, {
        tenantId: w.tenantId,
        workflowId: String(step.workflow_id),
        enrollmentId: '1',
        actorId: w.userId,
        person: { id: personId, email: null, first_name: 'Dana', last_name: null },
        step,
        messageClass: 'relationship',
      });
      throw new Error('later failure');
    });
    await expect(rolledBack).rejects.toThrow('later failure');
    expect(await tagsOfPerson()).toEqual([]);
    expect(await queued('trigger_tag_added')).toEqual([]);
    expect(await queued('zapier_trigger')).toEqual([]);
  });

  it('counts the tag as present when somebody else adds it at the same moment', async () => {
    await onTag(vip);
    const tagger = await addAutomation(w, { trigger_type: 'manual', steps: [givesTag(vip)] });
    await enter(tagger);
    const by = { createdby_id: w.userId, updatedby_id: w.userId };
    let automations: Promise<void> = Promise.resolve();
    await db.transaction().execute(async (trx: any) => {
      await trx
        .insertInto('map_peoples_tags')
        .values({ tenant_id: w.tenantId, person_id: personId, tag_id: vip, ...by })
        .execute();
      automations = handleProcessDripWorkflows(db);
      // Long enough for the step to reach its own insert, which waits for this transaction.
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    await automations;

    const run = await db
      .selectFrom('workflow_runs')
      .select(['status', 'error'])
      .where('tenant_id', '=', w.tenantId)
      .where('workflow_id', '=', tagger)
      .executeTakeFirstOrThrow();
    expect(run).toEqual({ status: 'success', error: null });
    expect(await queued('trigger_tag_added')).toEqual([]);
  });

  it('does not wait for a save of the automation that the tag starts', async () => {
    const forTag = await onTag(vip);
    await db.transaction().execute(async (saving: any) => {
      await saving
        .selectFrom('workflows')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', forTag)
        .forUpdate()
        .execute();
      await runTagStep();
      expect(await tagsOfPerson()).toEqual([vip]);
    });
    await runTriggerJobs();
    expect(await enrolledIn(w, forTag)).toEqual([personId]);
  });

  describe('automations that start each other', () => {
    const staffAddsVip = (): Promise<unknown> =>
      new PersonsService().attachTag(personId, 'vip', 'issue', {
        tenant_id: w.tenantId,
        user_id: w.userId,
        name: 'Sam Staff',
        session_id: 'sess',
        role: 'owner',
      });

    it('ends when two of them add each other’s tag', async () => {
      const vipGivesDonor = await onTag(vip, [givesTag(donor)]);
      const donorGivesVip = await onTag(donor, [givesTag(vip)]);
      await staffAddsVip();
      await handleProcessDripWorkflows(db);

      expect(await runUntilQuiet()).toBeLessThan(MAX_ROUNDS);
      expect(await enrolledIn(w, vipGivesDonor)).toEqual([personId]);
      expect(await enrolledIn(w, donorGivesVip)).toEqual([personId]);
      expect(await tagsOfPerson()).toEqual([vip, donor].sort());
    });

    it('does not start an "any tag" automation again by the tag it adds itself', async () => {
      const anyGivesDonor = await onTag(null, [givesTag(donor)]);
      await staffAddsVip();
      await handleProcessDripWorkflows(db);

      expect(await runUntilQuiet()).toBeLessThan(MAX_ROUNDS);
      expect(await tagsOfPerson()).toEqual([vip, donor].sort());
      expect(await enrolledIn(w, anyGivesDonor)).toEqual([personId]);
    });

    it('ends when two "any tag" automations each add a tag', async () => {
      const third = await addTag('third');
      const givesDonor = await onTag(null, [givesTag(donor)]);
      const givesThird = await onTag(null, [givesTag(third)]);
      await staffAddsVip();
      await handleProcessDripWorkflows(db);

      expect(await runUntilQuiet()).toBeLessThan(MAX_ROUNDS);
      expect(await tagsOfPerson()).toEqual([vip, donor, third].sort());
      // Once for the tag staff added and once for the tag the other automation added.
      expect(await enrolledIn(w, givesDonor)).toEqual([personId, personId]);
      expect(await enrolledIn(w, givesThird)).toEqual([personId, personId]);
    });
  });
});
