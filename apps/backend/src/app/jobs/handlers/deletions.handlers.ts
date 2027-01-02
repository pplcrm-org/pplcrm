import { workspaceDeletedEmail } from '../../lib/mail/messages/workspace';
import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import { WHOLE_WORKSPACE_STATEMENT_TIMEOUT_MS, withStatementTimeout } from '../../lib/statement-timeout';
import { StorageService } from '../../lib/storage.service';
import { tombstoneAuthUser } from '../../lib/tombstone-user';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { isReservedStorageKey } from '../../lib/storage-key';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { deleteCustomHostnameQuietly } from '../../lib/cloudflare-custom-hostnames';
import { readCustomDomain } from '../../lib/custom-domain';
import { enqueueWipedTenantCleanup } from '../../lib/jobs/wiped-tenant-queue';
import { getConnectedAccountId } from '../../modules/donations/stripe-connect';

const mailService = new TransactionalEmailService({ defaultAudience: 'account' });

/**
 * Every tenant-scoped table, ordered children-before-parents, that a full tenant wipe must clear.
 * A table left out of this list holds NO-ACTION foreign keys into rows the wipe deletes later, which
 * aborts the whole delete transaction with a 23503 — that is exactly how the pre-2026-07-24 handler
 * silently stopped deleting any tenant that had ever used donations, canvassing, deliveries or
 * newsletter templates. The order is a topological sort of the schema's FK graph (only NO ACTION /
 * RESTRICT edges constrain the order; CASCADE / SET NULL edges do not).
 *
 * `deletions.handlers.spec.ts` asserts this list stays in sync with every live `tenant_id` table —
 * those in schema.sql AND those created by dated migrations (minus tables a later migration drops,
 * and the identity tables handled explicitly below) — so a new table can never silently reintroduce
 * the bug. Do NOT reorder casually — keep children before their parents.
 *
 * Deliberately excluded (handled explicitly in the identity block after this loop): `authusers`,
 * `profiles`, `sessions`, `passkeys` (identity), and `tenants` itself (the final delete).
 */
export const TENANT_SCOPED_TABLES = [
  'background_jobs',
  // Boundary layers and their polygons. Children first: boundary_features, household_districts and
  // campaign_areas all point at boundary_sets; household_districts also points at households and
  // campaign_areas also points at campaigns.
  'boundary_features',
  'household_districts',
  'campaign_areas',
  'boundary_sets',
  'bug_reports',
  // Sign-up sheet mode. Before campaign_join_codes and web_forms, which stall_links points at.
  'stall_review_entries',
  'stall_devices',
  'stall_links',
  'companion_organizer_tokens',
  'campaign_join_codes',
  'campaign_person_facts',
  'campaign_subscriptions',
  'companies',
  'companion_approval_tokens',
  'companion_ops',
  'companion_sessions',
  'companion_volunteers',
  'custom_fields',
  'dashboard_stats_snapshots',
  'data_exports',
  'data_imports',
  'delivery_requests',
  'delivery_route_stops',
  'delivery_routes',
  // Points at campaigns.
  'deleted_provider_messages',
  'dismissed_duplicate_groups',
  'donation_periods',
  'donation_pledges',
  'donation_receipt_items',
  'donation_receipts',
  'receipt_counters',
  'receipt_statement_runs',
  'donation_returns',
  'donations',
  'donor_portal_links',
  'email_attachments',
  'email_bodies',
  'email_comments',
  'email_drafts',
  'email_headers',
  'email_read_states',
  'email_image_senders',
  'email_recipients',
  // Before persons: deleting a contact keeps the opt-out of their address.
  'email_opt_outs',
  'email_suppressions',
  'email_trash',
  'emails',
  'event_registrations',
  'event_ticket_types',
  'events',
  // Newsletter images point at files with ON DELETE RESTRICT, so they go first.
  'newsletter_images',
  'files',
  'form_submissions',
  // The address-to-coordinates memo. It deliberately survives HOUSEHOLD deletion, because that is
  // the whole defence against paying twice for a re-imported file — but it must not survive
  // WORKSPACE deletion, which is a promise to remove the workspace's data.
  'geocode_cache',
  'google_oauth_tokens',
  'lists',
  'map_campaigns_users',
  'map_households_tags',
  'map_lists_households',
  'map_lists_persons',
  'map_newsletters_lists',
  'map_peoples_tags',
  'map_teams_lists',
  'map_teams_persons',
  'map_web_forms_lists',
  'ms_oauth_tokens',
  'newsletter_content_checks',
  'newsletter_events',
  'newsletter_recipients',
  'newsletter_send_log',
  'newsletter_templates',
  'newsletters',
  'notifications',
  'pending_mailbox_connections',
  'person_connections',
  'person_newsletter_engagements',
  'persons',
  'potential_duplicates',
  'settings',
  'sites',
  'tags',
  'task_attachments',
  'task_comments',
  'task_subtasks',
  'tasks',
  'teams',
  // Pings reference their shift, so they go first.
  'canvass_location_pings',
  'canvass_shifts',
  'turf_segment_claims',
  'turf_assignments',
  'turf_households',
  'turf_knocks',
  'turfs',
  'user_activity',
  'volunteer_events',
  'volunteer_shifts',
  'web_forms',
  'webhook_events',
  'workflow_enrollments',
  'workflow_runs',
  'workflow_steps',
  'workflows',
  'workspace_api_keys',
  'zapier_subscriptions',
  'households',
  'campaigns',
] as const;

/** Identity tables wiped explicitly, in this order, after every content table for the tenant is gone. */
async function wipeTenant(trx: Transaction<Models>, tenantId: string): Promise<void> {
  for (const table of TENANT_SCOPED_TABLES) {
    await trx.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }

  // Null out BOTH authusers FKs on tenants before deleting authusers (admin_id AND createdby_id —
  // missing either aborts the whole wipe with a 23503).
  await trx.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await trx.deleteFrom('passkeys').where('tenant_id', '=', tenantId).execute();
  await trx.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
  await trx.deleteFrom('profiles').where('tenant_id', '=', tenantId).execute();
  await trx.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await trx.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

/** Rows read per query while collecting a wiped workspace's blob keys. */
const BLOB_KEY_PAGE_SIZE = 5000;

/**
 * Key prefixes whose next path segment is the owning workspace's id. A key under one of these
 * prefixes is deleted only when that segment is this workspace's id.
 */
const TENANT_KEYED_PREFIXES = [
  'uploads/', // files router uploads, newsletter images, task and bug-report attachments
  'avatars/', // profile.service.ts
  'receipts/', // receipts.handlers.ts
  'exports/', // export.handlers.ts
  'imports/source/', // imports controller
  'imports/payloads/', // import payloads
] as const;

/**
 * Key prefixes whose keys hold a random UUID and no workspace id (email bodies and email
 * attachments). The only link from such a key to its workspace is the tenant-scoped row it was
 * read from. Attachment de-duplication reuses a key only inside one workspace (the sha256 lookup
 * in email-ingester.service.ts is tenant-scoped), so no other workspace's row points at it.
 */
const UNKEYED_PREFIXES = ['emails/bodies/', 'emails/attachments/'] as const;

/** Whether the wipe of `tenantId` may delete the blob at `key`. Logs a warning when it may not. */
function isOwnBlobKey(key: string, tenantId: string): boolean {
  if (isReservedStorageKey(key)) {
    logger.warn({ tenantId, key }, 'Skipping a shared product-data blob key found on a wiped tenant row');
    return false;
  }
  if (UNKEYED_PREFIXES.some((prefix) => key.startsWith(prefix))) return true;
  const prefix = TENANT_KEYED_PREFIXES.find((p) => key.startsWith(p));
  // Belt and braces on the most destructive handler in the codebase: the rows are already scoped to
  // this tenant, so a key under another tenant's prefix, or under a prefix nothing writes, is
  // corrupt data. Leaving a stray blob behind is recoverable; deleting another tenant's file is not.
  if (prefix != null && key.startsWith(`${prefix}${tenantId}/`)) return true;
  logger.warn({ tenantId, key }, 'Skipping a blob key outside this tenant storage prefixes');
  return false;
}

/**
 * Every blob key a workspace's rows point at, read before the wipe deletes the rows (nothing else
 * records them). Sources, which together cover every storage key column in the schema:
 *   - `files.storage_key` — general uploads, avatars, receipt PDFs, newsletter images, task,
 *     bug-report and boundary uploads, and email attachments (email_attachments.file_id → files)
 *   - `email_bodies.storage_key` — email HTML bodies
 *   - `data_exports.storage_key` — export CSVs
 *   - `data_imports.source_file_key` and `metadata->>'storage_key'` — import uploads and payloads
 *
 * Read in pages by id, so no single query returns the whole inbox. The wipe's transaction stores the
 * keys in jobs, which delete the blobs after it has committed.
 */
async function collectTenantBlobKeys(db: Kysely<Models>, tenantId: string): Promise<string[]> {
  const keys = new Set<string>();
  const add = (key: string | null | undefined): void => {
    if (typeof key !== 'string' || key.length === 0) return;
    if (isOwnBlobKey(key, tenantId)) keys.add(key);
  };

  let afterId = '0';
  for (;;) {
    const rows = await db
      .selectFrom('files')
      .select(['id', 'storage_key'])
      .where('tenant_id', '=', tenantId)
      .where('id', '>', afterId)
      .orderBy('id')
      .limit(BLOB_KEY_PAGE_SIZE)
      .execute();
    for (const row of rows) add(row.storage_key);
    const last = rows.at(-1);
    if (rows.length < BLOB_KEY_PAGE_SIZE || last == null) break;
    afterId = String(last.id);
  }

  afterId = '0';
  for (;;) {
    const rows = await db
      .selectFrom('email_bodies')
      .select(['id', 'storage_key'])
      .where('tenant_id', '=', tenantId)
      .where('id', '>', afterId)
      .orderBy('id')
      .limit(BLOB_KEY_PAGE_SIZE)
      .execute();
    for (const row of rows) add(row.storage_key);
    const last = rows.at(-1);
    if (rows.length < BLOB_KEY_PAGE_SIZE || last == null) break;
    afterId = String(last.id);
  }

  afterId = '0';
  for (;;) {
    const rows = await db
      .selectFrom('data_exports')
      .select(['id', 'storage_key'])
      .where('tenant_id', '=', tenantId)
      .where('id', '>', afterId)
      .orderBy('id')
      .limit(BLOB_KEY_PAGE_SIZE)
      .execute();
    for (const row of rows) add(row.storage_key);
    const last = rows.at(-1);
    if (rows.length < BLOB_KEY_PAGE_SIZE || last == null) break;
    afterId = String(last.id);
  }

  afterId = '0';
  for (;;) {
    const rows = await db
      .selectFrom('data_imports')
      .select(['id', 'source_file_key', sql<string | null>`metadata->>'storage_key'`.as('payload_key')])
      .where('tenant_id', '=', tenantId)
      .where('id', '>', afterId)
      .orderBy('id')
      .limit(BLOB_KEY_PAGE_SIZE)
      .execute();
    for (const row of rows) {
      add(row.source_file_key);
      add(row.payload_key);
    }
    const last = rows.at(-1);
    if (rows.length < BLOB_KEY_PAGE_SIZE || last == null) break;
    afterId = String(last.id);
  }

  return [...keys];
}

interface OwnerContact {
  email: string | null;
  first_name: string | null;
}

/**
 * Wipe one workspace, and in the same transaction store the jobs that clean up outside the database:
 * its Stripe subscription, the donors' monthly gifts and its files. A wipe that rolls back leaves no
 * job, and a process that stops right after the commit loses none.
 *
 * Returns the owners to tell, or null when the workspace is no longer due. The row is locked first, so
 * a deletion that is cancelled at the same moment either counts or comes too late, never both.
 */
async function wipeDueTenant(db: Kysely<Models>, tenantId: string, now: Date): Promise<OwnerContact[] | null> {
  // Reads on its own connection, so not inside the transaction.
  const accountId = (await getConnectedAccountId(tenantId)) ?? null;
  const ownDomain = await readCustomDomain(db, tenantId);

  const owners = await withStatementTimeout(db, WHOLE_WORKSPACE_STATEMENT_TIMEOUT_MS, async (trx) => {
    const tenant = await trx
      .selectFrom('tenants')
      .select(['stripe_subscription_id', 'campaign_addon_subscription_id', 'domain_addon_subscription_id'])
      .where('id', '=', tenantId)
      .where('deletion_scheduled_at', '<=', now)
      .forUpdate()
      .executeTakeFirst();
    if (!tenant) return null;

    const owners = await trx
      .selectFrom('authusers')
      .select(['email', 'first_name'])
      .where('tenant_id', '=', tenantId)
      .where('role', '=', 'owner')
      .execute();
    // Including those whose last payment failed: Stripe still tries to charge them.
    const pledges = await trx
      .selectFrom('donation_pledges')
      .select('stripe_subscription_id')
      .where('tenant_id', '=', tenantId)
      .where('status', '!=', 'cancelled')
      .where('stripe_subscription_id', 'is not', null)
      .execute();
    const fileKeys = await collectTenantBlobKeys(trx, tenantId);

    logger.info(`Hard-deleting tenant ${tenantId} (deletion_scheduled_at <= now)…`);
    await wipeTenant(trx, tenantId);
    await enqueueWipedTenantCleanup(trx, {
      tenantId,
      subscriptionIds: [
        tenant.stripe_subscription_id,
        tenant.campaign_addon_subscription_id,
        tenant.domain_addon_subscription_id,
      ].filter((id) => id != null),
      accountId,
      giftSubscriptionIds: pledges.map((pledge) => pledge.stripe_subscription_id).filter((id) => id != null),
      fileKeys,
    });
    return owners;
  });
  // The workspace is gone: its own domain must stop opening pplCRM. Not a job, because a hostname that
  // stays behind at Cloudflare serves "Page not found" and is logged for removal by hand.
  if (owners) await deleteCustomHostnameQuietly(ownDomain?.hostnameId ?? null, 'wipeDueTenant');
  return owners;
}

/** Tombstone one user, unless the deletion was cancelled after the job listed it. Returns the avatar's blob key. */
async function tombstoneDueUser(
  db: Kysely<Models>,
  user: { tenantId: string; userId: string },
  now: Date,
): Promise<string | null> {
  const { tenantId, userId } = user;
  return db.transaction().execute(async (trx) => {
    // Locked, so a sign-in that restores the account at this moment either counts or finds it deleted.
    const due = await trx
      .selectFrom('authusers')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', userId)
      .where('deletion_scheduled_at', '<=', now)
      .where('deleted_at', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (!due) return null;
    return tombstoneAuthUser(trx, { tenantId, userId, updatedbyId: userId });
  });
}

export async function handlePerformScheduledDeletions(db: Kysely<Models>): Promise<void> {
  // The reschedule lives in the finally: even if the framing queries below throw, the cron chain
  // must never die — the worker's rescheduleCronJobOnFailure is only a backstop, not the plan.
  try {
    await performScheduledDeletions(db);
  } finally {
    await scheduleNextRun(db, 'perform_scheduled_deletions', CRON_JOBS.perform_scheduled_deletions);
  }
}

/** Exported for tests; production entry is handlePerformScheduledDeletions (adds the reschedule). */
export async function performScheduledDeletions(db: Kysely<Models>): Promise<void> {
  const now = new Date();

  // Each user/tenant is deleted in its own transaction wrapped in its own try/catch so one failure
  // (an FK we missed, a locked row, a transient DB error) rolls back only that record and the loop
  // continues — a single bad row must never abort the cron and freeze every other pending deletion.
  const failures: string[] = [];

  const expiredUsers = await db
    .selectFrom('authusers')
    .select(['id', 'tenant_id'])
    .where('deletion_scheduled_at', '<=', now)
    .where('deleted_at', 'is', null)
    .execute();

  for (const user of expiredUsers) {
    const userId = String(user.id);
    try {
      // Tombstone, not hard delete: ~61 NO ACTION FKs (createdby_id etc.) reference authusers, so
      // a DELETE 23503s for anyone who ever acted in the app — which used to make this loop re-fail
      // the same users silently every day, forever. The identity is scrubbed in place and the row
      // stays; authored content remains with the tenant, attributed to "Deleted user".
      const avatarBlobKey = await tombstoneDueUser(db, { tenantId: String(user.tenant_id), userId }, now);

      // After commit, never before: a blob deleted inside the transaction would be gone even if
      // the transaction then rolled back and its `files` row came back.
      if (avatarBlobKey) {
        try {
          await new StorageService().delete(avatarBlobKey);
        } catch (err) {
          logger.error({ err, userId }, 'Failed to delete avatar blob for a tombstoned user');
        }
      }
    } catch (err) {
      failures.push(`user ${userId}`);
      logger.error({ err, userId }, 'Failed to tombstone scheduled user; continuing with remaining deletions');
    }
  }

  const expiredTenants = await db
    .selectFrom('tenants')
    .select('id')
    .where('deletion_scheduled_at', '<=', now)
    .execute();

  for (const tenant of expiredTenants) {
    const tenantId = String(tenant.id);

    let ownerUsers: OwnerContact[];
    try {
      const owners = await wipeDueTenant(db, tenantId, now);
      if (owners == null) continue;
      ownerUsers = owners;
      logger.info(`Tenant ${tenantId} fully hard-deleted.`);
    } catch (err) {
      failures.push(`tenant ${tenantId}`);
      logger.error({ err, tenantId }, 'Failed to hard-delete scheduled tenant; continuing with remaining deletions');
      continue;
    }

    // Send confirmation emails after the transaction commits (outside the wiped tenant scope).
    for (const owner of ownerUsers) {
      if (owner.email) {
        try {
          await mailService.sendMail({
            to: owner.email,
            ...workspaceDeletedEmail({ firstName: owner.first_name }),
          });
        } catch (err) {
          // The tenant is already gone; a failed confirmation email must not fail the run.
          logger.error({ err, tenantId }, 'Failed to send tenant-deletion confirmation email');
        }
      }
    }
  }

  if (failures.length > 0) {
    logger.error({ failures }, `Scheduled deletions completed with ${failures.length} failure(s)`);
    // Rethrow so the worker retries and then marks the job 'failed' — the ops digest only reports
    // failed jobs, and a swallowed failure here is invisible forever (the pre-2026-07-24 user-branch
    // bug). The next daily run is already scheduled by handlePerformScheduledDeletions' finally, and
    // re-running is idempotent: succeeded deletions no longer match the framing queries.
    throw new Error(`Scheduled deletions failed for: ${failures.join(', ')}`);
  }
}
