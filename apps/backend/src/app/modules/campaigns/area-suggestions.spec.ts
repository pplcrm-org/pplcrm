import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import type { LoadedBoundarySet } from '../../lib/gis/boundary-match';
import type * as BoundaryStore from '../../lib/gis/boundary-store';
import { loadBoundarySets } from '../../lib/gis/boundary-store';
import { CampaignsController } from './controller';

vi.mock('../../lib/gis/boundary-store', async (importOriginal) => ({
  ...(await importOriginal<typeof BoundaryStore>()),
  loadBoundarySets: vi.fn(),
}));

/** The areas the campaign form offers. The maps' outlines are not read here, only their names and codes. */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('area suggestions', () => {
  const campaigns = new CampaignsController();
  const areasBySet = new Map<string, { name: string; code: string | null }[]>();
  let tenantId: string;
  let userId: string;
  let auth: IAuthKeyPayload;

  async function makeSet(
    values: Record<string, unknown>,
    areas: { name: string; code: string | null }[],
  ): Promise<string> {
    const row = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: tenantId,
        slug: `set-${rand()}`,
        label: 'Map',
        jurisdiction: 'us_federal',
        role: 'seat_area',
        source: 'bundled',
        feature_count: areas.length,
        createdby_id: userId,
        ...values,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    areasBySet.set(String(row.id), areas);
    return String(row.id);
  }

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', session_id: 'sess' };
    areasBySet.clear();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Area suggestions' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `areas-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    vi.mocked(loadBoundarySets).mockImplementation(async (conn, tenant, ids) => {
      const rows = await conn
        .selectFrom('boundary_sets')
        .select(['id', 'slug', 'label', 'role', 'source'])
        .where('tenant_id', '=', tenant)
        .where('id', 'in', ids)
        // The real function gives them back in no particular order either.
        .orderBy('id', 'asc')
        .execute();
      return rows.map((row): LoadedBoundarySet => ({
        ...row,
        id: String(row.id),
        features: (areasBySet.get(String(row.id)) ?? []).map((area) => ({
          ...area,
          geometry: { type: 'Polygon', coordinates: [] },
          bbox: [0, 0, 0, 0],
        })),
      }));
    });
  });

  afterEach(async () => {
    for (const table of ['boundary_sets', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const suggest = async (office_region: string | null, jurisdiction: 'us_federal' | 'us_local' = 'us_federal') =>
    (await campaigns.getAreaSuggestions(auth, { jurisdiction, office_region, chamber: null })).map((area) => [
      area.name,
      area.code,
      area.set_id,
    ]);

  it('offers only the areas of the campaign’s own state from a published map of the whole country', async () => {
    const setId = await makeSet({}, [
      { name: 'Congressional District 12', code: '4812' },
      { name: 'Congressional District 12', code: '3912' },
      { name: 'Congressional District 38', code: '4838' },
    ]);
    expect(await suggest('OH')).toEqual([['Congressional District 12', '3912', setId]]);
    // Without a state there is nothing to choose by, so every one is offered.
    expect(await suggest(null)).toHaveLength(3);
  });

  it('offers every area of an uploaded map, whatever its codes are', async () => {
    const setId = await makeSet({ jurisdiction: 'us_local', source: 'upload' }, [
      { name: 'Ward 1', code: '1' },
      { name: 'Ward 2', code: null },
    ]);
    expect(await suggest('OH', 'us_local')).toEqual([
      ['Ward 1', '1', setId],
      ['Ward 2', null, setId],
    ]);
  });

  it('offers a name two maps share from the newest map, which decides the territory', async () => {
    await makeSet({ source: 'upload', created_at: new Date('2026-01-01T00:00:00Z') }, [{ name: 'Ward 1', code: 'A' }]);
    const newer = await makeSet({ source: 'upload', created_at: new Date('2026-02-01T00:00:00Z') }, [
      { name: 'Ward 1', code: 'B' },
    ]);
    expect(await suggest('OH')).toEqual([['Ward 1', 'B', newer]]);
  });
});
