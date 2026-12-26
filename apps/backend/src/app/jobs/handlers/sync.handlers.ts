import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import { planAllowsFeature } from '@common';
import { env } from '../../../env';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import { MailboxReconnectRequiredError, RECONNECT_REQUIRED } from '../../modules/emails/services/mailbox-reconnect';
import { GoogleOAuthService } from '../../modules/google-sync/google-oauth.service';
import { GoogleSyncService } from '../../modules/google-sync/google-sync.service';
import { MsOAuthService } from '../../modules/ms-sync/ms-oauth.service';
import { MsSyncService } from '../../modules/ms-sync/ms-sync.service';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import type { JobFailureHook } from '../../lib/jobs/job-failure-hook';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { scheduleNextRun } from '../../lib/jobs/reschedule';

export async function handleScheduleSyncJobs(db: Kysely<Models>): Promise<void> {
  await queueUserSyncJobs(db);

  await scheduleNextRun(db, 'schedule_sync_jobs', CRON_JOBS.schedule_sync_jobs);
}

/**
 * The shared inbox is Grassroots+ (plans.ts GATED_FEATURES). Checked at processing time — not
 * just at the enqueue chokepoints — so a downgrade actually stops syncing even for a job that
 * was already queued when the plan changed. The connection (tokens) is left in place: on
 * upgrade the next `schedule_sync_jobs` cron tick resumes syncing with no user action.
 */
async function tenantMaySyncInbox(db: Kysely<Models>, tenantId: string): Promise<boolean> {
  const tenant = await db
    .selectFrom('tenants')
    .select('subscription_plan')
    .where('id', '=', tenantId)
    .executeTakeFirst();
  const allowed = planAllowsFeature(tenant?.subscription_plan, 'inbox');
  if (!allowed) {
    logger.info(`[plan-gate] skipping mailbox sync for tenant ${tenantId}: plan lacks the shared inbox`);
  }
  return allowed;
}

/**
 * Run a sync, and let the job finish normally when only the user can repair the mailbox. It has
 * already been marked and reported; throwing would retry the job and report each try. Every other
 * failure is thrown, so the job is retried as before.
 */
async function finishWhenReconnectRequired(sync: () => Promise<unknown>): Promise<void> {
  try {
    await sync();
  } catch (err) {
    if (!(err instanceof MailboxReconnectRequiredError)) throw err;
  }
}

function googleOAuthService(db: Kysely<Models>): GoogleOAuthService {
  return new GoogleOAuthService(db, {
    clientId: env.googleClientId ?? '',
    clientSecret: env.googleClientSecret ?? '',
    redirectUri: env.googleRedirectUri ?? `${env.apiUrl}/auth/google/callback`,
  });
}

function msOAuthService(db: Kysely<Models>): MsOAuthService {
  return new MsOAuthService(db, {
    clientId: env.msClientId ?? '',
    clientSecret: env.msClientSecret ?? '',
    tenantId: env.msTenantId ?? 'common',
    redirectUri: env.msRedirectUri ?? `${env.apiUrl}/auth/ms/callback`,
  });
}

export async function handleGoogleSync(payload: JobPayloadOf<'google_sync'>, db: Kysely<Models>): Promise<void> {
  if (!(await tenantMaySyncInbox(db, payload.tenantId))) return;
  const oauthSvc = googleOAuthService(db);
  const syncSvc = new GoogleSyncService(db, oauthSvc);
  await finishWhenReconnectRequired(() =>
    syncSvc.syncTenant(payload.tenantId, payload.campaignId, payload.requestedBy),
  );
}

export async function handleMsSync(payload: JobPayloadOf<'ms_sync'>, db: Kysely<Models>): Promise<void> {
  if (!(await tenantMaySyncInbox(db, payload.tenantId))) return;
  const oauthSvc = msOAuthService(db);
  const syncSvc = new MsSyncService(db, oauthSvc);
  await finishWhenReconnectRequired(() =>
    syncSvc.syncTenant(payload.tenantId, payload.campaignId, payload.requestedBy),
  );
}

/**
 * No catch here: a failure must fail the `schedule_sync_jobs` job, so the worker retries it and,
 * once the attempts are used up, marks it failed for the ops watchdog to report (and the worker
 * sends it to Sentry). A retry is safe — a mailbox that already has a pending or running sync job
 * is skipped, so nothing is queued twice.
 */
async function queueUserSyncJobs(db: Kysely<Models>): Promise<void> {
  // §15 — connections are per-campaign, so schedule one sync job per connected
  // (tenant, campaign) mailbox rather than one per tenant.
  // NOTE: unscoped by design — the cron enumerates every connected mailbox to fan out one sync
  // job per (tenant, campaign). Mailboxes marked as needing reconnection are left out: only the
  // user can repair those. Only the ids are read; the token secrets are never selected.
  // eslint-disable-next-line local/no-unscoped-db-query
  const googleTokens = await db
    .selectFrom('google_oauth_tokens')
    .select(['tenant_id', 'campaign_id'])
    .where('last_sync_error', 'is distinct from', RECONNECT_REQUIRED)
    .execute();
  // NOTE: unscoped by design — same cron fan-out as the Google list above; ids only, no secrets.
  // eslint-disable-next-line local/no-unscoped-db-query
  const msTokens = await db
    .selectFrom('ms_oauth_tokens')
    .select(['tenant_id', 'campaign_id'])
    .where('last_sync_error', 'is distinct from', RECONNECT_REQUIRED)
    .execute();

  // Shared inbox is Grassroots+: connected mailboxes on tenants below that (downgrades keep
  // their tokens) are skipped here, so no sync job is even enqueued. An upgrade needs no user
  // action — the next tick of this cron sees the plan and resumes.
  const tokenTenantIds = [...new Set([...googleTokens, ...msTokens].map((t) => String(t.tenant_id)))];
  const inboxAllowed = new Set<string>();
  if (tokenTenantIds.length > 0) {
    const tenantRows = await db
      .selectFrom('tenants')
      .select(['id', 'subscription_plan'])
      .where('id', 'in', tokenTenantIds)
      .execute();
    for (const row of tenantRows) {
      if (planAllowsFeature(row.subscription_plan, 'inbox')) inboxAllowed.add(String(row.id));
    }
  }

  for (const token of googleTokens) {
    const tenantId = String(token.tenant_id);
    const campaignId = String(token.campaign_id);
    if (!inboxAllowed.has(tenantId)) continue;

    const existing = await db
      .selectFrom('background_jobs')
      .select('id')
      .where('status', 'in', ['pending', 'processing'])
      .where(sql`payload->>'type'`, '=', 'google_sync')
      .where(sql`payload->>'tenantId'`, '=', tenantId)
      .where(sql`payload->>'campaignId'`, '=', campaignId)
      .executeTakeFirst();

    if (!existing) {
      logger.info(`Auto-scheduling Google sync job for tenant ${tenantId} campaign ${campaignId}`);
      await db
        .insertInto('background_jobs')
        .values({
          tenant_id: tenantId,
          queue: 'default',
          status: 'pending',
          payload: JSON.stringify({
            type: 'google_sync',
            tenantId,
            campaignId,
            requestedBy: 'system',
          }),
          run_at: new Date(),
          max_attempts: 3,
        })
        .execute();
    }
  }

  for (const token of msTokens) {
    const tenantId = String(token.tenant_id);
    const campaignId = String(token.campaign_id);
    if (!inboxAllowed.has(tenantId)) continue;

    const existing = await db
      .selectFrom('background_jobs')
      .select('id')
      .where('status', 'in', ['pending', 'processing'])
      .where(sql`payload->>'type'`, '=', 'ms_sync')
      .where(sql`payload->>'tenantId'`, '=', tenantId)
      .where(sql`payload->>'campaignId'`, '=', campaignId)
      .executeTakeFirst();

    if (!existing) {
      logger.info(`Auto-scheduling MS sync job for tenant ${tenantId} campaign ${campaignId}`);
      await db
        .insertInto('background_jobs')
        .values({
          tenant_id: tenantId,
          queue: 'default',
          status: 'pending',
          payload: JSON.stringify({
            type: 'ms_sync',
            tenantId,
            campaignId,
            requestedBy: 'system',
          }),
          run_at: new Date(),
          max_attempts: 3,
        })
        .execute();
    }
  }
}

const SUPPORT_CODE_RADIX = 36;
const SUPPORT_CODE_START = 2;
const SUPPORT_CODE_END = 10;

/** A short code the user can quote to support, which the log line below carries too. */
function newSupportCode(): string {
  return Math.random().toString(SUPPORT_CODE_RADIX).slice(SUPPORT_CODE_START, SUPPORT_CODE_END).toUpperCase();
}

function isMailboxSyncOf(type: 'google_sync' | 'ms_sync'): JobFailureHook['matches'] {
  return (payload) => payload.type === type && Boolean(payload.tenantId) && Boolean(payload.campaignId);
}

/**
 * A mailbox sync that is given up writes the failure on the connection, so the inbox says the sync
 * failed and shows a support code. The next scheduled sync still runs.
 */
export const msSyncFailureHook: JobFailureHook = {
  name: 'ms-sync',
  matches: isMailboxSyncOf('ms_sync'),
  async onPermanentFailure({ cause, db, err, payload }) {
    const tenantId = String(payload.tenantId);
    const campaignId = String(payload.campaignId);
    const correlationId = newSupportCode();
    logger.error({ err, cause, correlationId, tenantId, campaignId }, 'MS sync permanently failed');
    await msOAuthService(db).recordSyncError(tenantId, campaignId, `The sync failed. Support code: ${correlationId}`);
  },
};

export const googleSyncFailureHook: JobFailureHook = {
  name: 'google-sync',
  matches: isMailboxSyncOf('google_sync'),
  async onPermanentFailure({ cause, db, err, payload }) {
    const tenantId = String(payload.tenantId);
    const campaignId = String(payload.campaignId);
    const correlationId = newSupportCode();
    logger.error({ err, cause, correlationId, tenantId, campaignId }, 'Google sync permanently failed');
    await googleOAuthService(db).recordSyncError(
      tenantId,
      campaignId,
      `The sync failed. Support code: ${correlationId}`,
    );
  },
};
