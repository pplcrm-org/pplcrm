import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HouseholdsController } from '../../modules/households/controller';
import { HouseholdRepo } from '../../modules/households/repositories/households.repo';
import { BaseRepository } from '../base.repo';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../test-utils/merge-workspace';
import * as geocodeCache from './geocode-cache';
import { geocodeAndMapHousehold, markGeocodingGivenUp } from './geocoding';

/**
 * D5:5, D1:F11, S5:RECORDS-4: a lookup can take minutes, and staff may give the household another
 * address in that time. The late answer is about the old address and must not be stored.
 */
const db = BaseRepository.dbInstance as any;
const OLD_ADDRESS = { street_num: '1', street1: 'Old St', city: 'Toronto', state: 'ON', zip: 'M5V 1A1' };
const OLD_POSITION = { lat: 43.1, lng: -79.1 };
const NEW_POSITION = { lat: 45.4, lng: -75.7 };

describe('an address lookup that finishes after the address was changed', () => {
  let w: MergeWorkspace;
  let id: string;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    id = await addRecord(w, 'households', { ...OLD_ADDRESS, geocoding_status: 'pending' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeMergeWorkspace(w);
  });

  /** Looks up the stored address and runs `whileWaiting` before Google's answer arrives. */
  async function lookUp(whileWaiting: () => Promise<unknown>, answer: 'found' | 'unknown' = 'found'): Promise<void> {
    vi.spyOn(geocodeCache, 'geocodeAddressCached').mockImplementation(async () => {
      await whileWaiting();
      return answer === 'unknown'
        ? null
        : { ...OLD_POSITION, formatted_address: '1 Old St, Toronto', type: 'street_address' };
    });
    await geocodeAndMapHousehold(id, w.tenantId, db);
  }

  /** The household form after the user picks a suggested address, which brings its position. */
  const pickNewAddress = () =>
    new HouseholdsController().update({
      tenant_id: w.tenantId,
      id,
      row: { street_num: '2', street1: 'New Ave', city: 'Ottawa', zip: 'K1A 0A1', ...NEW_POSITION },
    });

  async function position(): Promise<unknown> {
    const row = await db
      .selectFrom('households')
      .select(['lat', 'lng', 'geocoding_status'])
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return {
      lat: row.lat == null ? null : Number(row.lat),
      lng: row.lng == null ? null : Number(row.lng),
      status: row.geocoding_status,
    };
  }

  it.each(['found', 'unknown'] as const)('keeps the new position when the old address is %s', async (answer) => {
    await lookUp(pickNewAddress, answer);
    expect(await position()).toEqual({ ...NEW_POSITION, status: 'success' });
  });

  it('keeps the areas of the new address', async () => {
    const set = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: w.tenantId,
        slug: 'wards',
        label: 'Wards',
        jurisdiction: 'ca_municipal',
        role: 'seat_area',
        source: 'drawn',
        createdby_id: w.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await lookUp(async () => {
      await pickNewAddress();
      await db
        .insertInto('household_districts')
        .values({ tenant_id: w.tenantId, household_id: id, set_id: set.id, name: 'Ward 9' })
        .execute();
    }, 'unknown');
    const areas = await db
      .selectFrom('household_districts')
      .select('name')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    expect(areas).toEqual([{ name: 'Ward 9' }]);
  });

  it('writes nothing for a household that was merged away meanwhile', async () => {
    const kept = await addRecord(w, 'households', OLD_ADDRESS);
    await expect(
      lookUp(() =>
        new HouseholdRepo().mergeHouseholds({
          tenant_id: w.tenantId,
          target_id: kept,
          source_id: id,
          user_id: w.userId,
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it('control: stores the position when only the spelling or the unit changed', async () => {
    await lookUp(() =>
      new HouseholdsController().update({ tenant_id: w.tenantId, id, row: { street1: 'Old Street', apt: '4' } }),
    );
    expect(await position()).toEqual({ ...OLD_POSITION, status: 'success' });
  });

  it('control: stores the answer when the address did not change', async () => {
    await lookUp(async () => undefined, 'unknown');
    expect(await position()).toEqual({ lat: null, lng: null, status: 'failed' });
  });

  it.each([
    ['another lookup is queued for the household', true, 'pending'],
    ['none is', false, 'failed'],
  ])('a lookup that gives up when %s leaves the household %s', async (_name, queued, status) => {
    if (queued) {
      const payload = { type: 'geocode_household', household_id: id, tenant_id: w.tenantId };
      await db
        .insertInto('background_jobs')
        .values({ tenant_id: w.tenantId, queue: 'default', status: 'pending', payload: JSON.stringify(payload) })
        .execute();
    }
    await markGeocodingGivenUp(db, w.tenantId, id);
    expect(await position()).toMatchObject({ status });
  });
});
