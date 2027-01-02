import { beforeEach, describe, expect, it } from 'vitest';

import { useTestTransaction } from '../../test-utils/db-test-isolation';
import { findOfficialAddress } from './find-address';

describe('findOfficialAddress', () => {
  const ctx = useTestTransaction();

  interface PointValues {
    source?: string;
    street_number?: string;
    places?: string[];
    postal_code?: string | null;
    lat?: number;
  }
  async function addPoint(values: PointValues = {}): Promise<void> {
    await ctx.trx
      .insertInto('address_points')
      .values({
        source: 'spec-city',
        street_number: '12',
        street: 'SAINT SPECIMEN AVE W',
        places: ['OLDTOWN'],
        postal_code: null,
        lat: 45,
        lng: -75,
        ...values,
      })
      .execute();
  }
  const address = { street_num: '12', street1: 'St. Specimen Avenue West', city: 'Oldtown', state: 'ON' };
  const find = (changes: Record<string, string | null> = {}, precision: 'exact' | 'approximate' = 'exact') =>
    findOfficialAddress(ctx.trx, { ...address, ...changes }, precision);

  beforeEach(async () => {
    for (const [slug, approximate] of [
      ['spec-city', false],
      ['spec-register', true],
    ] as const) {
      await ctx.trx
        .insertInto('address_sources')
        .values({ slug, country: 'CA', region: 'ON', places: ['BIGCITY'], approximate, point_count: 1 })
        .execute();
    }
  });

  it('finds an address however it is written', async () => {
    await addPoint();
    const expected = { lat: 45, lng: -75, type: 'official_address' };
    expect(await find()).toMatchObject(expected);
    expect(await find({ street_num: null, street1: '12 SAINT SPECIMEN AV W, Unit 4' })).toMatchObject(expected);
    expect(await find({ city: 'City of Oldtown', state: 'Ontario', country: 'Canada' })).toMatchObject(expected);
    expect(await find({ city: 'Bigcity' })).toMatchObject(expected);
    expect(await find({ state: null, zip: 'k1a 0a1' })).toMatchObject(expected);
  });

  it.each([
    ['another number', { street_num: '14' }],
    ['a number with a letter', { street_num: '12A' }],
    ['a range', { street_num: '12-14' }],
    ['another direction', { street1: 'St. Specimen Avenue East' }],
    ['another street type', { street1: 'St. Specimen Road West' }],
    ['another town', { city: 'Newtown' }],
    ['another province', { state: 'QC' }],
    ['another country', { state: 'NY', country: 'United States' }],
    ['no province and no postal code', { state: null }],
    ['no town and no postal code', { city: null }],
  ])('finds nothing for %s', async (_case, changes) => {
    await addPoint();
    expect(await find(changes)).toBeNull();
  });

  it('goes by the whole postal code when the town is written differently', async () => {
    await addPoint({ postal_code: 'K1A0A1' });
    expect(await find({ city: 'Newtown', zip: 'K1A 0A1' })).not.toBeNull();
    expect(await find({ city: 'Newtown', zip: 'K1A 0A2' })).toBeNull();
    // The postal code of another area contradicts the right town.
    expect(await find({ zip: 'K9Z 0A1' })).toBeNull();
  });

  it('leaves an address open that two former cities share, until something tells them apart', async () => {
    await addPoint({ places: ['BIGCITY'], lat: 45 });
    await addPoint({ places: ['OLDTOWN'], lat: 45.1, postal_code: 'M9A1A1' });

    expect(await find({ city: 'Bigcity' })).toBeNull();
    expect(await find({ city: 'Oldtown' })).toMatchObject({ lat: 45.1 });
    expect(await find({ city: 'Bigcity', zip: 'M9A 1A1' })).toMatchObject({ lat: 45.1 });
  });

  it('takes several points of one building as one place', async () => {
    await addPoint({ lat: 45 });
    await addPoint({ lat: 45.0005 });
    expect(await find()).toMatchObject({ lat: 45 });
  });

  it('finds the door in the file of a county when only the register knows the village or the postal code', async () => {
    await addPoint({ places: ['GREATER OLDTOWN'], lat: 45 });
    await addPoint({ places: ['FAR TOWN'], lat: 46 });
    expect(await find()).toBeNull();

    await addPoint({ source: 'spec-register', places: ['OLDTOWN'], postal_code: 'K1A0A1', lat: 45.01 });
    expect(await find()).toMatchObject({ lat: 45, type: 'official_address' });
    expect(await find({ city: 'Written Otherwise', zip: 'K1A 0A1' })).toMatchObject({ lat: 45 });
    expect(await find({ city: 'Written Otherwise' })).toBeNull();
  });

  it('leaves it open when the register is too far from every door, or near two of them', async () => {
    await addPoint({ source: 'spec-register', lat: 45 });
    await addPoint({ places: ['FAR TOWN'], lat: 45.03 });
    expect(await find()).toBeNull();
    await addPoint({ places: ['THIS TOWN'], lat: 45.01 });
    expect(await find()).toMatchObject({ lat: 45.01 });
    await addPoint({ places: ['THAT TOWN'], lat: 44.99 });
    expect(await find()).toBeNull();
  });

  it('gives a position that may be away from the door only when that is asked for', async () => {
    await addPoint({ source: 'spec-register' });
    expect(await find()).toBeNull();
    expect(await find({}, 'approximate')).toMatchObject({ lat: 45, type: 'approximate' });
  });
});
