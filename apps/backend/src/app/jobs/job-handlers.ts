import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { jobPayloadSchema, legacyImportJobSchema } from '../lib/jobs/job-payloads';
import { handleRefundApplicationFee } from './handlers/application-fee.handlers';
import {
  handleAssociateFreeTierDomains,
  handleCheckAllUsageLimits,
  handleCheckUsageLimits,
  handleSyncSubscriptionCollection,
  handleZapierTrigger,
} from './handlers/billing.handlers';
import { handleMatchBoundaries, handleSweepUnmatchedBoundaries } from './handlers/boundaries.handlers';
import { handlePurgeCanvassPings } from './handlers/canvass-live.handlers';
import { handleSweepNewsletterImages } from './handlers/newsletter-images.handlers';
import { handleRefreshDashboardStats, handleRefreshDashboardStatsTenant } from './handlers/dashboard-stats.handlers';
import { handlePerformScheduledDeletions } from './handlers/deletions.handlers';
import {
  handleNotifyDonorPledgeCancelled,
  handleNotifyDonorPledgeFailed,
  handleSendDonorPortalLink,
} from './handlers/donor-portal.handlers';
import { handleMaterializeDemoAttachments } from './handlers/demo.handlers';
import { handleExportCsv } from './handlers/export.handlers';
import { handleImportCsvJob, handleLegacyImportJob } from './handlers/import.handlers';
import { handleTriggerListJoined } from './handlers/lists.handlers';
import {
  handleTriggerContactCreated,
  handleTriggerDonationRecorded,
  handleTriggerTagAdded,
} from './handlers/triggers.handlers';
import {
  handleCleanupActivities,
  handleDeleteUnusedUpload,
  handlePruneRetention,
  handleEnrichCompanyGoogle,
  handleGeocodeHousehold,
  handleRecomputeAddressFingerprints,
  handleRecomputeAllDuplicates,
  handleRefreshCompaniesGoogle,
  handleRefreshList,
} from './handlers/maintenance.handlers';
import { handleRecoverMissedEvents } from './handlers/missed-events.handlers';
import {
  handleProcessScheduledNewsletters,
  handlePruneNewsletterEvents,
  handleSendNewsletter,
} from './handlers/newsletter.handlers';
import {
  handleCheckDueTasks,
  handleProcessMentions,
  handleSendEventRegistrationConfirmation,
  handleSendEventReminder,
  handleSendFormNotifications,
  handleSendShiftReminder,
  handleSendSms,
  handleSendSubscriptionConfirmation,
  handleSendTransactionalEmail,
  handleSendWebformNotifications,
} from './handlers/notifications.handlers';
import { handleOpsWatchdog, handleSendBugReportEmail } from './handlers/ops.handlers';
import {
  handleBackfillDonationAcknowledgements,
  handleIssueDonationAcknowledgement,
  handleRenderReceiptPdf,
  handleRunYearEndStatements,
} from './handlers/receipts.handlers';
import { handlePurgeDowngradedInboxes } from './handlers/inbox-purge.handlers';
import { handleGoogleSync, handleMsSync, handleScheduleSyncJobs } from './handlers/sync.handlers';
import {
  handleDetectDateArrivals,
  handleDetectLapsedSupporters,
  handleDetectTaskSlaBreaches,
  handleProcessDripWorkflows,
} from './handlers/workflows.handlers';
import { handleSendAutomationEmail } from './handlers/automation-mail.handlers';
import {
  handleCancelWipedTenantSubscription,
  handleCloseWipedTenantGifts,
  handleDeleteWipedTenantFiles,
} from './handlers/wiped-tenant.handlers';

export { checkDueTasks } from './handlers/notifications.handlers';

// `type` is `.optional()` deliberately: with a bare `z.unknown()` Zod 4 treats the key as
// required, so a payload carrying no `type` at all failed this probe outright. That was harmless
// while the only consumer was the error label (both paths produce 'unknown'), but the legacy
// import drain below has to be able to tell "no type key" apart from "probe failed".
const typeProbeSchema = z.looseObject({ type: z.unknown().optional() });

/**
 * Background job dispatcher. Parses the raw queue payload against the typed
 * job schemas and routes it to the matching domain handler in `./handlers/`.
 *
 * `workerId` is the `locked_by` value of this claim. A handler that must stop once the job row has
 * been handed to another worker needs it, because the row's id and status do not change then.
 */
export async function executeJob(
  payload: unknown,
  db: Kysely<Models>,
  jobId?: string,
  workerId?: string,
): Promise<void> {
  const typed = jobPayloadSchema.safeParse(payload);

  if (!typed.success) {
    const probe = typeProbeSchema.safeParse(payload);
    const typeLabel = probe.success && probe.data.type !== undefined ? String(probe.data.type) : 'unknown';

    // ONE-RELEASE DRAIN SHIM — delete with `legacyImportJobSchema` and `handleLegacyImportJob`.
    // Imports queued before 2026-08-05 carry no `type` at all and are recognised by their shape
    // (`import_id` + `storage_key`). Without this branch such a row throws below, retries to
    // exhaustion, dead-letters, and the member's import is marked failed. The `type === undefined`
    // guard keeps this from swallowing a genuinely unknown, discriminated payload.
    if (probe.success && probe.data.type === undefined) {
      const legacyImport = legacyImportJobSchema.safeParse(payload);
      if (legacyImport.success) {
        await handleLegacyImportJob(legacyImport.data, db);
        return;
      }
    }

    // Unrecognized payload (e.g. a job type retired in a newer deploy). Throwing is the correct
    // terminal path: the worker retries with backoff up to the row's max_attempts, then
    // dead-letters it as status='failed' with this message stored on the row.
    throw new Error(`Unsupported background job type: ${typeLabel}`);
  }

  const job = typed.data;
  switch (job.type) {
    case 'issue-donation-acknowledgement':
      await handleIssueDonationAcknowledgement(job);
      break;
    case 'backfill-donation-acknowledgements':
      await handleBackfillDonationAcknowledgements(job, db);
      break;
    case 'render-receipt-pdf':
      await handleRenderReceiptPdf(job, db);
      break;
    case 'run-year-end-statements':
      await handleRunYearEndStatements(job, db);
      break;
    case 'refund-application-fee':
      await handleRefundApplicationFee(job);
      break;
    case 'cancel-wiped-tenant-subscription':
      await handleCancelWipedTenantSubscription(job);
      break;
    case 'close-wiped-tenant-gifts':
      await handleCloseWipedTenantGifts(job);
      break;
    case 'delete-wiped-tenant-files':
      await handleDeleteWipedTenantFiles(job);
      break;
    case 'send-donor-portal-link':
      await handleSendDonorPortalLink(job, db, jobId);
      break;
    case 'notify-donor-pledge-cancelled':
      await handleNotifyDonorPledgeCancelled(job, db);
      break;
    case 'notify-donor-pledge-failed':
      await handleNotifyDonorPledgeFailed(job, db, jobId);
      break;
    case 'refresh_list':
      await handleRefreshList(job);
      break;
    case 'trigger_list_joined':
      await handleTriggerListJoined(job, jobId);
      break;
    case 'trigger_contact_created':
      await handleTriggerContactCreated(job, jobId);
      break;
    case 'trigger_tag_added':
      await handleTriggerTagAdded(job, jobId);
      break;
    case 'trigger_donation_recorded':
      await handleTriggerDonationRecorded(job, db, jobId);
      break;
    case 'enrich_company_google':
      await handleEnrichCompanyGoogle(job, db);
      break;
    case 'refresh_companies_google':
      await handleRefreshCompaniesGoogle(job, db);
      break;
    case 'cleanup_activities':
      await handleCleanupActivities(db);
      break;
    case 'prune_retention':
      await handlePruneRetention(db);
      break;
    case 'delete-unused-upload':
      await handleDeleteUnusedUpload(job, db);
      break;
    case 'recompute_all_duplicates':
      await handleRecomputeAllDuplicates(db);
      break;
    case 'refresh_dashboard_stats':
      await handleRefreshDashboardStats(db);
      break;
    case 'refresh_dashboard_stats_tenant':
      await handleRefreshDashboardStatsTenant(job, db);
      break;
    case 'recompute_address_fingerprints':
      await handleRecomputeAddressFingerprints(job, db);
      break;
    case 'geocode_household':
      await handleGeocodeHousehold(job, db);
      break;
    case 'match_boundaries':
      await handleMatchBoundaries(job, db, jobId);
      break;
    case 'sweep_unmatched_boundaries':
      await handleSweepUnmatchedBoundaries(db);
      break;
    case 'purge_canvass_pings':
      await handlePurgeCanvassPings(db);
      break;
    case 'sweep_newsletter_images':
      await handleSweepNewsletterImages(db);
      break;
    case 'materialize_demo_attachments':
      await handleMaterializeDemoAttachments(job, db);
      break;
    case 'schedule_sync_jobs':
      await handleScheduleSyncJobs(db);
      break;
    case 'google_sync':
      await handleGoogleSync(job, db);
      break;
    case 'ms_sync':
      await handleMsSync(job, db);
      break;
    case 'send-form-notifications':
      await handleSendFormNotifications(job, db, jobId);
      break;
    case 'send-shift-reminder':
      await handleSendShiftReminder(job, db);
      break;
    case 'send-webform-notifications':
      await handleSendWebformNotifications(job, db);
      break;
    case 'send-event-registration-confirmation':
      await handleSendEventRegistrationConfirmation(job, db, jobId);
      break;
    case 'send-event-reminder':
      await handleSendEventReminder(job, db);
      break;
    case 'send-transactional-email':
      await handleSendTransactionalEmail(job, db);
      break;
    case 'send-sms':
      await handleSendSms(job);
      break;
    case 'send-subscription-confirmation':
      await handleSendSubscriptionConfirmation(job, db, jobId);
      break;
    case 'check_due_tasks':
      await handleCheckDueTasks(db);
      break;
    case 'process_mentions':
      await handleProcessMentions(job, db);
      break;
    case 'ops_watchdog':
      await handleOpsWatchdog(db);
      break;
    case 'recover_missed_events':
      await handleRecoverMissedEvents(db);
      break;
    case 'send-bug-report-email':
      await handleSendBugReportEmail(job, db);
      break;
    case 'send-newsletter':
      await handleSendNewsletter(job, db, jobId ? { jobId, workerId: workerId ?? null } : undefined);
      break;
    case 'prune_newsletter_events':
      await handlePruneNewsletterEvents(db);
      break;
    case 'process_scheduled_newsletters':
      await handleProcessScheduledNewsletters(db);
      break;
    case 'process_drip_workflows':
      await handleProcessDripWorkflows(db);
      break;
    case 'send-automation-email':
      await handleSendAutomationEmail(db, job);
      break;
    case 'detect_date_arrivals':
      await handleDetectDateArrivals(db);
      break;
    case 'detect_lapsed_supporters':
      await handleDetectLapsedSupporters(db);
      break;
    case 'detect_task_sla_breaches':
      await handleDetectTaskSlaBreaches(db);
      break;
    case 'perform_scheduled_deletions':
      await handlePerformScheduledDeletions(db);
      break;
    case 'purge_downgraded_inboxes':
      await handlePurgeDowngradedInboxes(db);
      break;
    case 'zapier_trigger':
      await handleZapierTrigger(job);
      break;
    case 'check_usage_limits':
      await handleCheckUsageLimits(job, db);
      break;
    case 'check_all_usage_limits':
      await handleCheckAllUsageLimits(db);
      break;
    case 'associate_free_tier_domains':
      await handleAssociateFreeTierDomains(job, db);
      break;
    case 'sync_subscription_collection':
      await handleSyncSubscriptionCollection(job);
      break;
    case 'export_csv':
      await handleExportCsv(job, db);
      break;
    case 'import_csv':
      // The job row's own id and the claim's worker id let the handler tell its own 'processing' row
      // apart from a rival job for the same import before it enqueues the next segment.
      await handleImportCsvJob(job, db, { jobId, workerId });
      break;
    default: {
      const _exhaustive: never = job;
      throw new Error(`Unsupported background job type: ${JSON.stringify(_exhaustive)}`);
    }
  }
}
