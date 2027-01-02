import { APPROXIMATE_ADDRESS, haversineKm, OFFICIAL_ADDRESS } from '@common';
import type { Kysely, Selectable, Transaction } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { addressRegion } from '../../address-normalize';
import type { GeocodeResult } from '../geocode-address';
import { numberKey, placeKey, postalKey, splitAddress, streetKey } from './address-keys';

/**
 * Where the official address files put an address (`address_points`, loaded by `address-data-cli.ts`).
 *
 * It costs nothing and nothing leaves our servers. A wrong pin is worse than none, because the next
 * step can still ask Google, so an address is matched only when the number, the street, the province
 * and the town or the whole postal code agree, and only when all that is left is in one spot.
 */

type Db = Kysely<Models> | Transaction<Models>;
type Point = Pick<Selectable<Models['address_points']>, 'lat' | 'lng' | 'places' | 'postal_code'> & {
  source_places: string[];
  approximate: boolean;
};
type HouseholdAddress = Partial<Record<'street_num' | 'street1' | 'city' | 'state' | 'zip' | 'country', string | null>>;

/** One address can have a point for the lot, the building and each entrance. Farther apart, they are two places. */
const SAME_PLACE_KM = 0.15;
/** How far the register may be from the door of the same number and street in a city's file. */
const REGISTER_ERROR_KM = 2;
/** The first half of a postal code names an area. */
const POSTAL_AREA_LENGTH = 3;

/**
 * `exact` reads the files that place the building itself, `approximate` the register of Statistics Canada,
 * which may be well away from the door. Returns null when the address is not in them or could be more than
 * one place.
 *
 * The register also helps to find an exact place. A county's file says "Greater Napanee" where people
 * write "Napanee", and has no postal codes. The register has both, so it tells roughly where the address
 * is, and the same number and street in the county's file near there is the door.
 */
export async function findOfficialAddress(
  db: Db,
  address: HouseholdAddress,
  precision: 'exact' | 'approximate',
): Promise<GeocodeResult | null> {
  const region = addressRegion(address);
  const written = numberAndStreet(address);
  if (!region || !written) return null;
  const city = placeKey(address.city ?? '');
  const postalCode = postalKey(address.zip ?? '');
  if (!city && !postalCode) return null;

  const points: Point[] = await db
    .selectFrom('address_points')
    .innerJoin('address_sources', 'address_sources.slug', 'address_points.source')
    .select([
      'address_points.lat',
      'address_points.lng',
      'address_points.places',
      'address_points.postal_code',
      'address_sources.places as source_places',
      'address_sources.approximate',
    ])
    .where('address_points.street', '=', written.street)
    .where('address_points.street_number', '=', written.number)
    .where('address_sources.country', '=', region.country)
    .where('address_sources.region', '=', region.region)
    .orderBy('address_points.id')
    .execute();

  const registered = onlyPlace(
    points.filter((p) => p.approximate),
    city,
    postalCode,
  );
  const official = points.filter((p) => !p.approximate);
  const point =
    precision === 'approximate'
      ? registered
      : (onlyPlace(official, city, postalCode) ?? (registered && onlyPlaceNear(official, registered)));
  if (!point) return null;
  return {
    lat: point.lat,
    lng: point.lng,
    formatted_address: writtenAddress(address),
    type: precision === 'exact' ? OFFICIAL_ADDRESS : APPROXIMATE_ADDRESS,
  };
}

function numberAndStreet(address: HouseholdAddress): { number: string; street: string } | null {
  const street1 = address.street1 ?? '';
  const split = address.street_num?.trim() ? { number: address.street_num, street: street1 } : splitAddress(street1);
  const number = numberKey(split?.number ?? '');
  const street = streetKey(split?.street ?? '');
  return number && street ? { number, street } : null;
}

/** The point that fits the town and the postal code, if all that fit best are in one spot. */
function onlyPlace(points: Point[], city: string, postalCode: string | null): Point | null {
  const inArea = points.filter(
    (point) =>
      !postalCode ||
      !point.postal_code ||
      point.postal_code.slice(0, POSTAL_AREA_LENGTH) === postalCode.slice(0, POSTAL_AREA_LENGTH),
  );
  const samePostalCode = inArea.filter((point) => postalCode !== null && point.postal_code === postalCode);
  // "Toronto" is the former city and also all of it, so a street that several former cities have stays open.
  const isInTown = (point: Point): boolean => point.places.includes(city) || point.source_places.includes(city);
  // A whole postal code decides where the town is written differently.
  const best =
    [samePostalCode.filter(isInTown), samePostalCode, inArea.filter(isInTown)].find((fit) => fit.length > 0) ?? [];
  return allInOneSpot(best);
}

/** The point of a city's file at the address the register means, if all that are near it are in one spot. */
function onlyPlaceNear(points: Point[], registered: Point): Point | null {
  const near = points.filter((point) => haversineKm(registered, point) <= REGISTER_ERROR_KM);
  return allInOneSpot(near);
}

function allInOneSpot(points: Point[]): Point | null {
  const first = points[0];
  return first && points.every((point) => haversineKm(first, point) <= SAME_PLACE_KM) ? first : null;
}

/** In the form of Google's answers: "100 Main St, Ottawa, ON K1A 0A1, Canada". */
function writtenAddress(address: HouseholdAddress): string {
  const join = (separator: string, parts: (string | null | undefined)[]): string =>
    parts
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(separator);
  return join(', ', [
    join(' ', [address.street_num, address.street1]),
    address.city,
    join(' ', [address.state, address.zip]),
    address.country?.trim() || 'Canada',
  ]);
}
