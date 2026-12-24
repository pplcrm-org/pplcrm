import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import {
  addAutomation,
  addPeople,
  completeEnrollments,
  enrolledIn,
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { WorkflowsController } from '../../modules/workflows/controller';
import { executeJob } from '../job-handlers';

/**
 * S3:MAIL-2. A background job is run again when its worker stopped before it could mark the job as
 * done. Somebody whose automation had already ended by then went through the whole automation again,
 * emails included. The job id is the same in both runs and different for a later event.
 */
describe('a trigger job that is run again', () => {
  const db = BaseRepository.dbInstance;
  const [LIST, TAG, OTHER_TAG] = ['501', '601', '602'];
  let w: AutomationWorkspace;
  let personId: string;
  let otherPersonId: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    [personId, otherPersonId] = (await addPeople(w, 'Ada', 2)) as [string, string];
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeWorkspace(w);
  });

  const jobs = [
    ['contact_created', null, (person_ids: string[]) => ({ type: 'trigger_contact_created', person_ids })],
    ['list_joined', LIST, (person_ids: string[]) => ({ type: 'trigger_list_joined', list_id: LIST, person_ids })],
    [
      'tag_added',
      TAG,
      (person_ids: string[]) => ({
        type: 'trigger_tag_added',
        pairs: person_ids.map((person_id) => ({ person_id, tag_id: TAG, tag_name: 'VIP' })),
      }),
    ],
  ] as const;

  it.each(jobs)('%s: does not enroll a person again whose run has ended', async (trigger, target, payload) => {
    const automation = await addAutomation(w, { trigger_type: trigger, trigger_event_id: target });
    const jobId = randomId();
    const run = (): Promise<void> => executeJob({ ...payload([personId]), tenant_id: w.tenantId }, db, jobId);

    await run();
    await completeEnrollments(w);
    await run();

    expect(await enrolledIn(w, automation)).toEqual([personId]);
  });

  // A05-10: the job ended as completed, so the worker never ran it again.
  it.each(jobs)('%s: fails when one person could not be enrolled, after trying the others', async (...job) => {
    const [trigger, target, payload] = job;
    const automation = await addAutomation(w, { trigger_type: trigger, trigger_event_id: target });
    const jobId = randomId();
    const run = (): Promise<void> =>
      executeJob({ ...payload([personId, otherPersonId]), tenant_id: w.tenantId }, db, jobId);
    vi.spyOn(WorkflowsController.prototype, 'enrollPerson').mockRejectedValueOnce(
      new Error('canceling statement due to lock timeout'),
    );

    await expect(run()).rejects.toThrow(/lock timeout/);
    expect(await enrolledIn(w, automation)).toEqual([otherPersonId]);
    await completeEnrollments(w);
    await run();

    expect(await enrolledIn(w, automation)).toEqual([otherPersonId, personId]);
  });

  it('enrolls in the second run the people the first run did not reach', async () => {
    const automation = await addAutomation(w, { trigger_type: 'contact_created' });
    const jobId = randomId();
    const run = (person_ids: string[]): Promise<void> =>
      executeJob({ type: 'trigger_contact_created', tenant_id: w.tenantId, person_ids }, db, jobId);

    await run([personId]);
    await completeEnrollments(w);
    await run([personId, otherPersonId]);

    expect(await enrolledIn(w, automation)).toEqual([personId, otherPersonId]);
  });

  it('control: a later event of the same kind enrolls the person again', async () => {
    const automation = await addAutomation(w, { trigger_type: 'list_joined', trigger_event_id: LIST });
    const payload = { type: 'trigger_list_joined', tenant_id: w.tenantId, list_id: LIST, person_ids: [personId] };

    await executeJob(payload, db, randomId());
    await completeEnrollments(w);
    await executeJob(payload, db, randomId());

    expect(await enrolledIn(w, automation)).toEqual([personId, personId]);
  });

  it('counts two tags of one person in one job as two events', async () => {
    const onAnyTag = await addAutomation(w, { trigger_type: 'tag_added' });
    const pair = (tag_id: string) => ({ person_id: personId, tag_id, tag_name: tag_id });
    const jobId = randomId();
    const run = (tags: string[]): Promise<void> =>
      executeJob({ type: 'trigger_tag_added', tenant_id: w.tenantId, pairs: tags.map(pair) }, db, jobId);

    await run([TAG]);
    await completeEnrollments(w);
    await run([TAG, OTHER_TAG]);

    expect(await enrolledIn(w, onAnyTag)).toEqual([personId, personId]);
  });
});
