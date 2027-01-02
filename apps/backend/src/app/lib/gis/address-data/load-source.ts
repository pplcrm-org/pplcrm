import { sql } from 'kysely';
import type { Kysely, Transaction } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { numberKey, placeKey, placeKeys, postalKey, splitAddress, streetKey } from './address-keys';
import type { AddressFields, AddressSource } from './sources';

/** One row of an official file as it is written there. */
export interface RawAddress {
  values: Readonly<Record<string, unknown>>;
  lat: number;
  lng: number;
}

/** One row of `address_points`, without its source. */
export interface AddressPoint {
  street_number: string;
  street: string;
  places: string[];
  postal_code: string | null;
  lat: number;
  lng: number;
}

const ROWS_PER_INSERT = 5000;
/** About a centimetre. */
const POSITION_DECIMALS = 7;
/** Points of one address this close (about 10 m) are the units or floors of one building. */
const SAME_SPOT_DECIMALS = 4;

const text = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';

/** The row in the spelling of the lookup, or null when it has no usable number, street or position. */
export function toAddressPoint(fields: AddressFields, raw: RawAddress): AddressPoint | null {
  const { values } = raw;
  const get = (field: string | undefined): string => (field ? text(values[field]) : '');
  const written = fields.address
    ? splitAddress(get(fields.address))
    : {
        number: get(fields.number) + get(fields.numberSuffix),
        street: (fields.street ?? []).map(get).filter(Boolean).join(' '),
      };
  if (!written || !isPosition(raw.lat, raw.lng)) return null;
  const street_number = numberKey(written.number);
  const street = streetKey(written.street);
  if (!street_number || street_number === '0' || !street) return null;
  return {
    street_number,
    street,
    places: [...new Set((fields.places ?? []).flatMap((field) => placeKeys(get(field))))],
    postal_code: postalKey(get(fields.postalCode)),
    lat: Number(raw.lat.toFixed(POSITION_DECIMALS)),
    lng: Number(raw.lng.toFixed(POSITION_DECIMALS)),
  };
}

/** Files write 0 for a missing position. No address of ours is at latitude or longitude 0. */
function isPosition(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0 && Math.abs(lat) <= 90;
}

/**
 * Replace everything stored of one source, in one transaction, so a lookup sees the old addresses or the
 * new ones. Nothing changes when the download breaks off or has fewer addresses than it should.
 * Returns how many are stored now.
 */
export async function replaceSource(
  db: Kysely<Models>,
  source: AddressSource,
  rows: AsyncIterable<RawAddress>,
): Promise<number> {
  return await db.transaction().execute(async (trx) => {
    await trx.deleteFrom('address_sources').where('slug', '=', source.slug).execute();
    await trx
      .insertInto('address_sources')
      .values({
        slug: source.slug,
        country: source.country,
        region: source.region,
        places: source.places.map(placeKey),
        approximate: source.approximate,
        point_count: 0,
      })
      .execute();

    const seen = new Set<string>();
    let batch: AddressPoint[] = [];
    for await (const raw of rows) {
      const point = toAddressPoint(source.fields, raw);
      if (!point) continue;
      const spot = `${point.lat.toFixed(SAME_SPOT_DECIMALS)},${point.lng.toFixed(SAME_SPOT_DECIMALS)}`;
      const key = `${point.street_number}|${point.street}|${spot}|${point.postal_code ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      batch.push(point);
      if (batch.length === ROWS_PER_INSERT) {
        await insertPoints(trx, source.slug, batch);
        batch = [];
      }
    }
    if (batch.length > 0) await insertPoints(trx, source.slug, batch);

    if (seen.size < source.minimum) {
      throw new Error(
        `${source.slug}: ${seen.size} usable addresses, expected at least ${source.minimum}. Not loaded.`,
      );
    }
    await trx.updateTable('address_sources').set({ point_count: seen.size }).where('slug', '=', source.slug).execute();
    return seen.size;
  });
}

/** As one JSON value: thousands of rows of parameters would pass the limit of a statement. */
async function insertPoints(trx: Transaction<Models>, slug: string, points: AddressPoint[]): Promise<void> {
  await sql`
    INSERT INTO address_points (source, street_number, street, places, postal_code, lat, lng)
    SELECT ${slug}, street_number, street, places, postal_code, lat, lng
    FROM jsonb_to_recordset(${JSON.stringify(points)}::jsonb) AS r(
      street_number text, street text, places text[], postal_code text, lat double precision, lng double precision
    )
  `.execute(trx);
}
