import type { Mock } from 'vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./handlers/application-fee.handlers');
vi.mock('./handlers/automation-mail.handlers');
vi.mock('./handlers/billing.handlers');
vi.mock('./handlers/boundaries.handlers');
vi.mock('./handlers/canvass-live.handlers');
vi.mock('./handlers/dashboard-stats.handlers');
vi.mock('./handlers/deletions.handlers');
vi.mock('./handlers/demo.handlers');
vi.mock('./handlers/donor-portal.handlers');
vi.mock('./handlers/export.handlers');
vi.mock('./handlers/import.handlers');
vi.mock('./handlers/inbox-purge.handlers');
vi.mock('./handlers/lists.handlers');
vi.mock('./handlers/maintenance.handlers');
vi.mock('./handlers/missed-events.handlers');
vi.mock('./handlers/newsletter-images.handlers');
vi.mock('./handlers/newsletter.handlers');
vi.mock('./handlers/notifications.handlers');
vi.mock('./handlers/ops.handlers');
vi.mock('./handlers/receipts.handlers');
vi.mock('./handlers/sync.handlers');
vi.mock('./handlers/triggers.handlers');
vi.mock('./handlers/wiped-tenant.handlers');
vi.mock('./handlers/workflows.handlers');

import { BaseRepository } from '../lib/base.repo';
import type { JobPayload, JobType } from '../lib/jobs/job-payloads';
import { jobPayloadSchema } from '../lib/jobs/job-payloads';
import * as applicationFee from './handlers/application-fee.handlers';
import * as automationMail from './handlers/automation-mail.handlers';
import * as billing from './handlers/billing.handlers';
import * as boundaries from './handlers/boundaries.handlers';
import * as canvassLive from './handlers/canvass-live.handlers';
import * as dashboardStats from './handlers/dashboard-stats.handlers';
import * as deletions from './handlers/deletions.handlers';
import * as demo from './handlers/demo.handlers';
import * as donorPortal from './handlers/donor-portal.handlers';
import * as exports from './handlers/export.handlers';
import * as imports from './handlers/import.handlers';
import * as inboxPurge from './handlers/inbox-purge.handlers';
import * as lists from './handlers/lists.handlers';
import * as maintenance from './handlers/maintenance.handlers';
import * as missedEvents from './handlers/missed-events.handlers';
import * as newsletterImages from './handlers/newsletter-images.handlers';
import * as newsletters from './handlers/newsletter.handlers';
import * as notifications from './handlers/notifications.handlers';
import * as ops from './handlers/ops.handlers';
import * as receipts from './handlers/receipts.handlers';
import * as sync from './handlers/sync.handlers';
import * as triggers from './handlers/triggers.handlers';
import * as wipedTenant from './handlers/wiped-tenant.handlers';
import * as workflows from './handlers/workflows.handlers';
import { executeJob } from './job-handlers';

/**
 * What a claimed queue row turns into: which handler runs, with which arguments, and that its failure
 * reaches the worker.
 *
 * The specs of the handlers call them directly, so none of them notices when the dispatcher stops passing
 * the job's id. That argument is optional, so the compiler does not notice either. The id is what keeps
 * a job that runs twice from starting an automation twice, and what lets a running job recognise its own row.
 */
const db = BaseRepository.dbInstance;
const JOB_ID = '4711';
const WORKER_ID = 'worker-1';

const tenant_id = '11';
const tenantId = tenant_id;
const user_id = '22';

/** Every field a payload can carry is set, so a field that the schema loses on the way shows up too. */
const JOBS: { [K in JobType]: [Omit<Extract<JobPayload, { type: K }>, 'type'>, unknown, (job: unknown) => unknown[]] } =
  {
    'issue-donation-acknowledgement': [
      { tenant_id, donation_id: '3', user_id },
      receipts.handleIssueDonationAcknowledgement,
      (job) => [job],
    ],
    'backfill-donation-acknowledgements': [
      { tenant_id, user_id, cursor: '9' },
      receipts.handleBackfillDonationAcknowledgements,
      (job) => [job, db],
    ],
    'render-receipt-pdf': [
      { tenant_id, receipt_id: '3', email: false, user_id },
      receipts.handleRenderReceiptPdf,
      (job) => [job, db],
    ],
    'run-year-end-statements': [
      { tenant_id, run_id: '3', user_id, year: 2024, cursor: '9', retry: 2 },
      receipts.handleRunYearEndStatements,
      (job) => [job, db],
    ],
    'refund-application-fee': [
      { tenant_id, application_fee_id: 'fee_1' },
      applicationFee.handleRefundApplicationFee,
      (job) => [job],
    ],
    'cancel-wiped-tenant-subscription': [
      { wiped_tenant_id: '3', subscription_id: 'sub_1', account_id: 'acct_1' },
      wipedTenant.handleCancelWipedTenantSubscription,
      (job) => [job],
    ],
    'close-wiped-tenant-gifts': [
      { wiped_tenant_id: '3', account_id: 'acct_1' },
      wipedTenant.handleCloseWipedTenantGifts,
      (job) => [job],
    ],
    'delete-wiped-tenant-files': [
      { wiped_tenant_id: '3', keys: ['uploads/3/a'] },
      wipedTenant.handleDeleteWipedTenantFiles,
      (job) => [job],
    ],
    'delete-unused-upload': [
      { upload_tenant_id: '3', storage_key: 'uploads/3/a' },
      maintenance.handleDeleteUnusedUpload,
      (job) => [job, db],
    ],
    'send-donor-portal-link': [
      { tenant_id, email: 'donor@example.com' },
      donorPortal.handleSendDonorPortalLink,
      (job) => [job, db, JOB_ID],
    ],
    'notify-donor-pledge-cancelled': [
      { tenant_id, pledge_id: '3', source: 'portal' },
      donorPortal.handleNotifyDonorPledgeCancelled,
      (job) => [job, db],
    ],
    'notify-donor-pledge-failed': [
      { tenant_id, pledge_id: '3' },
      donorPortal.handleNotifyDonorPledgeFailed,
      (job) => [job, db, JOB_ID],
    ],
    refresh_list: [{ tenant_id, list_id: '3', user_id }, maintenance.handleRefreshList, (job) => [job]],
    trigger_list_joined: [
      { tenant_id, list_id: '3', person_ids: ['4'] },
      lists.handleTriggerListJoined,
      (job) => [job, JOB_ID],
    ],
    trigger_contact_created: [
      { tenant_id, person_ids: ['4'] },
      triggers.handleTriggerContactCreated,
      (job) => [job, JOB_ID],
    ],
    trigger_tag_added: [
      { tenant_id, by_workflow_id: '5', pairs: [{ person_id: '4', tag_id: '6', tag_name: 'Donor' }] },
      triggers.handleTriggerTagAdded,
      (job) => [job, JOB_ID],
    ],
    trigger_donation_recorded: [
      { tenant_id, donation_id: '3' },
      triggers.handleTriggerDonationRecorded,
      (job) => [job, db, JOB_ID],
    ],
    enrich_company_google: [
      { tenant_id, company_id: '3', force: true },
      maintenance.handleEnrichCompanyGoogle,
      (job) => [job, db],
    ],
    refresh_companies_google: [{ tenant_id }, maintenance.handleRefreshCompaniesGoogle, (job) => [job, db]],
    cleanup_activities: [{}, maintenance.handleCleanupActivities, () => [db]],
    prune_retention: [{}, maintenance.handlePruneRetention, () => [db]],
    recompute_all_duplicates: [{}, maintenance.handleRecomputeAllDuplicates, () => [db]],
    refresh_dashboard_stats: [{}, dashboardStats.handleRefreshDashboardStats, () => [db]],
    refresh_dashboard_stats_tenant: [
      { tenant_id },
      dashboardStats.handleRefreshDashboardStatsTenant,
      (job) => [job, db],
    ],
    recompute_address_fingerprints: [{ tenant_id }, maintenance.handleRecomputeAddressFingerprints, (job) => [job, db]],
    geocode_household: [{ tenant_id, household_id: '3' }, maintenance.handleGeocodeHousehold, (job) => [job, db]],
    match_boundaries: [
      { tenant_id, set_id: '3', scope: 'unmatched', cursor: '9' },
      boundaries.handleMatchBoundaries,
      (job) => [job, db, JOB_ID],
    ],
    sweep_unmatched_boundaries: [{}, boundaries.handleSweepUnmatchedBoundaries, () => [db]],
    purge_canvass_pings: [{}, canvassLive.handlePurgeCanvassPings, () => [db]],
    recover_missed_events: [{}, missedEvents.handleRecoverMissedEvents, () => [db]],
    sweep_newsletter_images: [{}, newsletterImages.handleSweepNewsletterImages, () => [db]],
    materialize_demo_attachments: [{ tenant_id, user_id }, demo.handleMaterializeDemoAttachments, (job) => [job, db]],
    schedule_sync_jobs: [{}, sync.handleScheduleSyncJobs, () => [db]],
    google_sync: [{ tenantId, campaignId: '3', requestedBy: user_id }, sync.handleGoogleSync, (job) => [job, db]],
    ms_sync: [{ tenantId, campaignId: '3', requestedBy: user_id }, sync.handleMsSync, (job) => [job, db]],
    'send-form-notifications': [
      { tenantId, eventId: '3', email: 'v@example.com', firstName: 'A', lastName: 'B', mobile: '1', notes: 'n' },
      notifications.handleSendFormNotifications,
      (job) => [job, db, JOB_ID],
    ],
    'send-shift-reminder': [
      { tenantId, shiftId: '3', startTime: '2030-01-01T10:00:00.000Z' },
      notifications.handleSendShiftReminder,
      (job) => [job, db],
    ],
    'send-webform-notifications': [
      {
        tenantId,
        formId: '3',
        thankSubmitter: false,
        awaitsPayment: true,
        email: 'v@example.com',
        firstName: 'A',
        lastName: 'B',
        notes: 'n',
      },
      notifications.handleSendWebformNotifications,
      (job) => [job, db],
    ],
    'send-event-registration-confirmation': [
      { tenantId, registrationId: '3' },
      notifications.handleSendEventRegistrationConfirmation,
      (job) => [job, db, JOB_ID],
    ],
    'send-event-reminder': [
      { tenantId, registrationId: '3', startTime: '2030-01-01T10:00:00.000Z' },
      notifications.handleSendEventReminder,
      (job) => [job, db],
    ],
    'send-transactional-email': [
      {
        to: 'v@example.com',
        subject: 's',
        text: 't',
        html: '<p>t</p>',
        tenant_id,
        audience: 'contact',
        notificationSettingsLink: true,
        retry_blocked_until: '2030-01-01T10:00:00.000Z',
        retry_capped_until: '2030-01-01T11:00:00.000Z',
        send_before: '2030-01-01T12:00:00.000Z',
      },
      notifications.handleSendTransactionalEmail,
      (job) => [job, db],
    ],
    'send-sms': [{ to: '+14165550100', body: 'Your code is 123456' }, notifications.handleSendSms, (job) => [job]],
    'send-subscription-confirmation': [
      { tenantId, email: 'v@example.com', firstName: 'A', confirmUrl: 'https://example.com/c' },
      notifications.handleSendSubscriptionConfirmation,
      (job) => [job, db, JOB_ID],
    ],
    check_due_tasks: [{}, notifications.handleCheckDueTasks, () => [db]],
    process_mentions: [
      { tenant_id, commentText: '@A', commentLink: '/tasks/3', authorId: user_id, campaignId: '3' },
      notifications.handleProcessMentions,
      (job) => [job, db],
    ],
    ops_watchdog: [{}, ops.handleOpsWatchdog, () => [db]],
    'send-bug-report-email': [{ tenant_id, bugReportId: '3' }, ops.handleSendBugReportEmail, (job) => [job, db]],
    'send-newsletter': [
      {
        tenantId,
        newsletterId: '3',
        userId: user_id,
        offset: 1000,
        deliveredCount: 990,
        cursor: 'm@example.com',
        claimFailed: true,
      },
      newsletters.handleSendNewsletter,
      (job) => [job, db, { jobId: JOB_ID, workerId: WORKER_ID }],
    ],
    prune_newsletter_events: [{}, newsletters.handlePruneNewsletterEvents, () => [db]],
    process_scheduled_newsletters: [{}, newsletters.handleProcessScheduledNewsletters, () => [db]],
    process_drip_workflows: [{}, workflows.handleProcessDripWorkflows, () => [db]],
    'send-automation-email': [
      {
        tenantId,
        workflowRunId: '3',
        to: 'v@example.com',
        subject: 's',
        html: '<p>t</p>',
        text: 't',
        unsubscribeUrl: 'https://example.com/u',
        messageClass: 'marketing',
        meterOnSend: true,
      },
      automationMail.handleSendAutomationEmail,
      (job) => [db, job],
    ],
    detect_date_arrivals: [{}, workflows.handleDetectDateArrivals, () => [db]],
    detect_lapsed_supporters: [{}, workflows.handleDetectLapsedSupporters, () => [db]],
    detect_task_sla_breaches: [{}, workflows.handleDetectTaskSlaBreaches, () => [db]],
    perform_scheduled_deletions: [{}, deletions.handlePerformScheduledDeletions, () => [db]],
    purge_downgraded_inboxes: [{}, inboxPurge.handlePurgeDowngradedInboxes, () => [db]],
    zapier_trigger: [
      { tenant_id, event_type: 'person_created', subscription_id: '3', data: { id: '4' } },
      billing.handleZapierTrigger,
      (job) => [job],
    ],
    check_usage_limits: [{ tenant_id }, billing.handleCheckUsageLimits, (job) => [job, db]],
    check_all_usage_limits: [{}, billing.handleCheckAllUsageLimits, () => [db]],
    sync_subscription_collection: [{ tenant_id }, billing.handleSyncSubscriptionCollection, (job) => [job]],
    associate_free_tier_domains: [{ tenant_id }, billing.handleAssociateFreeTierDomains, (job) => [job, db]],
    import_csv: [
      {
        import_id: '3',
        tenant_id,
        user_id,
        source: 'persons',
        storage_key: 'imports/source/11/a.csv',
        mapping: { '0': 'email' },
        campaign_id: '5',
        tags: ['Door'],
        file_name: 'a.csv',
        duplicate_decision: 'merge',
        list_name: 'Friday',
      },
      imports.handleImportCsvJob,
      (job) => [job, db, { jobId: JOB_ID, workerId: WORKER_ID }],
    ],
    export_csv: [
      {
        export_id: '3',
        tenant_id,
        table: 'user_activity',
        entity: 'user_activity',
        options: {
          userId: user_id,
          entity: 'persons',
          activity: 'export',
          searchStr: 'a',
          includeArchived: true,
          campaignId: '5',
          sortModel: [{ colId: 'name', sort: 'asc' }],
        },
        columns: ['id'],
        user_id,
        file_name: 'a.csv',
        selected_ids: ['7'],
      },
      exports.handleExportCsv,
      (job) => [job, db],
    ],
  };

const HANDLERS = [
  applicationFee,
  automationMail,
  billing,
  boundaries,
  canvassLive,
  dashboardStats,
  deletions,
  demo,
  donorPortal,
  exports,
  imports,
  inboxPurge,
  lists,
  maintenance,
  missedEvents,
  newsletterImages,
  newsletters,
  notifications,
  ops,
  receipts,
  sync,
  triggers,
  wipedTenant,
  workflows,
].flatMap((module) => Object.values(module).filter((value): value is Mock => vi.isMockFunction(value)));

describe('executeJob', () => {
  afterEach(() => {
    for (const handler of HANDLERS) handler.mockReset();
  });

  it('knows every job type that can be queued', () => {
    const types = jobPayloadSchema.options.map((option) => option.shape.type.value);
    expect(Object.keys(JOBS).sort()).toEqual([...types].sort());
  });

  it.each(Object.entries(JOBS))('%s: runs its handler, and only that, with the stored job', async (type, entry) => {
    const [fields, handler, args] = entry;
    const payload = { type, ...fields };

    await executeJob(payload, db, JOB_ID, WORKER_ID);

    const called = HANDLERS.filter((candidate) => candidate.mock.calls.length > 0);
    expect(called).toEqual([handler]);
    expect(called[0]?.mock.calls).toEqual([args(payload)]);
  });

  it.each(Object.entries(JOBS))('%s: fails when its handler fails', async (type, entry) => {
    const [fields, handler] = entry;
    vi.mocked(handler as Mock).mockRejectedValueOnce(new Error('handler failed'));

    await expect(executeJob({ type, ...fields }, db, JOB_ID, WORKER_ID)).rejects.toThrow('handler failed');
  });
});
