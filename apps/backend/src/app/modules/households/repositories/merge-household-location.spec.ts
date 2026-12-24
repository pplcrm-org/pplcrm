import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fingerprintFull } from '../../../lib/address-normalize';
import { BaseRepository } from '../../../lib/base.repo';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../../lib/test-utils/merge-workspace';
import { HouseholdRepo } from './households.repo';

/** D5:4, S5:RECORDS-5: the position, the address keys and the electoral areas follow a merged address. */
const db = BaseRepository.dbInstance as any;
const ADDRESS = { street_num: '1', street1: 'Elm St', city: 'Toronto', state: 'ON', zip: 'M5V 1A1' };
const POSITION = { lat: 43.1, lng: -79.1, geocoding_status: 'success', formatted_address: '1 Elm St, Toronto' };
const OTHER_POSITION = { lat: 45.4, lng: -75.7, geocoding_status: 'success', formatted_address: 'Ottawa' };
const NOT_LOCATED = { lat: null, lng: null, formatted_address: null };

describe('the address of a merged household', () => {
  const repo = new HouseholdRepo();
  let w: MergeWorkspace;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
  });

  afterEach(async () => {
    await removeMergeWorkspace(w);
  });

  async function merge(target: object, source: object, prepare?: (t: string, s: string) => Promise<void>) {
    const target_id = await addRecord(w, 'households', target);
    const source_id = await addRecord(w, 'households', source);
    await prepare?.(target_id, source_id);
    await repo.mergeHouseholds({ tenant_id: w.tenantId, target_id, source_id, user_id: w.userId });
    const row = await db
      .selectFrom('households')
      .select(['lat', 'lng', 'formatted_address', 'geocoding_status'])
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', target_id)
      .executeTakeFirstOrThrow();
    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', w.tenantId).execute();
    return {
      id: target_id,
      location: {
        ...row,
        lat: row.lat == null ? null : Number(row.lat),
        lng: row.lng == null ? null : Number(row.lng),
      },
      lookups: jobs.map((job: { payload: { household_id: unknown } }) => String(job.payload.household_id)),
    };
  }

  const areasOf = async (household_id: string): Promise<string[]> => {
    const rows = await db
      .selectFrom('household_districts')
      .select('name')
      .where('tenant_id', '=', w.tenantId)
      .where('household_id', '=', household_id)
      .orderBy('name')
      .execute();
    return rows.map((row: { name: string }) => row.name);
  };

  async function addSet(slug: string, source: string): Promise<string> {
    const row = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: w.tenantId,
        slug,
        label: slug,
        jurisdiction: 'ca_municipal',
        role: 'seat_area',
        source,
        createdby_id: w.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  const addArea = (household_id: string, set_id: string, name: string) =>
    db.insertInto('household_districts').values({ tenant_id: w.tenantId, household_id, set_id, name }).execute();

  it('brings the position along when it is taken over whole, with no new lookup', async () => {
    const result = await merge(
      { home_phone: '4165550100', geocoding_status: 'failed' },
      { ...ADDRESS, ...POSITION, apt: '4' },
    );
    expect(result.location).toEqual(POSITION);
    expect(result.lookups).toEqual([]);
  });

  it('can be found again: an import that names the address finds the kept household', async () => {
    const { id } = await merge({ geocoding_status: 'failed' }, { ...ADDRESS, ...POSITION });
    const found = await repo.findByFingerprint({ tenant_id: w.tenantId, fp_full: fingerprintFull(ADDRESS) ?? '' });
    expect(String(found?.id)).toBe(id);
  });

  it('is looked up when the merged-away household was not located either', async () => {
    const result = await merge({ geocoding_status: 'failed' }, { ...ADDRESS, geocoding_status: 'skipped' });
    expect(result.location).toEqual({ ...NOT_LOCATED, geocoding_status: 'pending' });
    expect(result.lookups).toEqual([result.id]);
  });

  it('is looked up, and takes no position over, when it is a mix of both addresses', async () => {
    const result = await merge({ street_num: '9', street1: 'Oak Ave' }, { ...ADDRESS, ...POSITION });
    expect(result.location).toEqual({ ...NOT_LOCATED, geocoding_status: 'pending' });
    expect(result.lookups).toEqual([result.id]);
  });

  it('is not looked up while it is incomplete', async () => {
    const result = await merge({ geocoding_status: 'failed' }, { city: 'Toronto' });
    expect(result.location).toEqual({ ...NOT_LOCATED, geocoding_status: 'failed' });
    expect(result.lookups).toEqual([]);
  });

  it('keeps its own position when only a postal code is added', async () => {
    const result = await merge(
      { street_num: '1', street1: 'Elm St', city: 'Ottawa', ...OTHER_POSITION },
      { ...ADDRESS, ...POSITION },
    );
    expect(result.location).toEqual(OTHER_POSITION);
    expect(result.lookups).toEqual([]);
  });

  it('takes over the position of the same address when it had none itself', async () => {
    const result = await merge({ ...ADDRESS, geocoding_status: 'skipped' }, { ...ADDRESS, ...POSITION });
    expect(result.location).toEqual(POSITION);
  });

  it('control: keeps its own position when it is complete', async () => {
    const result = await merge({ ...ADDRESS, ...OTHER_POSITION }, { ...ADDRESS, ...POSITION });
    expect(result.location).toEqual(OTHER_POSITION);
    expect(result.lookups).toEqual([]);
  });

  describe('and its electoral areas', () => {
    it('come from the household whose position is taken over', async () => {
      const wards = await addSet('wards', 'drawn');
      const { id } = await merge({ geocoding_status: 'failed' }, { ...ADDRESS, ...POSITION }, async (t, s) => {
        await addArea(t, wards, 'Outdated ward');
        await addArea(s, wards, 'Ward 1');
      });
      expect(await areasOf(id)).toEqual(['Ward 1']);
    });

    it('are cleared for a new address, except the ones an import named', async () => {
      const [wards, polls] = [await addSet('wards', 'drawn'), await addSet('polls', 'import')];
      const { id } = await merge({ street_num: '9', street1: 'Oak Ave' }, { ...ADDRESS, ...POSITION }, async (t, s) => {
        await addArea(t, wards, 'Ward 2');
        await addArea(s, wards, 'Ward 1');
        await addArea(s, polls, 'Poll 7');
      });
      expect(await areasOf(id)).toEqual(['Poll 7']);
    });
  });
});
