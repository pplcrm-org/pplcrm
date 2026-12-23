import type { Kysely, Selectable } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';

export type ClaimedJob = Selectable<Models['background_jobs']>;

/**
 * Claim priority for an import segment's `import_csv` continuation job. A segment fans out
 * thousands of geocode/workflow-trigger jobs (all enqueued "now", so `run_at` cannot break the
 * tie) before it enqueues its continuation; without a priority the continuation queues behind its
 * own predecessor's fan-out and a 100,000-row import stalls for many minutes between segments.
 * The per-tenant in-flight cap below still applies to these jobs, so one tenant's import chain
 * cannot starve other tenants — it only overtakes jobs, most of them its own fan-out, never
 * occupies extra pool slots.
 */
export const IMPORT_CONTINUATION_PRIORITY = 10;

/**
 * Claim priority for mail about somebody's own account: password resets, email verification,
 * invitations. A person is waiting for it and it is sent in about a second, so it goes ahead of the
 * whole queue and is not held back by the per-tenant cap below (JOB-8).
 */
export const ACCOUNT_MAIL_PRIORITY = 20;

/**
 * Claim priority for the recurring jobs, which queue their own next run and so always have the
 * newest id. They send scheduled newsletters, run automations and report that the worker is alive,
 * and each one is short or splits its work into other jobs.
 */
export const RECURRING_JOB_PRIORITY = 5;

/**
 * Claim priority for address lookups. An import queues up to 100,000 of them and nobody waits for a
 * single one, so they run only while no other job is due. The in-flight cap is not enough: it leaves
 * one slot free, and the lookups of a second workspace take that one.
 */
export const GEOCODE_PRIORITY = -10;

/**
 * Claim the next runnable background job, honoring per-tenant in-flight fairness.
 *
 * Order: `priority DESC, id ASC` — the queue is global FIFO except for the jobs enqueued above or
 * below the default priority 0 (see the constants above). One tenant that enqueues a
 * huge batch (a mass import's geocoding, a large sync) would still sit at the front and starve
 * every other tenant's latency-sensitive jobs (transactional mail, sends). To prevent that, a
 * single tenant may hold at most `inFlightCap` jobs in `processing` at once; tenants already at
 * the cap are skipped this round and picked up as their in-flight jobs finish. System jobs
 * (`tenant_id = null`, the cron singletons) are exempt.
 *
 * Returns the claimed-and-locked job (now `processing`), or null when nothing is runnable. Uses
 * `FOR UPDATE SKIP LOCKED` so concurrent claimers never collide.
 */
export async function claimNextPendingJob(
  db: Kysely<Models>,
  workerId: string,
  inFlightCap: number,
): Promise<ClaimedJob | null> {
  return db.transaction().execute(async (trx) => {
    // Tenants at/over their in-flight cap right now. The set is tiny (bounded by the worker pool),
    // so counting per tenant and filtering in JS is cheaper than a correlated HAVING per claim.
    const processingCounts = await trx
      .selectFrom('background_jobs')
      .select('tenant_id')
      .select((eb) => eb.fn.countAll().as('cnt'))
      .where('status', '=', 'processing')
      .where('tenant_id', 'is not', null)
      .groupBy('tenant_id')
      .execute();
    const busyTenantIds = processingCounts
      .filter((row) => Number(row.cnt) >= inFlightCap)
      .map((row) => row.tenant_id)
      .filter((id): id is string => id != null);

    let query = trx
      .selectFrom('background_jobs')
      .selectAll()
      .where('status', '=', 'pending')
      .where('run_at', '<=', new Date());
    if (busyTenantIds.length > 0) {
      query = query.where((eb) =>
        eb.or([
          eb('tenant_id', 'is', null),
          eb('tenant_id', 'not in', busyTenantIds),
          eb('priority', '=', ACCOUNT_MAIL_PRIORITY),
        ]),
      );
    }

    const pendingJob = await query
      .orderBy('priority', 'desc')
      .orderBy('id', 'asc')
      .limit(1)
      .forUpdate()
      .skipLocked()
      .executeTakeFirst();
    if (!pendingJob) return null;

    const updatedJob = await trx
      .updateTable('background_jobs')
      .set({
        status: 'processing',
        locked_at: new Date(),
        locked_by: workerId,
        attempts: Number(pendingJob.attempts || 0) + 1,
        updated_at: new Date(),
      })
      .where('id', '=', pendingJob.id)
      .returningAll()
      .executeTakeFirst();

    return updatedJob ?? null;
  });
}
