import { BaseRepository } from '../base.repo';
import { runAcrossTenants } from '../tenant-context';
import { OUTSIDE_SERVICE_MAX_ATTEMPTS } from './job-errors';
import type { JobPayloadOf } from './job-payloads';
import { DAY_MS } from './reschedule';

/**
 * Stores the job that deletes an uploaded file nobody used. Call it before giving out the address the
 * browser uploads to, or before a job uploads a receipt PDF: from then on this job is the only record of
 * the file, until an import or a `files` row names it.
 *
 * It runs a day later. By then the address and the signed handle that registers the file, each valid
 * for 15 minutes, have long expired, so a file that is unused stays unused.
 *
 * Its `tenant_id` column stays empty, because a job that names the workspace there is deleted together
 * with it and the file would stay. Only access to all workspaces may write such a row.
 */
export async function queueUnusedUploadCleanup(tenantId: string, storageKey: string): Promise<void> {
  const payload: JobPayloadOf<'delete-unused-upload'> = {
    type: 'delete-unused-upload',
    upload_tenant_id: tenantId,
    storage_key: storageKey,
  };
  await runAcrossTenants(() =>
    BaseRepository.dbInstance
      .insertInto('background_jobs')
      .values({
        tenant_id: null,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify(payload),
        run_at: new Date(Date.now() + DAY_MS),
        max_attempts: OUTSIDE_SERVICE_MAX_ATTEMPTS,
      })
      .execute(),
  );
}
