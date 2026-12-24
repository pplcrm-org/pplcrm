import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import { emitDomainEvent } from '../../lib/domain-events';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';

/**
 * The last two arguments of a controller trigger call made by a background job: no open transaction,
 * and a key for this job and these ids. A job is run again when its worker stopped before it marked
 * the job as done, with the same id; the key keeps the second run from starting an automation again
 * for a person whose first run of it has ended. Empty when the job has no id.
 *
 * @param ids the person first, then what else tells two events for them in this job apart
 */
export function oncePerJob(
  jobId: string | undefined,
  ...ids: [string, ...string[]]
): [trx?: undefined, triggerKey?: string] {
  return jobId === undefined ? [] : [undefined, ['job', jobId, ...ids].join(':')];
}

/**
 * Calls `trigger` for every item, also when it fails for some of them, and then throws the first
 * failure. The worker runs the failed job again, which tries everyone once more; the key of
 * `oncePerJob` keeps it from starting an automation again for the people it already started for.
 */
export async function triggerForEach<T>(
  items: readonly T[],
  trigger: (item: T) => Promise<unknown>,
  onFailure: (item: T, err: unknown) => void,
): Promise<void> {
  const failures: unknown[] = [];
  for (const item of items) {
    try {
      await trigger(item);
    } catch (err) {
      onFailure(item, err);
      failures.push(err);
    }
  }
  if (failures.length > 0) throw failures[0];
}

/**
 * Fire the `contact_created` automation trigger once for each person a CSV import inserted.
 *
 * Enqueued by PersonsService.processImportRows inside each chunk's transaction (so a rolled-back
 * chunk discards its jobs), chunked so no single job carries an entire 100k-row import. The
 * import used to run this loop inline in the import job, one awaited trigger evaluation per
 * inserted person — minutes of extra wall-clock at scale.
 *
 * One contact whose trigger evaluation fails does not stop the remaining contacts in the chunk; the
 * job fails at the end and is run again (see triggerForEach).
 */
export async function handleTriggerContactCreated(
  payload: JobPayloadOf<'trigger_contact_created'>,
  jobId?: string,
): Promise<void> {
  if (payload.person_ids.length === 0) return;

  // Imported lazily, like the other handlers that reach into a module controller, so the job
  // dispatcher does not pull the whole workflows module in at load time.
  const { WorkflowsController } = await import('../../modules/workflows/controller');
  const controller = new WorkflowsController();

  await triggerForEach(
    payload.person_ids,
    (personId) =>
      controller.triggerWorkflow(payload.tenant_id, personId, 'contact_created', null, ...oncePerJob(jobId, personId)),
    (personId, err) =>
      logger.error(
        { err, tenantId: payload.tenant_id, personId },
        'Failed to fire the contact_created automation trigger for an imported contact',
      ),
  );
}

/**
 * Fire the `tag_added` automation trigger once for each person/tag pair a CSV import actually
 * created. The import enqueues only `.returning()`-confirmed new map_peoples_tags rows, so pairs
 * the contact already carried (re-import of an overlapping file) never re-fire. Same
 * in-transaction chunked enqueue and handling of failures as handleTriggerContactCreated.
 */
export async function handleTriggerTagAdded(payload: JobPayloadOf<'trigger_tag_added'>, jobId?: string): Promise<void> {
  if (payload.pairs.length === 0) return;

  const { WorkflowsController } = await import('../../modules/workflows/controller');
  const controller = new WorkflowsController();

  const byWorkflowId = payload.by_workflow_id;
  await triggerForEach(
    payload.pairs,
    (pair) => {
      const once = oncePerJob(jobId, pair.person_id, pair.tag_id);
      const source: readonly [trx?: undefined, triggerKey?: string, exceptWorkflowId?: string] = byWorkflowId
        ? [undefined, once[1], byWorkflowId]
        : once;
      return controller.triggerTagAdded(payload.tenant_id, pair.person_id, pair.tag_id, pair.tag_name, ...source);
    },
    (pair, err) =>
      logger.error(
        { err, tenantId: payload.tenant_id, personId: pair.person_id, tagId: pair.tag_id },
        'Failed to fire the tag_added automation trigger for an imported contact',
      ),
  );
}

/**
 * Announce a donor's first gift, which starts the `donation_recorded` automations. Queued in the
 * transaction that stores the gift.
 *
 * A failure to enrol fails the job, which is then retried; the key keeps the retry from repeating the
 * automations that did start. The donor is read from the gift, because a merge can have moved the gift
 * to another person since.
 */
export async function handleTriggerDonationRecorded(
  payload: JobPayloadOf<'trigger_donation_recorded'>,
  db: Kysely<Models>,
  jobId?: string,
): Promise<void> {
  const tenantId = payload.tenant_id;
  const gift = await db
    .selectFrom('donations')
    .select('person_id')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', payload.donation_id)
    .executeTakeFirst();
  if (!gift?.person_id) return;
  const personId = String(gift.person_id);
  const [, triggerKey] = oncePerJob(jobId, personId);
  await emitDomainEvent({ type: 'donation.first_gift_recorded', tenantId, personId, triggerKey });
}
