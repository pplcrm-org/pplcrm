import type { Kysely, RawBuilder, Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';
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

/** Claim priority for the lookup of a household that somebody has open: that person waits for the map. */
export const OPENED_GEOCODE_PRIORITY = 0;

/** The waiting jobs of one workspace with one priority. `tenant_id` null: jobs of no workspace. */
interface JobGroup {
  tenant_id: string | null;
  priority: number;
}

/**
 * The group whose first due job is next: highest priority, then longest due. Groups in `passedOver`
 * and those of a workspace in `busyTenantIds` are left out (account mail excepted).
 *
 * It steps from group to group in `idx_background_jobs_claimable` and reads one due job of each. So it
 * never reads the jobs dated in the future, nor the jobs of a workspace at its limit: 100,000 of either
 * cost as much as one.
 */
async function findNextGroup(
  trx: Transaction<Models>,
  now: Date,
  busyTenantIds: string[],
  passedOver: JobGroup[],
): Promise<JobGroup | undefined> {
  const isPassedOver = (tenant: RawBuilder<unknown>, priority: RawBuilder<unknown>): RawBuilder<unknown> =>
    passedOver.length === 0
      ? sql`false`
      : sql.join(
          passedOver.map(
            (group) =>
              sql`(${tenant} IS NOT DISTINCT FROM ${group.tenant_id}::bigint AND ${priority} = ${group.priority}::integer)`,
          ),
          sql` OR `,
        );
  const result = await sql<JobGroup>`
    WITH RECURSIVE waiting (tenant_id, priority) AS (
      (
        SELECT tenant_id, priority
        FROM background_jobs
        WHERE status = 'pending' AND tenant_id IS NOT NULL
        ORDER BY tenant_id, priority
        LIMIT 1
      )
      UNION ALL
      SELECT following.tenant_id, following.priority
      FROM waiting
      CROSS JOIN LATERAL (
        SELECT job.tenant_id, job.priority
        FROM background_jobs AS job
        WHERE job.status = 'pending' AND (job.tenant_id, job.priority) > (waiting.tenant_id, waiting.priority)
        ORDER BY job.tenant_id, job.priority
        LIMIT 1
      ) AS following
    )
    SELECT tenant_id, priority
    FROM (
      (
        SELECT job.tenant_id, job.priority, job.run_at, job.id
        FROM background_jobs AS job
        WHERE job.status = 'pending' AND job.tenant_id IS NULL AND job.run_at <= ${now}
          AND NOT (${isPassedOver(sql`job.tenant_id`, sql`job.priority`)})
        ORDER BY job.priority DESC, job.run_at, job.id
        LIMIT 1
      )
      UNION ALL
      SELECT waiting.tenant_id, waiting.priority, first_due.run_at, first_due.id
      FROM waiting
      CROSS JOIN LATERAL (
        SELECT job.run_at, job.id
        FROM background_jobs AS job
        WHERE job.status = 'pending' AND job.tenant_id = waiting.tenant_id AND job.priority = waiting.priority
          AND job.run_at <= ${now}
        ORDER BY job.run_at, job.id
        LIMIT 1
      ) AS first_due
      WHERE (waiting.tenant_id <> ALL (${busyTenantIds}::bigint[]) OR waiting.priority = ${ACCOUNT_MAIL_PRIORITY})
        AND NOT (${isPassedOver(sql`waiting.tenant_id`, sql`waiting.priority`)})
    ) AS next_jobs
    ORDER BY priority DESC, run_at, id
    LIMIT 1
  `.execute(trx);
  return result.rows[0];
}

/**
 * Claim the next runnable background job, honoring per-tenant in-flight fairness.
 *
 * Order: `priority DESC, run_at ASC, id ASC` — the job that has been due longest, except for the jobs
 * enqueued above or below the default priority 0 (see the constants above). Jobs queued together have
 * the same `run_at` and run in the order of their ids. One tenant that enqueues a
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
    // Reading in index order is right however many jobs wait. After a large import the statistics still
    // say that few do, and Postgres would then read and sort them all. `jit` is off because a plan
    // that has to sort something after all counts as very expensive, and Postgres would compile it.
    await sql`
      SELECT set_config('enable_sort', 'off', true), set_config('enable_incremental_sort', 'off', true),
             set_config('jit', 'off', true)
    `.execute(trx);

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
      .filter((id) => id != null);

    const now = new Date();
    const passedOver: JobGroup[] = [];
    for (;;) {
      const group = await findNextGroup(trx, now, busyTenantIds, passedOver);
      if (!group) return null;

      const claimed = await trx
        .updateTable('background_jobs')
        .set({
          status: 'processing',
          locked_at: new Date(),
          locked_by: workerId,
          attempts: sql<number>`attempts + 1`,
          updated_at: new Date(),
        })
        .where('id', '=', (eb) =>
          eb
            .selectFrom('background_jobs')
            .select('id')
            .where('status', '=', 'pending')
            .where('tenant_id', group.tenant_id === null ? 'is' : '=', group.tenant_id)
            .where('priority', '=', group.priority)
            .where('run_at', '<=', now)
            .orderBy('run_at')
            .orderBy('id')
            .limit(1)
            .forUpdate()
            .skipLocked(),
        )
        .returningAll()
        .executeTakeFirst();
      if (claimed) return claimed;

      // Another process holds every due job of this group.
      passedOver.push(group);
    }
  });
}
