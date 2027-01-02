import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { fingerprintFull, fingerprintStreet } from '../../lib/address-normalize';
import { isMockOrTestGeocode } from '../../lib/gis/geocode-address';
import { GeocodeLimitReachedError, GeocodePausedError, GeocodeTemporaryError } from '../../lib/gis/geocode-errors';
import {
  geocodeStanding,
  markGeocodingSkipped,
  moveGeocodeJobsPast,
  moveGeocodeJobsToLaterDays,
  postponeWorkspaceGeocodeJobs,
  waitForGoogle,
} from '../../lib/gis/geocode-queue';
import {
  geocodeAndMapHousehold,
  markGeocodingGivenUp,
  placeApproximately,
  placeFromFreeFiles,
} from '../../lib/gis/geocoding';
import { logger } from '../../logger';
import { ActivityController } from '../../modules/activity/controller';
import { ListsController } from '../../modules/lists/controller';
import { DuplicateMaintenanceService } from '../../modules/persons/services/duplicate-maintenance.service';
import { purgeUnreferencedFiles } from '../../lib/file-references';
import { LONG_STATEMENT_TIMEOUT_MS, withStatementTimeout } from '../../lib/statement-timeout';
import { StorageService } from '../../lib/storage.service';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import { throwIfWorkspacesFailed } from '../../lib/jobs/failed-workspaces';
import { JobPostponedError, OutsideServiceError } from '../../lib/jobs/job-errors';
import type { JobFailureHook } from '../../lib/jobs/job-failure-hook';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { DAY_MS, scheduleNextRun } from '../../lib/jobs/reschedule';

export async function handleRefreshList(payload: JobPayloadOf<'refresh_list'>): Promise<void> {
  const listsController = new ListsController();
  await listsController.executeListRefresh(payload.tenant_id, payload.list_id, payload.user_id);
}

export async function handleEnrichCompanyGoogle(
  payload: JobPayloadOf<'enrich_company_google'>,
  db: Kysely<Models>,
): Promise<void> {
  const { CompaniesEnrichmentService } = await import('../../modules/companies/services/companies-enrichment.service');
  const enrichmentSvc = new CompaniesEnrichmentService(db);
  await enrichmentSvc.enrichCompany(payload.company_id, payload.tenant_id, payload.force ?? false);
}

export async function handleRefreshCompaniesGoogle(
  payload: JobPayloadOf<'refresh_companies_google'>,
  db: Kysely<Models>,
): Promise<void> {
  const { CompaniesEnrichmentService } = await import('../../modules/companies/services/companies-enrichment.service');
  const enrichmentSvc = new CompaniesEnrichmentService(db);
  await enrichmentSvc.queueUnenrichedCompanies(payload.tenant_id ?? undefined);

  // Only the global (cron-style) run reschedules itself.
  if (!payload.tenant_id) {
    await scheduleNextRun(db, 'refresh_companies_google', CRON_JOBS.refresh_companies_google);
  }
}

export async function handleCleanupActivities(db: Kysely<Models>): Promise<void> {
  try {
    const activityController = new ActivityController();
    await activityController.deleteOldActivities();
  } finally {
    // In a finally so a run that fails for a workspace still seeds its successor.
    await scheduleNextRun(db, 'cleanup_activities', CRON_JOBS.cleanup_activities);
  }
}

// P-3 (schema review 2026-07-06, §5): retention for the append-mostly tables
// that otherwise grow without bound. user_activity and newsletter_events already
// have their own prune jobs (cleanup_activities / prune_newsletter_events); this
// covers the remaining three. Deletes run in bounded batches so a large backlog
// never takes a long lock or a huge WAL spike.
const RETENTION_BATCH = 5000;
const COMPLETED_JOBS_RETENTION_DAYS = 7;
// Failed jobs are the only dead-letter record of what went wrong — kept far longer than
// completed jobs so there's still something to diagnose against days (or weeks) after the fact.
const FAILED_JOBS_RETENTION_DAYS = 30;
// Must stay longer than Stripe lists events (FIRST_PERIOD_DAYS): the daily check for missed events would
// otherwise store a deleted one again, and its gift or email would be handled twice.
export const WEBHOOK_EVENTS_RETENTION_DAYS = 90;
const EXPIRED_SESSION_GRACE_DAYS = 30;
// A dead giving-portal link (expired or revoked) lingers this long so the staff panel can still
// answer "when was it last used", then goes. Live links are governed by their own expires_at
// (PORTAL_LINK_TTL_DAYS = 365, quoted in the privacy policy).
const DONOR_PORTAL_LINK_GRACE_DAYS = 90;

/**
 * Daily dashboard-statistics snapshots (dashboard_stats_snapshots). Only the newest row is ever
 * shown; the older rows exist for week-over-week and year-over-year trends, which is why the
 * window is 13 months rather than the 90 days the statistics themselves cover. Internal
 * aggregates, no user content, so no privacy-policy claim constrains this number.
 */
const DASHBOARD_SNAPSHOT_RETENTION_DAYS = 400;
/**
 * How long a finished export stays downloadable.
 *
 * 30 days is not a new decision — it is the number the product already states in three places and
 * had never enforced: the privacy policy ("Export files are downloadable for 30 days, then
 * removed"), the Help Center article on exporting, and the Exports page itself, which greys a row
 * out with "Expired (30d)" once it passes that age while the file stayed downloadable forever.
 * Changing it means changing all three — see the `pplcrm-website-claims` skill.
 */
const DATA_EXPORT_RETENTION_DAYS = 30;
/**
 * How long a synced message that left the mailbox folder upstream is kept when nobody in the CRM
 * ever acted on it.
 *
 * Such a message is now DETACHED rather than deleted (it used to be hard-deleted, which destroyed
 * the team's comments along with it — see EmailIngesterService.detachMessage). Keeping every
 * archived message forever would trade one bug for another: an active mailbox archives constantly,
 * and each row drags a body blob and its attachments along. So rows that carry nothing the CRM
 * added are pruned after this window; rows that carry anything are kept indefinitely.
 */
const DETACHED_EMAIL_RETENTION_DAYS = 90;
/**
 * How long the original file a member uploaded to an import stays in blob storage.
 *
 * 90 days is not a new decision — it is the number the product already publishes in three places
 * and had never enforced: the privacy policy ("Import source files are kept for 90 days so you can
 * audit an import, then removed"), the Help Center article on importing, and the import writer's
 * own comment in persons.service.ts. Nothing ever deleted the blob, so every uploaded contact list
 * sat in storage forever. Changing the number means changing all of those — see the
 * `pplcrm-website-claims` skill.
 */
const IMPORT_SOURCE_FILE_RETENTION_DAYS = 90;
/** Where the browser uploads to, and where receipt PDFs go; the next part of the key is the workspace's id. */
const UPLOAD_KEY_PREFIXES = ['imports/source/', 'uploads/', 'receipts/'] as const;
/**
 * Automation run history (workflow_runs). The /automations page counts 30 days and shows the most
 * recent run; the abuse tripwires read a shorter rolling window; nothing user-facing reads older
 * rows. Two readers reach outside any window and shape the sweep:
 *  - The drip stepper's "did they open the previous email" condition and the opened/clicked exit
 *    conditions read this enrollment's earlier rows, and a wait step has no upper bound — so rows
 *    whose enrollment is still 'active' are never deleted, whatever their age.
 *  - The one-goodbye-email spent check reads the person's whole history. After this window a
 *    person could receive a second goodbye email — but only by re-subscribing and unsubscribing
 *    again, in which case a fresh goodbye is correct. Internal log, no published claim.
 */
const WORKFLOW_RUN_RETENTION_DAYS = 90;
/**
 * In-app bell notifications. The bell reads the newest 20 rows and nothing else reads the table,
 * so anything older is unreachable through the product. Internal, no published claim.
 */
const NOTIFICATION_RETENTION_DAYS = 90;
/**
 * The companion offline-sync idempotency ledger (companion_ops), roughly one row per door knock.
 * A row only matters while some session could replay its operation, and companion sessions live a
 * fixed 30 days from creation with no renewal — so 60 days is a 2× margin over the longest
 * possible replay window. If SESSION_TTL_DAYS in companion-access/controller.ts ever rises past
 * this number, raise this with it. Internal, no published claim.
 */
const COMPANION_OPS_RETENTION_DAYS = 60;
const RATE_LIMIT_RETENTION_DAYS = 2;
/**
 * Volunteer access records, counted from their own expires_at (which also covers a revoked, used or
 * released row: each expires within 30 days of being made). The wait keeps two answers working: a
 * used approval link still says who approved the volunteer, and a sign-up stall tablet whose access
 * ended can still hand in its entries (STALL_GRACE_DAYS, far shorter than this). Internal, no
 * published claim.
 */
const VOLUNTEER_ACCESS_GRACE_DAYS = 90;
const VOLUNTEER_ACCESS_TABLES = [
  'companion_sessions',
  'companion_approval_tokens',
  'companion_organizer_tokens',
  'turf_segment_claims',
] as const;
// Chunk size for the keyset-paginated address-fingerprint recompute below.
const ADDRESS_FINGERPRINT_PAGE_SIZE = 1000;

async function deleteInBatches(
  db: Kysely<Models>,
  runOnce: (trx: Transaction<Models>) => Promise<bigint>,
): Promise<bigint> {
  let total = 0n;
  for (;;) {
    // Each batch commits on its own, so a later failure keeps what was already pruned.
    const deleted = await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, runOnce);
    total += deleted;
    if (deleted < BigInt(RETENTION_BATCH)) break;
  }
  return total;
}

/**
 * Delete expired export files and the rows that point at them.
 *
 * Nothing pruned `data_exports` before this: every CSV a workspace ever generated sat in blob
 * storage indefinitely, and each one is a full extract of the records the requester selected.
 *
 * The blob is deleted FIRST, and the row only after that succeeds, because the row holds the only
 * copy of the storage key — dropping it first would orphan the file permanently, with nothing left
 * to find it by. A blob delete that fails leaves its row in place so the next daily run retries it,
 * and the loop moves on to the remaining rows rather than abandoning the batch. `StorageService`
 * uses `deleteIfExists`, so an already-missing blob is a success, not a failure that wedges a row
 * forever.
 *
 * NOTE: intentionally cross-tenant — this is scheduled platform maintenance with no caller, the
 * same as the other sweeps in this job, and it selects only the row id and its storage key.
 *
 * Exported so its spec can exercise it alone. Calling `handlePruneRetention` in a test would also
 * sweep background jobs, webhook events and sessions across every tenant in the shared test
 * database, and would enqueue the next cron run.
 */
export async function pruneExpiredExports(db: Kysely<Models>): Promise<{ rows: number; blobFailures: number }> {
  const storageService = new StorageService();
  let rowsDeleted = 0;
  let blobFailures = 0;

  for (;;) {
    const expired = await sql<{ id: string; storage_key: string | null }>`
      SELECT id, storage_key FROM data_exports
      WHERE created_at < now() - make_interval(days => ${DATA_EXPORT_RETENTION_DAYS})
      ORDER BY id
      LIMIT ${RETENTION_BATCH}
    `.execute(db);

    if (expired.rows.length === 0) break;

    let progressed = 0;
    for (const row of expired.rows) {
      if (row.storage_key) {
        try {
          await storageService.delete(row.storage_key);
        } catch (err) {
          blobFailures++;
          logger.error({ err, exportId: row.id }, `Failed to delete expired export blob ${row.storage_key}`);
          continue;
        }
      }

      const res = await sql`DELETE FROM data_exports WHERE id = ${row.id}`.execute(db);
      rowsDeleted += Number(res.numAffectedRows ?? 0n);
      progressed++;
    }

    // Every row in this batch failed its blob delete, so re-selecting would return the same rows
    // forever. Stop and let tomorrow's run retry.
    if (progressed === 0) break;
    if (expired.rows.length < RETENTION_BATCH) break;
  }

  return { rows: rowsDeleted, blobFailures };
}

/**
 * Delete the retained original upload of every import past its retention window.
 *
 * Nothing pruned these before: every CSV a member ever fed the import wizard stayed in blob
 * storage indefinitely, while the privacy policy said they are removed after 90 days. Each one is
 * a full contact extract, so this is the same class of file the export sweep above removes.
 *
 * Only the blob and the pointer to it go — the `data_imports` row STAYS, because it is the import
 * history a workspace reads to see what was loaded and when. The blob is deleted FIRST and the
 * column nulled only after that succeeds, because the column holds the only copy of the storage
 * key; nulling first would orphan the file permanently. A blob delete that fails leaves its key in
 * place so the next daily run retries it, and the loop moves on to the remaining rows.
 * `StorageService` uses `deleteIfExists`, so an already-missing blob is a success.
 *
 * `source_file_size` is deliberately left alone: it describes the upload that happened, which is
 * still true history, and the History page gates the download button on `source_file_key`.
 *
 * NOTE: intentionally cross-tenant — this is scheduled platform maintenance with no caller, the
 * same as the other sweeps in this job, and it selects only the row id and its storage key.
 *
 * Exported so its spec can exercise it alone, for the same reason as the sweeps around it.
 */
export async function pruneExpiredImportSourceFiles(db: Kysely<Models>): Promise<{
  rows: number;
  blobFailures: number;
}> {
  const storageService = new StorageService();
  let rowsCleared = 0;
  let blobFailures = 0;

  for (;;) {
    const expired = await sql<{ id: string; source_file_key: string }>`
      SELECT id, source_file_key FROM data_imports
      WHERE source_file_key IS NOT NULL
        AND processed_at < now() - make_interval(days => ${IMPORT_SOURCE_FILE_RETENTION_DAYS})
      ORDER BY id
      LIMIT ${RETENTION_BATCH}
    `.execute(db);

    if (expired.rows.length === 0) break;

    let progressed = 0;
    for (const row of expired.rows) {
      try {
        await storageService.delete(row.source_file_key);
      } catch (err) {
        blobFailures++;
        logger.error({ err, importId: row.id }, `Failed to delete expired import source blob ${row.source_file_key}`);
        continue;
      }

      const res = await sql`UPDATE data_imports SET source_file_key = NULL WHERE id = ${row.id}`.execute(db);
      rowsCleared += Number(res.numAffectedRows ?? 0n);
      progressed++;
    }

    // Every row in this batch failed its blob delete, so re-selecting would return the same rows
    // forever. Stop and let tomorrow's run retry.
    if (progressed === 0) break;
    if (expired.rows.length < RETENTION_BATCH) break;
  }

  return { rows: rowsCleared, blobFailures };
}

/**
 * Whether a row names the uploaded file at `storageKey`. An import names it from the moment it is
 * queued, whatever its status, and every other upload is used through its `files` row.
 */
async function isUploadUsed(db: Kysely<Models>, tenantId: string, storageKey: string): Promise<boolean> {
  const dataImport = await db
    .selectFrom('data_imports')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('source_file_key', '=', storageKey)
    .limit(1)
    .executeTakeFirst();
  if (dataImport) return true;
  const file = await db
    .selectFrom('files')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('storage_key', '=', storageKey)
    .limit(1)
    .executeTakeFirst();
  return file !== undefined;
}

/**
 * Delete a file that was uploaded and then never used, because the import, the registration or the
 * receipt that should have named it never came. Queued before the upload, for a day later (see
 * lib/jobs/unused-upload-queue.ts). The sweeps above find files through the rows that name them, so
 * they cannot find this one. A file that was never uploaded at all counts as deleted.
 */
export async function handleDeleteUnusedUpload(
  payload: JobPayloadOf<'delete-unused-upload'>,
  db: Kysely<Models>,
): Promise<void> {
  const { upload_tenant_id: tenantId, storage_key: storageKey } = payload;
  if (!UPLOAD_KEY_PREFIXES.some((prefix) => storageKey.startsWith(`${prefix}${tenantId}/`))) {
    logger.warn({ tenantId, storageKey }, 'Skipping an unused upload outside the uploads of its workspace');
    return;
  }
  if (await isUploadUsed(db, tenantId, storageKey)) return;

  try {
    await new StorageService().delete(storageKey);
  } catch (err) {
    logger.warn({ err, tenantId, storageKey }, 'An unused upload could not be deleted');
    throw new OutsideServiceError(`The unused upload ${storageKey} was not deleted`);
  }
}

/**
 * Delete detached synced messages that nobody in the CRM ever touched, once they are past the
 * retention window.
 *
 * A detached message is one the provider stopped listing in the folder it was synced from — the
 * user archived it, moved it, or a rule filed it. The sync keeps the row instead of destroying it,
 * because the row may carry work: internal comments, an assignee, a closed/reopened status, a
 * favourite flag. This sweep only removes the ones that carry none of that, so nothing a person
 * wrote or decided is ever pruned, however old it gets.
 *
 * The email's child rows (bodies, headers, recipients, attachments, read states, trash provenance)
 * go with it through `ON DELETE CASCADE`. Storage is not covered by the cascade, so the attachment
 * `files` rows and the body blobs are cleaned up here, in the same order the other email delete
 * paths use: capture the references first, delete the rows, then purge storage — a failed blob
 * delete leaks bytes, whereas purging first would leave a permanently broken download if the row
 * delete then failed. `purgeUnreferencedFiles` is the shared check that an attachment file is not
 * also somebody's avatar, person photo or newsletter image.
 *
 * Exported so its spec can exercise it alone; calling `handlePruneRetention` in a test would also
 * sweep jobs, webhooks, sessions and exports across every tenant in the shared test database.
 */
export async function pruneDetachedEmails(db: Kysely<Models>): Promise<{ rows: number; failedTenantIds: string[] }> {
  const storageService = new StorageService();
  let rowsDeleted = 0;
  // A workspace whose deletion failed is left out of the later batches of this run. Its messages are
  // still there, so selecting them again would repeat the same failure without end.
  const failedTenantIds: string[] = [];

  for (;;) {
    // NOTE: intentionally cross-tenant — scheduled platform maintenance with no caller, the same as
    // the other sweeps in this job. It returns only row ids and the tenant each belongs to, and
    // every follow-up query below is scoped by the tenant_id it returned.
    const candidates = await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
      sql<{ id: string; tenant_id: string }>`
      SELECT e.id, e.tenant_id
        FROM emails e
       WHERE e.detached_at IS NOT NULL
         AND e.detached_at < now() - make_interval(days => ${DETACHED_EMAIL_RETENTION_DAYS})
         AND e.assigned_to IS NULL
         AND e.is_favourite = false
         AND (e.status IS NULL OR e.status <> 'closed')
         AND NOT EXISTS (
               SELECT 1 FROM email_comments c
                WHERE c.email_id = e.id AND c.tenant_id = e.tenant_id)
         AND NOT (e.tenant_id = ANY(${failedTenantIds}::bigint[]))
       ORDER BY e.id
       LIMIT ${RETENTION_BATCH}
    `.execute(trx),
    );

    if (candidates.rows.length === 0) break;

    const idsByTenant = new Map<string, string[]>();
    for (const row of candidates.rows) {
      const tenantId = String(row.tenant_id);
      const ids = idsByTenant.get(tenantId) ?? [];
      ids.push(String(row.id));
      idsByTenant.set(tenantId, ids);
    }

    for (const [tenantId, emailIds] of idsByTenant) {
      // One workspace's failure is logged and the sweep goes on with the next workspace.
      try {
        const attachmentFiles = await db
          .selectFrom('email_attachments')
          .select(['email_id', 'file_id'])
          .where('tenant_id', '=', tenantId)
          .where('email_id', 'in', emailIds)
          .where('file_id', 'is not', null)
          .execute();

        const bodies = await db
          .selectFrom('email_bodies')
          .select(['email_id', 'storage_key'])
          .where('tenant_id', '=', tenantId)
          .where('email_id', 'in', emailIds)
          .where('storage_key', 'is not', null)
          .execute();

        // The delete repeats every condition of the candidate query. A person can comment on,
        // assign, star or close one of these messages — or the sync can re-attach it — between the
        // select above and this statement; deleting by id alone destroyed that work. Only the rows
        // still eligible right now are deleted, and only their storage is purged below.
        const deleted = await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
          trx
            .deleteFrom('emails')
            .where('tenant_id', '=', tenantId)
            .where('id', 'in', emailIds)
            .where('detached_at', 'is not', null)
            .where('detached_at', '<', sql<Date>`now() - make_interval(days => ${DETACHED_EMAIL_RETENTION_DAYS})`)
            .where('assigned_to', 'is', null)
            .where('is_favourite', '=', false)
            .where((eb) => eb.or([eb('status', 'is', null), eb('status', '<>', 'closed')]))
            .where((eb) =>
              eb.not(
                eb.exists(
                  eb
                    .selectFrom('email_comments as c')
                    .select('c.id')
                    .where('c.tenant_id', '=', tenantId)
                    .whereRef('c.email_id', '=', 'emails.id'),
                ),
              ),
            )
            .returning('id')
            .execute(),
        );
        rowsDeleted += deleted.length;
        const deletedIds = new Set(deleted.map((r) => String(r.id)));

        const fileIds = [
          ...new Set(attachmentFiles.filter((r) => deletedIds.has(String(r.email_id))).map((r) => String(r.file_id))),
        ];
        await purgeUnreferencedFiles(db, storageService, tenantId, fileIds);

        const bodyKeys = bodies.filter((r) => deletedIds.has(String(r.email_id))).map((r) => String(r.storage_key));
        for (const key of bodyKeys) {
          try {
            await storageService.delete(key);
          } catch (err) {
            logger.error({ err }, `Failed to delete pruned email body blob ${key}`);
          }
        }
      } catch (err) {
        logger.error({ err, tenantId }, 'Pruning detached emails failed for one workspace; continuing');
        failedTenantIds.push(tenantId);
      }
    }

    if (candidates.rows.length < RETENTION_BATCH) break;
  }

  return { rows: rowsDeleted, failedTenantIds };
}

export async function handlePruneRetention(db: Kysely<Models>): Promise<void> {
  // Completed background jobs older than the retention window — this is the sole owner of
  // routine background_jobs pruning (the scheduled-deletions handler used to also prune
  // completed jobs on its own overlapping schedule; that's been removed in favor of this job).
  const prunedCompletedJobs = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM background_jobs
      WHERE ctid IN (
        SELECT ctid FROM background_jobs
        WHERE status = 'completed'
          AND updated_at < now() - make_interval(days => ${COMPLETED_JOBS_RETENTION_DAYS})
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Failed jobs are the only dead-letter record of what went wrong, so they get a much longer
  // window than completed jobs. The currently-'processing' retention job itself is never matched.
  const prunedFailedJobs = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM background_jobs
      WHERE ctid IN (
        SELECT ctid FROM background_jobs
        WHERE status = 'failed'
          AND updated_at < now() - make_interval(days => ${FAILED_JOBS_RETENTION_DAYS})
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Processed Stripe/webhook events past their retention window, plus failed ones — failed rows
  // may have a NULL processed_at (they never reached 'processed'), so fall back to updated_at,
  // which trg_webhook_events_updated_at bumps on every status change.
  const prunedWebhooks = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM webhook_events
      WHERE ctid IN (
        SELECT ctid FROM webhook_events
        WHERE (status = 'processed'
                AND processed_at < now() - make_interval(days => ${WEBHOOK_EVENTS_RETENTION_DAYS}))
           OR (status = 'failed'
                AND updated_at < now() - make_interval(days => ${WEBHOOK_EVENTS_RETENTION_DAYS}))
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Long-expired sessions (revocation/sign-out handles the live ones; this sweeps
  // the rows that just linger). NULL expires_at means non-expiring — left alone.
  const prunedSessions = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM sessions
      WHERE ctid IN (
        SELECT ctid FROM sessions
        WHERE expires_at IS NOT NULL
          AND expires_at < now() - make_interval(days => ${EXPIRED_SESSION_GRACE_DAYS})
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Dead giving-portal links (donor self-service pages): a link stays queryable for 90 days past
  // its expiry or revocation purely so the staff panel can still say "last used", then goes. Live
  // links are never touched — their own expires_at is the retention that matters.
  const prunedDonorPortalLinks = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM donor_portal_links
      WHERE ctid IN (
        SELECT ctid FROM donor_portal_links
        WHERE (expires_at < now() - make_interval(days => ${DONOR_PORTAL_LINK_GRACE_DAYS}))
           OR (revoked_at IS NOT NULL
                AND revoked_at < now() - make_interval(days => ${DONOR_PORTAL_LINK_GRACE_DAYS}))
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Dashboard snapshot history past the trend window. The newest row per tenant is always inside
  // the window by construction (the nightly sweep rewrites it), so this only ever removes history.
  const prunedDashboardSnapshots = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM dashboard_stats_snapshots
      WHERE ctid IN (
        SELECT ctid FROM dashboard_stats_snapshots
        WHERE snapshot_date < now() - make_interval(days => ${DASHBOARD_SNAPSHOT_RETENTION_DAYS})
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Automation run history past the window — except rows whose enrollment is still active, which
  // the drip stepper's send/exit conditions may yet read (see WORKFLOW_RUN_RETENTION_DAYS). The
  // NOT EXISTS also passes rows with a NULL enrollment_id: they belong to no sequence, so no
  // stepper will ever read them again.
  const prunedWorkflowRuns = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM workflow_runs
      WHERE ctid IN (
        SELECT r.ctid FROM workflow_runs r
        WHERE r.created_at < now() - make_interval(days => ${WORKFLOW_RUN_RETENTION_DAYS})
          AND NOT EXISTS (
            SELECT 1 FROM workflow_enrollments e
            WHERE e.id = r.enrollment_id AND e.status = 'active')
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Bell notifications past the window — the bell shows the newest 20, so these are unreachable.
  const prunedNotifications = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM notifications
      WHERE ctid IN (
        SELECT ctid FROM notifications
        WHERE created_at < now() - make_interval(days => ${NOTIFICATION_RETENTION_DAYS})
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Companion idempotency ledger rows old enough that no session could still replay them.
  const prunedCompanionOps = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM companion_ops
      WHERE ctid IN (
        SELECT ctid FROM companion_ops
        WHERE created_at < now() - make_interval(days => ${COMPANION_OPS_RETENTION_DAYS})
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Counts of finished periods. The longest period counted is a day, so after two days no reader is
  // left. The limiter also removes them as it runs, but only while something calls it.
  const prunedRateLimits = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM rate_limits
      WHERE ctid IN (
        SELECT ctid FROM rate_limits
        WHERE window_start < now() - make_interval(days => ${RATE_LIMIT_RETENTION_DAYS})
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Mailbox sign-ins nobody confirmed. They hold tokens, so they go as soon as they are of no use.
  const prunedPendingMailboxes = await deleteInBatches(db, async (trx) => {
    const res = await sql`
      DELETE FROM pending_mailbox_connections
      WHERE ctid IN (
        SELECT ctid FROM pending_mailbox_connections
        WHERE expires_at < now()
        LIMIT ${RETENTION_BATCH})
    `.execute(trx);
    return res.numAffectedRows ?? 0n;
  });

  // Volunteers' ended device sessions, approval and organizer links, and street claims.
  let prunedVolunteerAccess = 0n;
  for (const table of VOLUNTEER_ACCESS_TABLES) {
    prunedVolunteerAccess += await deleteInBatches(db, async (trx) => {
      const res = await sql`
        DELETE FROM ${sql.table(table)}
        WHERE ctid IN (
          SELECT ctid FROM ${sql.table(table)}
          WHERE expires_at < now() - make_interval(days => ${VOLUNTEER_ACCESS_GRACE_DAYS})
          LIMIT ${RETENTION_BATCH})
      `.execute(trx);
      return res.numAffectedRows ?? 0n;
    });
  }

  // Expired export files. Deleting the row alone would leave the CSV in blob storage forever, so
  // this one sweeps the blob too — see pruneExpiredExports.
  const prunedExports = await pruneExpiredExports(db);

  // Retained original uploads past the published 90-day window. The import row itself stays —
  // only the file and the key pointing at it go. See pruneExpiredImportSourceFiles.
  const prunedImportSources = await pruneExpiredImportSourceFiles(db);

  // Synced messages that left the mailbox folder upstream long ago and that nobody in the CRM ever
  // commented on, assigned, closed or starred — see pruneDetachedEmails.
  const prunedDetachedEmails = await pruneDetachedEmails(db);

  logger.info(
    {
      prunedCompletedJobs: prunedCompletedJobs.toString(),
      prunedFailedJobs: prunedFailedJobs.toString(),
      prunedWebhooks: prunedWebhooks.toString(),
      prunedSessions: prunedSessions.toString(),
      prunedDashboardSnapshots: prunedDashboardSnapshots.toString(),
      prunedWorkflowRuns: prunedWorkflowRuns.toString(),
      prunedNotifications: prunedNotifications.toString(),
      prunedCompanionOps: prunedCompanionOps.toString(),
      prunedDonorPortalLinks: prunedDonorPortalLinks.toString(),
      prunedRateLimits: prunedRateLimits.toString(),
      prunedPendingMailboxes: prunedPendingMailboxes.toString(),
      prunedVolunteerAccess: prunedVolunteerAccess.toString(),
      prunedExports: prunedExports.rows,
      exportBlobDeleteFailures: prunedExports.blobFailures,
      prunedImportSourceFiles: prunedImportSources.rows,
      importSourceBlobDeleteFailures: prunedImportSources.blobFailures,
      prunedDetachedEmails: prunedDetachedEmails.rows,
    },
    'Retention prune complete',
  );

  await scheduleNextRun(db, 'prune_retention', CRON_JOBS.prune_retention);

  // After the next run is queued. The worker retries the job and, once the attempts are used up, marks
  // it failed, which the ops watchdog reports. A retry is safe: every sweep above selects only what is
  // still past its window.
  if (prunedDetachedEmails.failedTenantIds.length > 0) {
    const failed = prunedDetachedEmails.failedTenantIds;
    throw new Error(`Pruning detached emails failed for ${failed.length} workspace(s): ${failed.join(', ')}`);
  }
}

/** The records whose changes can make or remove a possible duplicate. */
const DUPLICATE_CHECKED_TABLES = ['persons', 'households', 'companies'] as const;

/**
 * Workspaces that were never checked for duplicates, or changed since their last check began. Counting
 * from its beginning, and only when it succeeded (`tenants.duplicates_checked_at`), means that a
 * failed check is repeated and a record saved during a check is not missed.
 */
async function findTenantsToCheckForDuplicates(db: Kysely<Models>): Promise<string[]> {
  const rows = await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
    trx
      .selectFrom('tenants')
      .select('tenants.id')
      .where((eb) =>
        eb.or([
          eb('tenants.duplicates_checked_at', 'is', null),
          ...DUPLICATE_CHECKED_TABLES.map(
            (table) => sql<boolean>`EXISTS (
              SELECT 1 FROM ${sql.table(table)} AS changed
               WHERE changed.tenant_id = tenants.id AND changed.updated_at > tenants.duplicates_checked_at)`,
          ),
        ]),
      )
      .orderBy('tenants.id')
      .execute(),
  );
  return rows.map((row) => String(row.id));
}

/** The time by the database's clock, which also dates every change to a record. */
async function databaseNow(db: Kysely<Models>): Promise<Date> {
  const { rows } = await sql<{ now: Date }>`SELECT now() AS now`.execute(db);
  const now = rows[0]?.now;
  if (!now) throw new Error('The database returned no time');
  return now;
}

export async function handleRecomputeAllDuplicates(db: Kysely<Models>): Promise<void> {
  const maintenanceSvc = new DuplicateMaintenanceService();
  const failedTenantIds: string[] = [];

  try {
    for (const tenantId of await findTenantsToCheckForDuplicates(db)) {
      try {
        const startedAt = await databaseNow(db);
        await maintenanceSvc.recomputeAllDuplicates(tenantId);
        await db.updateTable('tenants').set({ duplicates_checked_at: startedAt }).where('id', '=', tenantId).execute();
      } catch (tenantErr) {
        logger.error({ err: tenantErr }, `Failed to recompute duplicates for tenant ${tenantId}`);
        failedTenantIds.push(tenantId);
      }
    }
    // Thrown after the last workspace, so the job is tried again and reported. A retry visits only
    // the workspaces that are still unchecked.
    throwIfWorkspacesFailed('The duplicate check', failedTenantIds);
  } finally {
    // In a finally so a failing run still seeds its successor.
    await scheduleNextRun(db, 'recompute_all_duplicates', CRON_JOBS.recompute_all_duplicates);
  }
}

export async function handleRecomputeAddressFingerprints(
  payload: JobPayloadOf<'recompute_address_fingerprints'>,
  db: Kysely<Models>,
): Promise<void> {
  const tenantIds: string[] = [];
  if (payload.tenant_id) {
    tenantIds.push(payload.tenant_id);
  } else {
    const tenants = await db.selectFrom('tenants').select('id').execute();
    for (const tenant of tenants) {
      tenantIds.push(String(tenant.id));
    }
  }

  const failedTenantIds: string[] = [];
  try {
    for (const tenantId of tenantIds) {
      try {
        await recomputeTenantAddressFingerprints(tenantId, db);
      } catch (tenantErr) {
        logger.error({ err: tenantErr }, `Failed to recompute address fingerprints for tenant ${tenantId}`);
        failedTenantIds.push(tenantId);
      }
    }
    // Thrown after the last workspace, so the job is tried again and reported. Computing the
    // fingerprints of a workspace twice gives the same result.
    throwIfWorkspacesFailed('Recomputing the address fingerprints', failedTenantIds);
  } finally {
    // Schedule next run if periodic/cron-like (no tenant_id). In a finally so a failing run still
    // seeds its successor.
    if (!payload.tenant_id) {
      await scheduleNextRun(db, 'recompute_address_fingerprints', CRON_JOBS.recompute_address_fingerprints);
    }
  }
}

export async function handleGeocodeHousehold(
  payload: JobPayloadOf<'geocode_household'>,
  db: Kysely<Models>,
): Promise<void> {
  const { household_id: householdId, tenant_id: tenantId } = payload;

  // The workspace may have changed plan or been closed since the job was queued, possibly days ago.
  if (!isMockOrTestGeocode()) {
    const standing = await geocodeStanding(db, tenantId);
    if (standing === 'plan') {
      await markGeocodingSkipped(db, tenantId, [householdId]);
      return;
    }
    // Nobody asked for this household, so only the free files: a paid lookup waits until it is opened.
    if (standing === 'when_opened' && !payload.opened) {
      if (!(await placeFromFreeFiles(db, tenantId, householdId))) {
        await markGeocodingSkipped(db, tenantId, [householdId]);
      }
      return;
    }
    if (standing === 'on_hold') {
      const until = new Date(Date.now() + DAY_MS);
      await postponeWorkspaceGeocodeJobs(db, tenantId, until);
      throw new JobPostponedError('The workspace is suspended, paused or scheduled for deletion', until);
    }
  }

  try {
    await geocodeAndMapHousehold(householdId, tenantId, db);
  } catch (err) {
    if (err instanceof GeocodeLimitReachedError) {
      await placeApproximately(db, tenantId, householdId);
      const waitedBefore = await waitForGoogle(db, tenantId, householdId);
      if (waitedBefore) await moveGeocodeJobsToLaterDays(db, tenantId, err.scope, err.nextDay);
      throw new JobPostponedError(err.message, err.nextDay);
    }
    if (err instanceof GeocodePausedError) {
      await moveGeocodeJobsPast(db, err.until);
      throw new JobPostponedError(err.message, err.until);
    }
    if (err instanceof GeocodeTemporaryError) throw new OutsideServiceError(err.message);
    throw err;
  }
}

/** One page of households, keyset-paginated by id, carrying only the columns the fingerprint
 *  helpers need (the previous version loaded every column of every household into memory).
 *  Return type is inferred: the row shape follows the Kysely model's column types exactly. */
async function fetchHouseholdFingerprintPage(db: Kysely<Models>, tenantId: string, cursorId: string | null) {
  let query = db
    .selectFrom('households')
    .select([
      'id',
      'street_num',
      'street1',
      'street2',
      'apt',
      'city',
      'state',
      'zip',
      'country',
      'address_fp_street',
      'address_fp_full',
    ])
    .where('tenant_id', '=', tenantId)
    .orderBy('id', 'asc')
    .limit(ADDRESS_FINGERPRINT_PAGE_SIZE);

  if (cursorId !== null) {
    query = query.where('id', '>', cursorId);
  }

  return query.execute();
}

async function recomputeTenantAddressFingerprints(tenantId: string, db: Kysely<Models>): Promise<void> {
  let cursorId: string | null = null;
  let totalChanged = 0;

  for (;;) {
    const households = await fetchHouseholdFingerprintPage(db, tenantId, cursorId);
    if (households.length === 0) break;

    const changed: { id: string; fpStreet: string | null; fpFull: string | null }[] = [];
    for (const hh of households) {
      const fp_street = fingerprintStreet({
        street_num: hh.street_num,
        street1: hh.street1,
        street2: hh.street2,
      });
      const fp_full = fingerprintFull({
        apt: hh.apt,
        street_num: hh.street_num,
        street1: hh.street1,
        street2: hh.street2,
        city: hh.city,
        state: hh.state,
        zip: hh.zip,
        country: hh.country,
      });

      if (hh.address_fp_street !== fp_street || hh.address_fp_full !== fp_full) {
        changed.push({ id: hh.id, fpStreet: fp_street, fpFull: fp_full });
      }
    }

    // One round trip per chunk (not per row): batch every changed row in this page into a
    // single UPDATE ... FROM (VALUES ...) statement.
    if (changed.length > 0) {
      const values = sql.join(changed.map((c) => sql`(${c.id}::bigint, ${c.fpStreet}::text, ${c.fpFull}::text)`));

      await sql`
        UPDATE households AS h
        SET address_fp_street = v.fp_street,
            address_fp_full = v.fp_full,
            updated_at = now()
        FROM (VALUES ${values}) AS v(id, fp_street, fp_full)
        WHERE h.id = v.id AND h.tenant_id = ${tenantId}
      `.execute(db);
      totalChanged += changed.length;
    }

    const lastRow = households.at(-1);
    // Unreachable: the `households.length === 0` check above guarantees an element exists here;
    // this guard exists only to satisfy noUncheckedIndexedAccess.
    if (!lastRow) break;
    cursorId = lastRow.id;
    if (households.length < ADDRESS_FINGERPRINT_PAGE_SIZE) break;
  }

  // Only rebuild the duplicates table when this pass actually changed a fingerprint. The rebuild
  // includes a full per-tenant DELETE, so an unconditional call here rewrote every tenant's
  // whole potential_duplicates table nightly even when nothing changed — pure dead-tuple churn.
  // The sibling recompute_all_duplicates cron has its own updated_at change gate and still covers
  // person/company edits; this tail call exists only so household-address changes take effect in
  // the same pass that fingerprinted them.
  if (totalChanged > 0) {
    const maintenanceSvc = new DuplicateMaintenanceService();
    await maintenanceSvc.recomputeAllDuplicates(tenantId);
  }
}

/** Shows the user that no lookup will follow: without it the household reads "Locating…" for good. */
export const geocodeFailureHook: JobFailureHook = {
  name: 'geocode',
  requiresRowMarkedFailed: true,
  matches: (payload) =>
    payload.type === 'geocode_household' && Boolean(payload.tenant_id) && Boolean(payload.household_id),
  async onPermanentFailure({ db, payload }) {
    await markGeocodingGivenUp(db, String(payload.tenant_id), String(payload.household_id));
  },
};
