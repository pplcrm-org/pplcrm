import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import * as boundaryJobs from '../../lib/gis/boundary-jobs';
import { BOUNDARY_MATCH_BATCH_SIZE } from '../../lib/gis/boundary-jobs';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { onlyWorkspaces } from '../../lib/test-utils/only-workspaces';
import { logger } from '../../logger';
import { handleMatchBoundaries, handleSweepUnmatchedBoundaries } from './boundaries.handlers';

vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(),
}));
vi.mock('../../lib/gis/boundary-jobs', async (importOriginal) => {
  const actual = await importOriginal<typeof boundaryJobs>();
  return { ...actual, enqueueBoundaryMatch: vi.fn(actual.enqueueBoundaryMatch) };
});

/**
 * How households get their ward or riding when no user action does it: the nightly job that queues one
 * match job per workspace, and the match job that works through a large workspace in portions.
 */
const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
const NORTH_WARD = {
  type: 'Polygon',
  coordinates: [
    [
      [-80, 43],
      [-79, 43],
      [-79, 44],
      [-80, 44],
      [-80, 43],
    ],
  ],
};

let tenantIds: string[];

/** A workspace with one user, who has the same id. */
async function addWorkspace(): Promise<string> {
  const id = rand();
  await fixtures.insertInto('tenants').values({ id, name: 'Boundary sweep', subscription_plan: 'movement' }).execute();
  tenantIds.push(id);
  await fixtures
    .insertInto('authusers')
    .values({
      id,
      tenant_id: id,
      email: `sweep-${id}@example.com`,
      password: 'x',
      first_name: 'Sam',
      verified: true,
      createdby_id: id,
      updatedby_id: id,
    })
    .execute();
  return id;
}

async function addMap(tenantId: string, source: 'drawn' | 'import'): Promise<string> {
  const row = await fixtures
    .insertInto('boundary_sets')
    .values({
      tenant_id: tenantId,
      slug: `wards-${source}`,
      label: 'Wards',
      jurisdiction: 'other',
      role: 'subdivision',
      source,
      feature_count: 1,
      createdby_id: tenantId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

const matchJobs = async (tenantId: string) => {
  const rows = await db
    .selectFrom('background_jobs')
    .select(['id', 'status', 'payload'])
    .where('tenant_id', '=', tenantId)
    .orderBy('id')
    .execute();
  return rows.map((row) => row.payload as Record<string, unknown>);
};

beforeEach(() => {
  tenantIds = [];
  vi.mocked(scheduleNextRun).mockClear();
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const table of [
    'background_jobs',
    'household_districts',
    'households',
    'boundary_features',
    'boundary_sets',
    'authusers',
  ] as const) {
    await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
  }
  await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
});

describe('handleSweepUnmatchedBoundaries', () => {
  it('queues one match job for each workspace that has a map with areas, also when it runs twice', async () => {
    const withMap = await addWorkspace();
    await addMap(withMap, 'drawn');
    const onlyImportedNames = await addWorkspace();
    await addMap(onlyImportedNames, 'import');

    const connection = onlyWorkspaces(db, tenantIds);
    await handleSweepUnmatchedBoundaries(connection);
    await handleSweepUnmatchedBoundaries(connection);

    expect(await matchJobs(withMap)).toEqual([
      { type: 'match_boundaries', tenant_id: withMap, set_id: null, scope: 'unmatched', cursor: null },
    ]);
    expect(await matchJobs(onlyImportedNames)).toEqual([]);
  });

  it('goes on with the next workspace after one failed, ends as failed, and is run again the next night', async () => {
    const workspaces = [await addWorkspace(), await addWorkspace()];
    for (const id of workspaces) await addMap(id, 'drawn');
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.mocked(boundaryJobs.enqueueBoundaryMatch).mockRejectedValueOnce(new Error('lock timeout'));

    await expect(handleSweepUnmatchedBoundaries(onlyWorkspaces(db, workspaces))).rejects.toThrow(
      /^Queuing the nightly boundary match failed for 1 workspace\(s\): \d+$/,
    );

    const queued = [...(await matchJobs(workspaces[0] ?? '')), ...(await matchJobs(workspaces[1] ?? ''))];
    expect(queued).toHaveLength(1);
    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });
});

describe('matching a workspace with more households than one portion holds', () => {
  it('continues after the last household of the portion until every household has its area', async () => {
    const tenantId = await addWorkspace();
    const setId = await addMap(tenantId, 'drawn');
    await fixtures
      .insertInto('boundary_features')
      .values({
        tenant_id: tenantId,
        set_id: setId,
        name: 'North Ward',
        geometry: JSON.stringify(NORTH_WARD),
        bbox: JSON.stringify([-80, 43, -79, 44]),
        createdby_id: tenantId,
        updatedby_id: tenantId,
      })
      .execute();
    const total = BOUNDARY_MATCH_BATCH_SIZE + 2;
    await sql`
      INSERT INTO households (tenant_id, street1, lat, lng, geocoding_status, createdby_id, updatedby_id)
      SELECT ${tenantId}, 'Main St ' || g, 43.5, -79.5, 'success', ${tenantId}, ${tenantId} FROM generate_series(1, ${total}::int) g
    `.execute(db);

    // Each portion queues the next one; run them as the worker does until none is left.
    const portions: number[] = [];
    let payload: Record<string, unknown> | undefined = { type: 'match_boundaries', tenant_id: tenantId, scope: 'all' };
    while (payload && portions.length < 5) {
      await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
      await handleMatchBoundaries(payload as never, db);
      const { matched } = await db
        .selectFrom('household_districts')
        .select(({ fn }) => fn.count<string>('household_id').distinct().as('matched'))
        .where('tenant_id', '=', tenantId)
        .where('name', '=', 'North Ward')
        .executeTakeFirstOrThrow();
      portions.push(Number(matched));
      [payload] = await matchJobs(tenantId);
    }

    expect(portions).toEqual([BOUNDARY_MATCH_BATCH_SIZE, total]);
  });
});
