import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

import { APPROXIMATE_ADDRESS, campaignAddonIsOn, looksUpEveryAddress, workspaceAllowsGeocoding } from '@common';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import { fingerprintGeocodeRequest } from '../address-normalize';
import { GEOCODE_PRIORITY, OPENED_GEOCODE_PRIORITY } from '../jobs/job-claim';
import { OUTSIDE_SERVICE_MAX_ATTEMPTS } from '../jobs/job-errors';
import { LONG_STATEMENT_TIMEOUT_MS, withStatementTimeout } from '../statement-timeout';
import { runAcrossTenants } from '../tenant-context';
import { isMockOrTestGeocode } from './geocode-address';
import { lookupGeocodeCache } from './geocode-cache';
import type { GeocodeLimitScope } from './geocode-errors';
import type { GeocodeDailyLimits } from './geocode-limits';
import { geocodeDailyLimits, geocodeLimitEnds, nextGeocodeMonthStart } from './geocode-limits';

type Db = Kysely<Models> | Transaction<Models>;

const DAY_SECONDS = 24 * 60 * 60;

/**
 * Seconds between waiting jobs when they are given a new start time. A little slower than the worker
 * makes lookups, so jobs run in the order of their start times and other jobs get a turn in between.
 * 50,000 jobs take about two hours.
 */
const SPACING_SECONDS = 0.15;

/** Keeps the start times of one day's jobs inside that day, whatever their number. */
const LATEST_START_SECONDS = 20 * 60 * 60;

/** Only one worker at a time rearranges waiting jobs. */
const REARRANGE_LOCK = 'geocode_rearrange';

const IS_GEOCODE_JOB = sql<boolean>`payload->>'type' = 'geocode_household'`;

function geocodeJobRow(tenantId: string, householdId: string, runAt: Date, opened: boolean) {
  return {
    tenant_id: tenantId,
    queue: 'default',
    status: 'pending' as const,
    payload: JSON.stringify({
      type: 'geocode_household',
      household_id: householdId,
      tenant_id: tenantId,
      ...(opened ? { opened } : {}),
    }),
    run_at: runAt,
    max_attempts: OUTSIDE_SERVICE_MAX_ATTEMPTS,
    priority: opened ? OPENED_GEOCODE_PRIORITY : GEOCODE_PRIORITY,
  };
}

/**
 * True when an address of this workspace that is waiting now will not be looked up today, because a
 * daily limit or the month's is used up. Every page that shows a waiting address uses this.
 */
export async function isWaitingForGeocodeLimit(db: Db, tenantId: string): Promise<boolean> {
  return !isMockOrTestGeocode() && (await geocodeLimitEnds(db, tenantId)) !== null;
}

/** Whether a lookup of this household is already queued and has not started. */
export async function hasWaitingGeocodeJob(db: Db, tenantId: string, householdId: string): Promise<boolean> {
  const job = await db
    .selectFrom('background_jobs')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('status', '=', 'pending')
    .where(IS_GEOCODE_JOB)
    .where(sql<boolean>`payload->>'household_id' = ${householdId}`)
    .limit(1)
    .executeTakeFirst();
  return job !== undefined;
}

/** Whether a workspace may have paid lookups made for it now. */
export type GeocodeStanding =
  | 'allowed'
  /** Only for a household somebody opens: Movement without the Campaign add-on. The free files are for all. */
  | 'when_opened'
  /** Neither its plan nor the Campaign add-on gives it lookups. */
  | 'plan'
  /** It is suspended, paused or scheduled for deletion. */
  | 'on_hold';

export async function geocodeStanding(db: Db, tenantId: string): Promise<GeocodeStanding> {
  const tenant = await db
    .selectFrom('tenants')
    .select([
      'subscription_plan',
      'demo_mode_at',
      'campaign_addon_status',
      'suspended_at',
      'paused_at',
      'deletion_scheduled_at',
    ])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  const access = {
    plan: tenant?.subscription_plan,
    demoModeAt: tenant?.demo_mode_at,
    campaignAddon: campaignAddonIsOn(tenant?.campaign_addon_status),
  };
  if (!workspaceAllowsGeocoding(access)) return 'plan';
  if (tenant?.suspended_at || tenant?.paused_at || tenant?.deletion_scheduled_at) return 'on_hold';
  return looksUpEveryAddress(access) ? 'allowed' : 'when_opened';
}

/** Mark households "Not geocoded": the workspace has no address lookups, or only for households it opens. */
export async function markGeocodingSkipped(db: Db, tenantId: string, householdIds: string[]): Promise<void> {
  await db
    .updateTable('households')
    .set({ geocoding_status: 'skipped', updated_at: new Date() })
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', householdIds)
    .where('geocoding_status', '=', 'pending')
    .execute();
}

/**
 * After a billing change: look up the addresses marked "Not geocoded", and start the ones that wait for the
 * next month if there are more lookups now. On Movement without the Campaign add-on the jobs use only the
 * free address files. With the add-on, which looks up every address, the approximate positions that those
 * files gave are looked up too. Returns how many were queued. Safe to call at any time: it does nothing
 * without lookups, a household that is already queued is not queued again, and an address Google does not
 * know is answered from `geocode_cache`.
 *
 * The jobs are due now. When a daily limit is used up, the first one refused moves the rest to later
 * days (`moveGeocodeJobsToLaterDays`).
 */
export async function queueSkippedHouseholds(db: Db, tenantId: string): Promise<number> {
  const standing = await geocodeStanding(db, tenantId);
  if (standing === 'plan') return 0;
  if (standing !== 'on_hold') await bringForwardFromNextMonth(db, tenantId);
  const again =
    standing === 'when_opened'
      ? sql`h.geocoding_status = 'skipped'`
      : sql`(h.geocoding_status = 'skipped' OR (h.geocoding_status = 'success' AND h.type = ${APPROXIMATE_ADDRESS}))`;
  const result = await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
    sql`
      WITH queued AS (
        UPDATE households h SET geocoding_status = 'pending', updated_at = now()
        WHERE h.tenant_id = ${tenantId} AND ${again}
          AND NOT EXISTS (
            SELECT 1 FROM background_jobs j
            WHERE j.tenant_id = ${tenantId} AND j.status IN ('pending', 'processing')
              AND j.payload->>'type' = 'geocode_household' AND j.payload->>'household_id' = h.id::text
          )
        RETURNING h.id
      )
      INSERT INTO background_jobs (tenant_id, queue, status, payload, run_at, max_attempts, priority)
      SELECT ${tenantId}::bigint, 'default', 'pending',
        jsonb_build_object('type', 'geocode_household', 'household_id', id::text, 'tenant_id', ${tenantId}::text),
        now(), ${OUTSIDE_SERVICE_MAX_ATTEMPTS}, ${GEOCODE_PRIORITY}
      FROM queued
      ORDER BY id
    `.execute(trx),
  );
  const queued = Number(result.numAffectedRows ?? 0n);
  if (queued > 0) logger.info({ tenantId, queued }, 'Queued address lookups after a plan change');
  return queued;
}

/** Start what waits for the next month as soon as the limits allow, now that they may be higher. */
async function bringForwardFromNextMonth(db: Db, tenantId: string): Promise<void> {
  const now = new Date();
  const nextMonth = nextGeocodeMonthStart(now);
  const startAt = (await geocodeLimitEnds(db, tenantId, undefined, now)) ?? now;
  if (startAt >= nextMonth) return;
  await withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, (trx) =>
    trx
      .updateTable('background_jobs')
      .set({ run_at: startAt })
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'pending')
      .where(IS_GEOCODE_JOB)
      .where('run_at', '>=', nextMonth)
      .execute(),
  );
}

/**
 * Enqueue geocoding for a set of households belonging to one tenant. The single place both the bulk
 * import (`HouseholdRepo.addMany`) and the single-address edit (`households/controller.ts`) enqueue
 * geocoding, so the cost rules live in one spot.
 *
 * Rules:
 *  - **Mock/test/no key** (`isMockOrTestGeocode`): geocoding is free (deterministic dev coords), so
 *    enqueue immediately for everyone regardless of plan — demo/dev/CI still get map pins & turfs.
 *  - **Real Google key**: geocoding costs money, so it comes with Movement and the Campaign add-on (demo-mode
 *    tenants are exempt — the sample workspace is a handful of households and needs its pins).
 *    Other workspaces are never sent to the API: their households are marked `skipped` (the chip shows "Not geocoded")
 *    and no job is enqueued.
 *  - **Movement without the add-on**: a job that reads only the free address files, unless `opened` says that
 *    a person asked for this household. `enqueueOpenedHousehold` queues the paid lookup when its page is opened.
 *  - **Allowed tenants**: the jobs may run now, also when a limit is used up, because the official address
 *    files answer without a lookup. The limits are enforced when a request is made (`geocode-limits.ts`),
 *    and an address that needs one waits from then on (`waitForGoogle`).
 */
export async function enqueueGeocodeJobs(
  db: Db,
  tenantId: string,
  householdIds: string[],
  { opened = false }: { opened?: boolean } = {},
): Promise<void> {
  const ids = householdIds.map(String).filter(Boolean);
  if (ids.length === 0) return;

  if (!isMockOrTestGeocode()) {
    if ((await geocodeStanding(db, tenantId)) === 'plan') {
      await markGeocodingSkipped(db, tenantId, ids);
      return;
    }
  }

  await db
    .insertInto('background_jobs')
    .values(ids.map((id) => geocodeJobRow(tenantId, id, new Date(), opened)))
    .execute();
}

/**
 * Somebody opened this household: look its address up if it has no exact position yet and the workspace
 * looks up only what is opened. An approximate position that Google could not improve stays as it is. Call it in a transaction; the household row is locked, so two people who open
 * it at once make one lookup.
 *
 * A job that waits and would read only the free files (`handleGeocodeHousehold`) is turned into one for an
 * opened household.
 */
export async function enqueueOpenedHousehold(
  trx: Transaction<Models>,
  tenantId: string,
  householdId: string,
): Promise<void> {
  if (isMockOrTestGeocode() || (await geocodeStanding(trx, tenantId)) !== 'when_opened') return;
  const household = await trx
    .selectFrom('households')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', householdId)
    .forUpdate()
    .executeTakeFirst();
  if (!household) return;
  const status = household.geocoding_status;
  const approximate = status === 'success' && household.type === APPROXIMATE_ADDRESS;
  if (status !== 'skipped' && status !== 'pending' && !approximate) return;
  if (approximate) {
    const fingerprint = fingerprintGeocodeRequest(household);
    if (fingerprint && (await lookupGeocodeCache(trx, tenantId, fingerprint))) return;
  }

  const jobs = await trx
    .selectFrom('background_jobs')
    .select(['id', 'status', sql<boolean>`coalesce((payload->>'opened')::boolean, false)`.as('opened')])
    .where('tenant_id', '=', tenantId)
    .where('status', 'in', ['pending', 'processing'])
    .where(IS_GEOCODE_JOB)
    .where(sql<boolean>`payload->>'household_id' = ${householdId}`)
    .execute();
  // Shown as approximate while its lookup waits for a later day.
  if (approximate && jobs.some((job) => job.opened)) return;
  const stale = jobs.filter((job) => job.status === 'pending' && !job.opened).map((job) => job.id);
  if (stale.length > 0) {
    await trx.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).where('id', 'in', stale).execute();
  }

  await trx
    .updateTable('households')
    .set({ geocoding_status: 'pending', updated_at: new Date() })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', householdId)
    .execute();
  if (!jobs.some((job) => job.opened)) await enqueueGeocodeJobs(trx, tenantId, [householdId], { opened: true });
}

/**
 * The free address files do not have this address and a limit is used up. Its job is marked, so that
 * {@link moveGeocodeJobsToLaterDays} may move it. Returns whether it was marked before, which means that
 * it has waited for a limit already and the others that wait should move with it.
 */
export async function waitForGoogle(db: Db, tenantId: string, householdId: string): Promise<boolean> {
  const marked = await db
    .updateTable('background_jobs')
    .set({ payload: sql`payload || '{"needs_google": true}'::jsonb` })
    .where('tenant_id', '=', tenantId)
    .where('status', '=', 'processing')
    .where(IS_GEOCODE_JOB)
    .where(sql<boolean>`payload->>'household_id' = ${householdId}`)
    .where(sql<boolean>`NOT payload ? 'needs_google'`)
    .executeTakeFirst();
  return marked.numUpdatedRows === 0n;
}

/** Run `work` unless another worker is rearranging jobs right now, in which case it covers this call. */
async function rearrange(db: Db, work: (trx: Transaction<Models>) => Promise<bigint | undefined>): Promise<void> {
  // The job that asks for this belongs to one workspace, and the new order covers the jobs of all.
  const moved = await runAcrossTenants(() =>
    withStatementTimeout(db, LONG_STATEMENT_TIMEOUT_MS, async (trx) => {
      const lock = await sql<{ locked: boolean }>`
      SELECT pg_try_advisory_xact_lock(hashtext(${REARRANGE_LOCK})) AS locked
    `.execute(trx);
      return lock.rows[0]?.locked ? await work(trx) : undefined;
    }),
  );
  if (moved) logger.info({ moved: moved.toString() }, 'Moved waiting address lookups to a later time');
}

/**
 * A limit is used up: move the lookups that would still run before `nextDay` to it and the days after.
 * Only those that need Google: the others may have a free answer and keep their time.
 *
 * Without this each of them would be claimed, refused and put back one by one. The waiting jobs are
 * put in turn order: the oldest job of every workspace, then the second oldest of every workspace,
 * and so on. Days are filled from that order within both limits. So a workspace with a few addresses
 * is served at the start of the next day however many addresses another workspace has waiting.
 *
 * When only one workspace's limit is used up, what other workspaces have due today stays where it is.
 * The same goes for jobs that wait for the next month, while a daily limit is applied.
 * Workspaces on hold get no place in the order; `handleGeocodeHousehold` postpones their jobs.
 */
export async function moveGeocodeJobsToLaterDays(
  db: Db,
  tenantId: string,
  scope: GeocodeLimitScope,
  nextDay: Date,
  limits: GeocodeDailyLimits = geocodeDailyLimits(),
): Promise<void> {
  await rearrange(db, async (trx) => {
    let due = trx
      .selectFrom('background_jobs')
      .select('id')
      .where('status', '=', 'pending')
      .where(IS_GEOCODE_JOB)
      .where(sql<boolean>`payload ? 'needs_google'`)
      .where('run_at', '<', nextDay);
    const oneWorkspace = scope !== 'all_workspaces';
    if (oneWorkspace) due = due.where('tenant_id', '=', tenantId);
    if (!(await due.limit(1).executeTakeFirst())) return undefined;

    const nextMonth = nextGeocodeMonthStart(new Date());
    const waitsForNextMonth = scope === 'workspace_month' ? sql`false` : sql`j.run_at >= ${nextMonth}`;
    const inOrder = oneWorkspace ? sql`(j.tenant_id = ${tenantId} OR j.run_at >= ${nextDay})` : sql`true`;
    const movable = sql`(${inOrder} AND NOT ${waitsForNextMonth})`;
    const result = await sql`
      WITH waiting AS (
        SELECT j.id, j.run_at, row_number() OVER (PARTITION BY j.tenant_id ORDER BY j.id) AS tenant_turn
        FROM background_jobs j
        JOIN tenants t ON t.id = j.tenant_id
        WHERE j.status = 'pending' AND j.payload->>'type' = 'geocode_household' AND j.payload ? 'needs_google'
          AND t.suspended_at IS NULL AND t.paused_at IS NULL AND t.deletion_scheduled_at IS NULL
          AND ${movable}
      ), in_turn AS (
        SELECT id, run_at, tenant_turn, row_number() OVER (ORDER BY tenant_turn, id) AS turn FROM waiting
      ), dated AS (
        SELECT id, run_at, turn,
          greatest((tenant_turn - 1) / ${limits.workspace}::bigint, (turn - 1) / ${limits.allWorkspaces}::bigint) AS day
        FROM in_turn
      ), planned AS (
        SELECT id, run_at,
          ${nextDay}::timestamptz + make_interval(secs => (day * ${DAY_SECONDS}::bigint)::double precision) AS day_start,
          least((row_number() OVER (PARTITION BY day ORDER BY turn) - 1) * ${SPACING_SECONDS}::double precision,
            ${LATEST_START_SECONDS}::double precision) AS seconds
        FROM dated
      )
      UPDATE background_jobs b
      SET run_at = p.day_start + make_interval(secs => p.seconds)
      FROM planned p
      WHERE b.id = p.id AND b.status = 'pending'
        -- Jobs that already wait for the right day keep their time, so most rows are not rewritten.
        AND (p.run_at < p.day_start OR p.run_at >= p.day_start + make_interval(secs => ${DAY_SECONDS}::double precision))
    `.execute(trx);
    return result.numAffectedRows;
  });
}

/**
 * Requests to Google are stopped until `until`: move every lookup due before then to after it, in the
 * same turn order as {@link moveGeocodeJobsToLaterDays}.
 */
export async function moveGeocodeJobsPast(db: Db, until: Date): Promise<void> {
  await rearrange(db, async (trx) => {
    const result = await sql`
      WITH waiting AS (
        SELECT id, row_number() OVER (PARTITION BY tenant_id ORDER BY id) AS tenant_turn
        FROM background_jobs
        WHERE status = 'pending' AND payload->>'type' = 'geocode_household' AND run_at < ${until}
      ), in_turn AS (
        SELECT id, row_number() OVER (ORDER BY tenant_turn, id) AS turn FROM waiting
      )
      UPDATE background_jobs b
      SET run_at = ${until}::timestamptz + make_interval(secs =>
        least((i.turn - 1) * ${SPACING_SECONDS}::double precision, ${LATEST_START_SECONDS}::double precision))
      FROM in_turn i
      WHERE b.id = i.id AND b.status = 'pending'
    `.execute(trx);
    return result.numAffectedRows;
  });
}

/** Postpone everything one workspace has waiting before `until`, while it is on hold. */
export async function postponeWorkspaceGeocodeJobs(db: Db, tenantId: string, until: Date): Promise<void> {
  await db
    .updateTable('background_jobs')
    .set({ run_at: until })
    .where('tenant_id', '=', tenantId)
    .where('status', '=', 'pending')
    .where(IS_GEOCODE_JOB)
    .where('run_at', '<', until)
    .execute();
}
