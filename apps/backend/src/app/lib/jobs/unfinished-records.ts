import type { Kysely } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type { JobPayloadRecord } from './job-failure-hook';
import { toJobPayloadRecord } from './job-failure-hook';

/**
 * How long a record may read "in progress" with no job before it is given up. Some records are saved
 * a moment before their job is, so a new record without a job is normal.
 */
const GRACE_PERIOD_MS = 60 * 60 * 1000;

/** A record that reads "in progress" although no job will finish it. */
export interface UnfinishedRecord {
  jobType: string;
  recordId: string;
  tenantId: string;
  /** What the failure hooks need: the payload of the record's last job, or its ids when that job is gone. */
  payload: JobPayloadRecord;
}

/**
 * Imports, exports, year-end runs and newsletters that no job is working on or will work on.
 *
 * A record's age alone says nothing: its job may have waited hours for a busy or stopped worker. So
 * a record with a waiting or running job is never returned. Of the others, one whose last job failed
 * is returned at once, because the write that should have ended it did not succeed. Any other one is
 * returned after the grace period.
 *
 * A newsletter without any job row is left out: only that row says which people were mailed last.
 *
 * Reads every workspace, like the rest of the worker's stale recovery.
 */
export async function findUnfinishedRecords(db: Kysely<Models>, now = new Date()): Promise<UnfinishedRecord[]> {
  const graceStart = new Date(now.getTime() - GRACE_PERIOD_MS);
  const { rows } = await sql<{
    job_type: string;
    id_key: string;
    record_id: string;
    tenant_id: string;
    last_payload: unknown;
  }>`
    WITH in_progress AS (
      SELECT 'import_csv' AS job_type, 'import_id' AS id_key, id::text AS record_id, tenant_id, updated_at
      FROM data_imports WHERE status IN ('pending', 'processing')
      UNION ALL
      SELECT 'export_csv', 'export_id', id::text, tenant_id, updated_at
      FROM data_exports WHERE status IN ('pending', 'processing')
      UNION ALL
      SELECT 'run-year-end-statements', 'run_id', id::text, tenant_id, updated_at
      FROM receipt_statement_runs WHERE status = 'running'
      UNION ALL
      SELECT 'send-newsletter', 'newsletterId', id::text, tenant_id, updated_at
      FROM newsletters WHERE status IN ('queuing', 'sending')
    ), without_job AS MATERIALIZED (
      SELECT * FROM in_progress r
      WHERE NOT EXISTS (
        SELECT 1 FROM background_jobs j
        WHERE j.status IN ('pending', 'processing')
          -- Import jobs queued by an old version have no type.
          AND (j.payload->>'type' = r.job_type OR j.payload->>'type' IS NULL)
          AND j.payload->>r.id_key = r.record_id
      )
    )
    SELECT r.job_type, r.id_key, r.record_id, r.tenant_id, last_job.payload AS last_payload
    FROM without_job r
    LEFT JOIN LATERAL (
      SELECT j.status, j.payload FROM background_jobs j
      WHERE j.tenant_id = r.tenant_id
        AND (j.payload->>'type' = r.job_type OR j.payload->>'type' IS NULL)
        AND j.payload->>r.id_key = r.record_id
      ORDER BY j.id DESC
      LIMIT 1
    ) last_job ON true
    WHERE (last_job.status = 'failed' OR r.updated_at < ${graceStart})
      AND (last_job.payload IS NOT NULL OR r.job_type <> 'send-newsletter')
  `.execute(db);

  return rows.map((row) => ({
    jobType: row.job_type,
    recordId: row.record_id,
    tenantId: String(row.tenant_id),
    payload:
      row.last_payload == null
        ? { type: row.job_type, [row.id_key]: row.record_id, tenant_id: String(row.tenant_id) }
        : toJobPayloadRecord(row.last_payload),
  }));
}
