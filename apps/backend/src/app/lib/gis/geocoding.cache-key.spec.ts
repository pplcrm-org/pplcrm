import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fingerprintFull } from '../address-normalize';
import { useTestTransaction } from '../test-utils/db-test-isolation';
import * as boundaryMatch from './boundary-match';
import * as geocodeAddress from './geocode-address';
import { geocodeAndMapHousehold } from './geocoding';

/**
 * The geocode cache key must be built from exactly the fields sent to Google (REVIEW9 GEO-1).
 *
 * `apt` is never sent to Google, so the units of one building are one request. When the cache was
 * keyed on `address_fp_full` (which includes `apt`), every unit was a cache miss and a paid request.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/** Written out: entries stored under this key must keep answering, whatever `fingerprintFull` does. */
const BUILDING_KEY = '100 main street ottawa on k1a 0a1';
const BUILDING = { street_num: '100', street1: 'Main St', city: 'Ottawa', state: 'ON', zip: 'K1A 0A1' } as const;

describe('geocodeAndMapHousehold cache key', () => {
  const ctx = useTestTransaction();
  let tenantId: string;
  let userId: string;
  let googleCalls: ReturnType<typeof vi.spyOn>;

  async function addHousehold(fields: { apt?: string; street2?: string }): Promise<string> {
    const id = rand();
    const row = { ...BUILDING, apt: fields.apt ?? null, street2: fields.street2 ?? null };
    await ctx.trx
      .insertInto('households')
      .values({
        id,
        tenant_id: tenantId,
        ...row,
        // What the household controller writes: the duplicate-detection fingerprint includes apt.
        address_fp_full: fingerprintFull(row),
        geocoding_status: 'pending',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return id;
  }

  beforeEach(async () => {
    vi.restoreAllMocks();
    // Exercise the real cache path: pretend a real Google key is configured, and count requests.
    vi.spyOn(geocodeAddress, 'isMockOrTestGeocode').mockReturnValue(false);
    googleCalls = vi.spyOn(geocodeAddress, 'geocodeAddress').mockResolvedValue({
      lat: 45.42,
      lng: -75.69,
      formatted_address: '100 Main St, Ottawa, ON K1A 0A1, Canada',
      type: 'ROOFTOP',
    });
    vi.spyOn(boundaryMatch, 'matchHouseholdBoundaries').mockResolvedValue([]);

    tenantId = rand();
    userId = rand();
    await ctx.trx.insertInto('tenants').values({ id: tenantId, name: 'Geocode Key Tenant' }).execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `geo-key-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  it('makes one Google request for two units that differ only in apt', async () => {
    const unitA = await addHousehold({ apt: '1' });
    const unitB = await addHousehold({ apt: '2' });

    await geocodeAndMapHousehold(unitA, tenantId, ctx.trx);
    await geocodeAndMapHousehold(unitB, tenantId, ctx.trx);

    expect(googleCalls).toHaveBeenCalledTimes(1);
    const rows = await ctx.trx
      .selectFrom('households')
      .select(['geocoding_status', 'lat'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(rows.map((r) => r.geocoding_status)).toEqual(['success', 'success']);
    expect(rows.every((r) => Number(r.lat) === 45.42)).toBe(true);
  });

  it('writes one cache entry for the building, without the apartment in its key', async () => {
    await geocodeAndMapHousehold(await addHousehold({ apt: '7' }), tenantId, ctx.trx);

    const keys = await ctx.trx
      .selectFrom('geocode_cache')
      .select('address_fp')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(keys.map((k) => k.address_fp)).toEqual([BUILDING_KEY]);
  });

  it('still answers from a cache entry written under the earlier key for an address with no apt', async () => {
    await ctx.trx
      .insertInto('geocode_cache')
      .values({
        tenant_id: tenantId,
        address_fp: BUILDING_KEY,
        status: 'success',
        lat: 45.1,
        lng: -75.1,
        formatted_address: 'cached',
        type: 'ROOFTOP',
      })
      .execute();

    await geocodeAndMapHousehold(await addHousehold({}), tenantId, ctx.trx);

    expect(googleCalls).not.toHaveBeenCalled();
  });

  it('looks up two streets in another alphabet separately', async () => {
    for (const street1 of ['Ερμού', 'Αιόλου']) {
      const id = await addHousehold({});
      await ctx.trx
        .updateTable('households')
        .set({ street1 })
        .where('id', '=', id)
        .where('tenant_id', '=', tenantId)
        .execute();
      await geocodeAndMapHousehold(id, tenantId, ctx.trx);
    }

    expect(googleCalls).toHaveBeenCalledTimes(2);
  });

  it('keeps units written in street2 apart, because street2 is sent to Google', async () => {
    await geocodeAndMapHousehold(await addHousehold({ street2: 'Unit 1' }), tenantId, ctx.trx);
    await geocodeAndMapHousehold(await addHousehold({ street2: 'Unit 2' }), tenantId, ctx.trx);

    expect(googleCalls).toHaveBeenCalledTimes(2);
    expect(googleCalls.mock.calls.map((c) => c[0])).toEqual([
      '100, Main St, Unit 1, Ottawa, ON, K1A 0A1',
      '100, Main St, Unit 2, Ottawa, ON, K1A 0A1',
    ]);
  });
});
