import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { purgeUnreferencedFiles } from '../../lib/file-references';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import { throwIfWorkspacesFailed } from '../../lib/jobs/failed-workspaces';
import { DAY_MS, scheduleNextRun } from '../../lib/jobs/reschedule';
import { StorageService } from '../../lib/storage.service';
import { runWithTenant } from '../../lib/tenant-context';
import { logger } from '../../logger';
import { NewsletterImagesRepo } from '../../modules/newsletters/repositories/newsletter-images.repo';

/** How long an unsent, unused image is kept before the sweep removes it. */
export const NEWSLETTER_IMAGE_UNUSED_GRACE_DAYS = 30;

/**
 * Remove one workspace's abandoned newsletter images: an image row is deleted only when ALL of
 *  - it was never in a sent email (`first_sent_at IS NULL` — test emails, newsletter sends and
 *    automation emails all set it; a sent image is kept for as long as the workspace exists);
 *  - it was uploaded more than NEWSLETTER_IMAGE_UNUSED_GRACE_DAYS ago;
 *  - no newsletter, saved template or automation email step contains its address.
 *
 * Removing a block or deleting a draft therefore deletes nothing at once; the image goes 30 days
 * later if nothing else picked it up. After the row goes, its `files` row and blob are removed only
 * if nothing else points at them (`purgeUnreferencedFiles`): the upload may have deduplicated to a
 * file the Files page or another feature uses.
 *
 * Exported so its spec can run one workspace without enqueueing the next cron run.
 */
export async function sweepNewsletterImagesForTenant(
  db: Kysely<Models>,
  tenant_id: string,
  now: Date = new Date(),
): Promise<number> {
  const repo = new NewsletterImagesRepo();
  const cutoff = new Date(now.getTime() - NEWSLETTER_IMAGE_UNUSED_GRACE_DAYS * DAY_MS);
  const candidates = await repo.sweepCandidates({ tenant_id, cutoff });

  const freedFileIds: string[] = [];
  for (const image of candidates) {
    if (await repo.isUsedInContent({ tenant_id, public_id: image.public_id })) continue;
    if (await repo.deleteUnsent({ tenant_id, id: image.id })) freedFileIds.push(image.file_id);
  }
  if (freedFileIds.length > 0) {
    await purgeUnreferencedFiles(db, new StorageService(), tenant_id, [...new Set(freedFileIds)]);
  }
  return freedFileIds.length;
}

/**
 * Nightly: run the sweep above for every workspace holding a candidate. A failing workspace is logged
 * and the run goes on; after the last one the job throws if any failed, so it is tried again and reported.
 */
export async function handleSweepNewsletterImages(db: Kysely<Models>): Promise<void> {
  const failedTenantIds: string[] = [];
  try {
    const now = new Date();
    const cutoff = new Date(now.getTime() - NEWSLETTER_IMAGE_UNUSED_GRACE_DAYS * DAY_MS);
    const tenantIds = await new NewsletterImagesRepo().tenantsWithSweepCandidates(cutoff);
    let removed = 0;
    for (const tenantId of tenantIds) {
      try {
        removed += await runWithTenant(tenantId, () => sweepNewsletterImagesForTenant(db, tenantId, now));
      } catch (err) {
        logger.error({ err, tenantId }, 'Newsletter image sweep failed for one workspace; continuing');
        failedTenantIds.push(tenantId);
      }
    }
    if (removed > 0) logger.info({ workspaces: tenantIds.length, removed }, 'Unused newsletter images removed');
    throwIfWorkspacesFailed('Removing unused newsletter images', failedTenantIds);
  } finally {
    // In a finally so a run that dies mid-loop still seeds its successor.
    await scheduleNextRun(db, 'sweep_newsletter_images', CRON_JOBS.sweep_newsletter_images);
  }
}
