import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { handlePruneRetention } from './maintenance.handlers';

/**
 * `handlePruneRetention` deletes old rows from many tables with whole-table statements chosen by
 * age. background_jobs, data_exports, data_imports and emails are covered by other specs; this
 * file covers the ones that were not: sessions, webhook_events, donor_portal_links,
 * dashboard_stats_snapshots, workflow_runs, notifications, companion_ops, rate_limits
 * pending_mailbox_connections and the four volunteer access tables.
 *
 * For each table: a row past its window is deleted, a row just inside the window is kept, and a
 * row of ANOTHER tenant that is inside the window is kept. A few tables also have a second
 * deletion rule or an exemption (failed webhook events, revoked portal links, sessions that never
 * expire, workflow runs of a still-active enrollment); those get their own rows.
 *
 * The handler runs ONCE in beforeAll over rows seeded for all tables, then each table's
 * expectations are checked in its own test. Windows are the constants in maintenance.handlers.ts
 * (mirrored below); "past" is window + 1 day and "inside" is window - 1 day, except for the
 * date-typed snapshot column where the margin is 2 days to stay clear of time-zone rounding.
 *
 * Takes the same exclusive lock as the other maintenance sweep specs: these are whole-table
 * DELETEs selected by age. Blob deletion is stubbed so old data_exports / import rows that other
 * runs left in the shared database cannot make this call storage.
 */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);
const daysAhead = (days: number): Date => new Date(Date.now() + days * DAY_MS);
const isoDate = (d: Date): string => d.toISOString().slice(0, 10);

// Mirrors of the private constants in maintenance.handlers.ts.
const SESSION_GRACE_DAYS = 30;
const WEBHOOK_EVENTS_DAYS = 90;
const DONOR_PORTAL_LINK_GRACE_DAYS = 90;
const DASHBOARD_SNAPSHOT_DAYS = 400;
const WORKFLOW_RUN_DAYS = 90;
const NOTIFICATION_DAYS = 90;
const COMPANION_OPS_DAYS = 60;
const VOLUNTEER_ACCESS_GRACE_DAYS = 90;

interface TenantCtx {
  tenantId: string;
  userId: string;
  campaignId: string;
  householdId: string;
  personId: string;
  workflowId: string;
}

type Exists = () => Promise<boolean>;

interface Case {
  table: string;
  label: string;
  tenant: 'A' | 'B';
  expectKept: boolean;
  insert: (ctx: TenantCtx) => Promise<Exists>;
}

async function seedTenant(tag: string): Promise<TenantCtx> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();
  const personId = rand();
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: `Prune ${tag}`, slug: `prune${tag}${tenantId}` })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `prune-${userId}@example.com`,
      password: 'x',
      first_name: 'Prune',
      last_name: tag,
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'C',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('persons')
    .values({
      id: personId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      household_id: householdId,
      first_name: 'Donor',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  const workflow = await db
    .insertInto('workflows')
    .values({
      tenant_id: tenantId,
      name: 'Prune workflow',
      trigger_type: 'contact_created',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { tenantId, userId, campaignId, householdId, personId, workflowId: String(workflow.id) };
}

async function cleanTenant(ctx: TenantCtx): Promise<void> {
  const t = ctx.tenantId;
  await db.deleteFrom('workflow_runs').where('tenant_id', '=', t).execute();
  await db.deleteFrom('workflow_enrollments').where('tenant_id', '=', t).execute();
  await db.deleteFrom('workflows').where('tenant_id', '=', t).execute();
  await db.deleteFrom('donor_portal_links').where('tenant_id', '=', t).execute();
  await db.deleteFrom('companion_ops').where('tenant_id', '=', t).execute();
  await db.deleteFrom('dashboard_stats_snapshots').where('tenant_id', '=', t).execute();
  await db.deleteFrom('notifications').where('tenant_id', '=', t).execute();
  await db.deleteFrom('webhook_events').where('tenant_id', '=', t).execute();
  await db.deleteFrom('sessions').where('tenant_id', '=', t).execute();
  for (const table of [
    'turf_segment_claims',
    'turf_assignments',
    'turfs',
    'companion_organizer_tokens',
    'campaign_join_codes',
    'companion_approval_tokens',
    'companion_sessions',
    'companion_volunteers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', t).execute();
  }
  await db.deleteFrom('persons').where('tenant_id', '=', t).execute();
  await db.deleteFrom('households').where('tenant_id', '=', t).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', t).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', t).execute();
  await db.deleteFrom('tenants').where('id', '=', t).execute();
}

// ---- per-table row builders ---------------------------------------------------------------

const sessionRow =
  (expiresAt: Date | null) =>
  async (c: TenantCtx): Promise<Exists> => {
    const id = rand();
    await db
      .insertInto('sessions')
      .values({
        id,
        session_id: `prune-${rand()}-${id}`,
        user_id: c.userId,
        tenant_id: c.tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: expiresAt,
        created_at: daysAgo(400),
      })
      .execute();
    return async () => !!(await db.selectFrom('sessions').select('id').where('id', '=', id).executeTakeFirst());
  };

const webhookRow =
  (status: 'processed' | 'failed', at: Date) =>
  async (c: TenantCtx): Promise<Exists> => {
    const eventId = `evt_prune_${rand()}`;
    await db
      .insertInto('webhook_events')
      .values({
        tenant_id: c.tenantId,
        stripe_event_id: eventId,
        type: 'invoice.paid',
        payload: JSON.stringify({}),
        status,
        // processed rows are aged by processed_at, failed rows (which may never get one) by updated_at
        processed_at: status === 'processed' ? at : null,
        created_at: at,
        updated_at: at,
      })
      .execute();
    return async () =>
      !!(await db.selectFrom('webhook_events').select('id').where('stripe_event_id', '=', eventId).executeTakeFirst());
  };

const portalLinkRow =
  (expiresAt: Date, revokedAt: Date | null) =>
  async (c: TenantCtx): Promise<Exists> => {
    const hash = `prune-hash-${rand()}${rand()}`;
    await db
      .insertInto('donor_portal_links')
      .values({
        tenant_id: c.tenantId,
        person_id: c.personId,
        token_hash: hash,
        expires_at: expiresAt,
        revoked_at: revokedAt,
        createdby_id: c.userId,
      })
      .execute();
    return async () =>
      !!(await db.selectFrom('donor_portal_links').select('id').where('token_hash', '=', hash).executeTakeFirst());
  };

const snapshotRow =
  (ageDays: number) =>
  async (c: TenantCtx): Promise<Exists> => {
    const date = isoDate(daysAgo(ageDays));
    await db
      .insertInto('dashboard_stats_snapshots')
      .values({ tenant_id: c.tenantId, snapshot_date: date, payload: JSON.stringify({}) })
      .execute();
    return async () =>
      !!(await db
        .selectFrom('dashboard_stats_snapshots')
        .select('tenant_id')
        .where('tenant_id', '=', c.tenantId)
        .where('snapshot_date', '=', date)
        .executeTakeFirst());
  };

const workflowRunRow =
  (ageDays: number, enrollmentStatus: 'active' | 'completed' | null) =>
  async (c: TenantCtx): Promise<Exists> => {
    let enrollmentId: string | null = null;
    if (enrollmentStatus) {
      const enrollment = await db
        .insertInto('workflow_enrollments')
        .values({
          tenant_id: c.tenantId,
          workflow_id: c.workflowId,
          person_id: c.personId,
          status: enrollmentStatus,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      enrollmentId = String(enrollment.id);
    }
    const run = await db
      .insertInto('workflow_runs')
      .values({
        tenant_id: c.tenantId,
        workflow_id: c.workflowId,
        enrollment_id: enrollmentId,
        person_id: c.personId,
        step_number: 1,
        step_kind: 'email',
        status: 'success',
        created_at: daysAgo(ageDays),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const runId = String(run.id);
    return async () => !!(await db.selectFrom('workflow_runs').select('id').where('id', '=', runId).executeTakeFirst());
  };

const notificationRow =
  (ageDays: number) =>
  async (c: TenantCtx): Promise<Exists> => {
    const row = await db
      .insertInto('notifications')
      .values({
        tenant_id: c.tenantId,
        user_id: c.userId,
        title: 'Prune probe',
        message: 'Prune probe',
        created_at: daysAgo(ageDays),
        updated_at: daysAgo(ageDays),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const id = String(row.id);
    return async () => !!(await db.selectFrom('notifications').select('id').where('id', '=', id).executeTakeFirst());
  };

const companionOpRow =
  (ageDays: number) =>
  async (c: TenantCtx): Promise<Exists> => {
    const opId = `prune-op-${rand()}`;
    await db
      .insertInto('companion_ops')
      .values({ tenant_id: c.tenantId, op_id: opId, scope: 'canvass', created_at: daysAgo(ageDays) })
      .execute();
    return async () =>
      !!(await db
        .selectFrom('companion_ops')
        .select('op_id')
        .where('tenant_id', '=', c.tenantId)
        .where('op_id', '=', opId)
        .executeTakeFirst());
  };

type VolunteerAccessTable =
  'companion_sessions' | 'companion_approval_tokens' | 'companion_organizer_tokens' | 'turf_segment_claims';

/** Inserts the row and what it hangs on, both removed with the workspace. */
const volunteerAccessRow =
  (table: VolunteerAccessTable, expiredDaysAgo: number) =>
  async (c: TenantCtx): Promise<Exists> => {
    const by = { tenant_id: c.tenantId, createdby_id: c.userId, updatedby_id: c.userId };
    const insert = async (into: string, values: object): Promise<string> =>
      String((await db.insertInto(into).values(values).returning('id').executeTakeFirstOrThrow()).id);
    const row = { tenant_id: c.tenantId, expires_at: daysAgo(expiredDaysAgo) };
    const token_hash = `prune-${rand()}-${rand()}`;

    let id: string;
    if (table === 'turf_segment_claims') {
      const turf_id = await insert('turfs', { ...by, campaign_id: c.campaignId, name: 'Turf' });
      const assignment_id = await insert('turf_assignments', { ...by, turf_id, token_hash });
      id = await insert(table, {
        ...row,
        turf_id,
        assignment_id,
        street_key: 'elm',
        street_label: 'Elm',
        canvasser_name: 'V',
      });
    } else if (table === 'companion_organizer_tokens') {
      const join_code_id = await insert('campaign_join_codes', { ...by, code: `P${rand()}` });
      id = await insert(table, { ...row, join_code_id, admin_user_id: c.userId, token_hash });
    } else {
      const person_id = await insert('persons', {
        ...by,
        campaign_id: c.campaignId,
        household_id: c.householdId,
        first_name: 'V',
      });
      const volunteer_id = await insert('companion_volunteers', { tenant_id: c.tenantId, person_id });
      const admin = table === 'companion_approval_tokens' ? { admin_user_id: c.userId } : {};
      id = await insert(table, { ...row, ...admin, volunteer_id, token_hash });
    }
    return async () => !!(await db.selectFrom(table).select('id').where('id', '=', id).executeTakeFirst());
  };

const rateLimitRow = (ageDays: number) => async (): Promise<Exists> => {
  const key = `prune-spec:${rand()}`;
  await db
    .insertInto('rate_limits')
    .values({ key, window_start: daysAgo(ageDays), count: 1 })
    .execute();
  return async () => !!(await db.selectFrom('rate_limits').select('key').where('key', '=', key).executeTakeFirst());
};

const pendingMailboxRow =
  (minutesLeft: number) =>
  async (c: TenantCtx): Promise<Exists> => {
    const campaign_id = rand();
    const by = { tenant_id: c.tenantId, createdby_id: c.userId, updatedby_id: c.userId };
    await db
      .insertInto('campaigns')
      .values({ ...by, id: campaign_id, admin_id: c.userId, name: `Pending ${campaign_id}` })
      .execute();
    const { id } = await db
      .insertInto('pending_mailbox_connections')
      .values({
        tenant_id: c.tenantId,
        campaign_id,
        provider: 'ms',
        user_id: c.userId,
        access_token: 'a',
        refresh_token: 'r',
        token_expires_at: new Date(),
        expires_at: new Date(Date.now() + minutesLeft * 60_000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return async () =>
      !!(await db.selectFrom('pending_mailbox_connections').select('id').where('id', '=', id).executeTakeFirst());
  };

const CASES: Case[] = [
  // pending_mailbox_connections: as soon as the sign-in can no longer be confirmed
  {
    table: 'pending_mailbox_connections',
    label: 'expired a minute ago: deleted',
    tenant: 'A',
    expectKept: false,
    insert: pendingMailboxRow(-1),
  },
  {
    table: 'pending_mailbox_connections',
    label: 'can still be confirmed: kept',
    tenant: 'A',
    expectKept: true,
    insert: pendingMailboxRow(30),
  },
  // rate_limits: the longest window is a day, kept for 2 days. The limiter's own sweep removes rows
  // older than 25 hours, so the row that must stay is half a day old.
  {
    table: 'rate_limits',
    label: 'window began 3 days ago: deleted',
    tenant: 'A',
    expectKept: false,
    insert: rateLimitRow(3),
  },
  {
    table: 'rate_limits',
    label: 'window began half a day ago: kept',
    tenant: 'A',
    expectKept: true,
    insert: rateLimitRow(0.5),
  },
  // sessions: expires_at older than 30 days
  {
    table: 'sessions',
    label: 'expired 31 days ago: deleted',
    tenant: 'A',
    expectKept: false,
    insert: sessionRow(daysAgo(SESSION_GRACE_DAYS + 1)),
  },
  {
    table: 'sessions',
    label: 'expired 29 days ago: kept',
    tenant: 'A',
    expectKept: true,
    insert: sessionRow(daysAgo(SESSION_GRACE_DAYS - 1)),
  },
  {
    table: 'sessions',
    label: 'other tenant, expired 29 days ago: kept',
    tenant: 'B',
    expectKept: true,
    insert: sessionRow(daysAgo(SESSION_GRACE_DAYS - 1)),
  },
  {
    table: 'sessions',
    label: 'never expires (NULL expires_at), however old: kept',
    tenant: 'A',
    expectKept: true,
    insert: sessionRow(null),
  },

  // webhook_events: processed older than 90 days by processed_at; failed older than 90 days by updated_at
  {
    table: 'webhook_events',
    label: 'processed 91 days ago: deleted',
    tenant: 'A',
    expectKept: false,
    insert: webhookRow('processed', daysAgo(WEBHOOK_EVENTS_DAYS + 1)),
  },
  {
    table: 'webhook_events',
    label: 'processed 89 days ago: kept',
    tenant: 'A',
    expectKept: true,
    insert: webhookRow('processed', daysAgo(WEBHOOK_EVENTS_DAYS - 1)),
  },
  {
    table: 'webhook_events',
    label: 'other tenant, processed 89 days ago: kept',
    tenant: 'B',
    expectKept: true,
    insert: webhookRow('processed', daysAgo(WEBHOOK_EVENTS_DAYS - 1)),
  },
  {
    table: 'webhook_events',
    label: 'failed (no processed_at) 91 days ago: deleted',
    tenant: 'A',
    expectKept: false,
    insert: webhookRow('failed', daysAgo(WEBHOOK_EVENTS_DAYS + 1)),
  },
  {
    table: 'webhook_events',
    label: 'failed 89 days ago: kept',
    tenant: 'A',
    expectKept: true,
    insert: webhookRow('failed', daysAgo(WEBHOOK_EVENTS_DAYS - 1)),
  },

  // donor_portal_links: expired or revoked more than 90 days ago; live links untouched
  {
    table: 'donor_portal_links',
    label: 'expired 91 days ago: deleted',
    tenant: 'A',
    expectKept: false,
    insert: portalLinkRow(daysAgo(DONOR_PORTAL_LINK_GRACE_DAYS + 1), null),
  },
  {
    table: 'donor_portal_links',
    label: 'expired 89 days ago: kept',
    tenant: 'A',
    expectKept: true,
    insert: portalLinkRow(daysAgo(DONOR_PORTAL_LINK_GRACE_DAYS - 1), null),
  },
  {
    table: 'donor_portal_links',
    label: 'other tenant, expired 89 days ago: kept',
    tenant: 'B',
    expectKept: true,
    insert: portalLinkRow(daysAgo(DONOR_PORTAL_LINK_GRACE_DAYS - 1), null),
  },
  {
    table: 'donor_portal_links',
    label: 'still valid but revoked 91 days ago: deleted',
    tenant: 'A',
    expectKept: false,
    insert: portalLinkRow(daysAhead(100), daysAgo(DONOR_PORTAL_LINK_GRACE_DAYS + 1)),
  },
  {
    table: 'donor_portal_links',
    label: 'still valid, revoked 89 days ago: kept',
    tenant: 'A',
    expectKept: true,
    insert: portalLinkRow(daysAhead(100), daysAgo(DONOR_PORTAL_LINK_GRACE_DAYS - 1)),
  },
  {
    table: 'donor_portal_links',
    label: 'live link (valid, not revoked): kept',
    tenant: 'A',
    expectKept: true,
    insert: portalLinkRow(daysAhead(100), null),
  },

  // dashboard_stats_snapshots: snapshot_date older than 400 days (date column: 2-day margin)
  {
    table: 'dashboard_stats_snapshots',
    label: '402 days old: deleted',
    tenant: 'A',
    expectKept: false,
    insert: snapshotRow(DASHBOARD_SNAPSHOT_DAYS + 2),
  },
  {
    table: 'dashboard_stats_snapshots',
    label: '398 days old: kept',
    tenant: 'A',
    expectKept: true,
    insert: snapshotRow(DASHBOARD_SNAPSHOT_DAYS - 2),
  },
  {
    table: 'dashboard_stats_snapshots',
    label: 'other tenant, 398 days old: kept',
    tenant: 'B',
    expectKept: true,
    insert: snapshotRow(DASHBOARD_SNAPSHOT_DAYS - 2),
  },

  // workflow_runs: older than 90 days, unless the enrollment is still active
  {
    table: 'workflow_runs',
    label: '91 days old, no enrollment: deleted',
    tenant: 'A',
    expectKept: false,
    insert: workflowRunRow(WORKFLOW_RUN_DAYS + 1, null),
  },
  {
    table: 'workflow_runs',
    label: '91 days old, completed enrollment: deleted',
    tenant: 'A',
    expectKept: false,
    insert: workflowRunRow(WORKFLOW_RUN_DAYS + 1, 'completed'),
  },
  {
    table: 'workflow_runs',
    label: '89 days old: kept',
    tenant: 'A',
    expectKept: true,
    insert: workflowRunRow(WORKFLOW_RUN_DAYS - 1, null),
  },
  {
    table: 'workflow_runs',
    label: 'other tenant, 89 days old: kept',
    tenant: 'B',
    expectKept: true,
    insert: workflowRunRow(WORKFLOW_RUN_DAYS - 1, null),
  },
  {
    table: 'workflow_runs',
    label: '91 days old but enrollment still active: kept',
    tenant: 'A',
    expectKept: true,
    insert: workflowRunRow(WORKFLOW_RUN_DAYS + 1, 'active'),
  },

  // notifications: older than 90 days
  {
    table: 'notifications',
    label: '91 days old: deleted',
    tenant: 'A',
    expectKept: false,
    insert: notificationRow(NOTIFICATION_DAYS + 1),
  },
  {
    table: 'notifications',
    label: '89 days old: kept',
    tenant: 'A',
    expectKept: true,
    insert: notificationRow(NOTIFICATION_DAYS - 1),
  },
  {
    table: 'notifications',
    label: 'other tenant, 89 days old: kept',
    tenant: 'B',
    expectKept: true,
    insert: notificationRow(NOTIFICATION_DAYS - 1),
  },

  // companion_ops: older than 60 days
  {
    table: 'companion_ops',
    label: '61 days old: deleted',
    tenant: 'A',
    expectKept: false,
    insert: companionOpRow(COMPANION_OPS_DAYS + 1),
  },
  {
    table: 'companion_ops',
    label: '59 days old: kept',
    tenant: 'A',
    expectKept: true,
    insert: companionOpRow(COMPANION_OPS_DAYS - 1),
  },
  {
    table: 'companion_ops',
    label: 'other tenant, 59 days old: kept',
    tenant: 'B',
    expectKept: true,
    insert: companionOpRow(COMPANION_OPS_DAYS - 1),
  },
  // volunteer access: 90 days after it expired
  ...(
    ['companion_sessions', 'companion_approval_tokens', 'companion_organizer_tokens', 'turf_segment_claims'] as const
  ).flatMap((table): Case[] => [
    {
      table,
      label: 'expired 91 days ago: deleted',
      tenant: 'A',
      expectKept: false,
      insert: volunteerAccessRow(table, VOLUNTEER_ACCESS_GRACE_DAYS + 1),
    },
    {
      table,
      label: 'expired 89 days ago: kept',
      tenant: 'A',
      expectKept: true,
      insert: volunteerAccessRow(table, VOLUNTEER_ACCESS_GRACE_DAYS - 1),
    },
    {
      table,
      label: 'other tenant, expired 89 days ago: kept',
      tenant: 'B',
      expectKept: true,
      insert: volunteerAccessRow(table, VOLUNTEER_ACCESS_GRACE_DAYS - 1),
    },
  ]),
];

describe('handlePruneRetention: tables without their own sweep spec', () => {
  let a: TenantCtx;
  let b: TenantCtx;
  let maxJobIdBefore = '0';
  const existsFns: Exists[] = [];

  beforeAll(async () => {
    vi.spyOn(StorageService.prototype, 'delete').mockImplementation((): Promise<void> => Promise.resolve());
    a = await seedTenant('a');
    b = await seedTenant('b');
    for (const c of CASES) {
      existsFns.push(await c.insert(c.tenant === 'A' ? a : b));
    }

    // The handler re-queues itself; remember where the queue ended so that row can be removed.
    const max = await db
      .selectFrom('background_jobs')
      .select(sql<string>`coalesce(max(id), 0)`.as('m'))
      .executeTakeFirst();
    maxJobIdBefore = String(max?.m ?? '0');

    await handlePruneRetention(db);
  }, 60_000);

  afterAll(async () => {
    // Remove the next-run job this file's call queued (a system job: no tenant, type prune_retention).
    await db
      .deleteFrom('background_jobs')
      .where('id', '>', maxJobIdBefore)
      .where('tenant_id', 'is', null)
      .where('status', '=', 'pending')
      .where(sql`payload->>'type'`, '=', 'prune_retention')
      .execute();
    if (a) await cleanTenant(a);
    if (b) await cleanTenant(b);
    vi.restoreAllMocks();
  });

  const tables = [...new Set(CASES.map((c) => c.table))];
  for (const table of tables) {
    describe(table, () => {
      CASES.forEach((c, index) => {
        if (c.table !== table) return;
        it(c.label, async () => {
          const exists = await existsFns[index]();
          expect(exists).toBe(c.expectKept);
        });
      });
    });
  }
});
