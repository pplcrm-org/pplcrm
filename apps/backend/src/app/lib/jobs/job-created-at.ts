import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';

/** When a job was queued, however often it was postponed since. Now, when it is unknown. */
export async function findJobCreatedAt(db: Kysely<Models>, jobId: string | undefined): Promise<Date> {
  if (jobId === undefined) return new Date();
  const job = await db.selectFrom('background_jobs').select('created_at').where('id', '=', jobId).executeTakeFirst();
  return job ? new Date(job.created_at) : new Date();
}
