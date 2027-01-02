import { APPROXIMATE_ADDRESS } from '@common';
import type { Kysely, Selectable } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../logger';
import {
  fingerprintGeocodeRequest,
  geocodeRequestString,
  isBlankAddress,
  isIncompleteAddress,
} from '../address-normalize';
import { findOfficialAddress } from './address-data/find-address';
import { applyHouseholdMatches, matchHouseholdBoundaries } from './boundary-match';
import { isMockOrTestGeocode } from './geocode-address';
import type { GeocodeResult } from './geocode-address';
import { geocodeAddressCached } from './geocode-cache';
import { hasWaitingGeocodeJob } from './geocode-queue';

/**
 * Turn one household's address into coordinates, then into the set of areas that cover it.
 *
 * Two steps with opposite economics, and keeping them straight is the point of this file:
 *
 *  - Geocoding costs money, unless an official address file has the answer (`locate`). Google bills each
 *    request, so it is plan-gated (`addressLookupsPerMonth`), limited per day (`geocode-limits.ts`) and
 *    memoised by address (`geocode-cache.ts`). A cached address makes no request.
 *  - Boundary matching costs nothing. It is a point-in-polygon test in this process. It runs inline
 *    the moment coordinates exist, and it re-runs whenever a map changes.
 */

export { isPointInMultiPolygon, isPointInPolygon } from './point-in-polygon';

type Household = Selectable<Models['households']>;

export async function geocodeAndMapHousehold(householdId: string, tenantId: string, db: Kysely<Models>): Promise<void> {
  const hh = await db
    .selectFrom('households')
    .selectAll()
    .where('id', '=', householdId)
    .where('tenant_id', '=', tenantId)
    .executeTakeFirst();

  if (!hh) {
    logger.warn(`Geocoding job skipped: Household ${householdId} not found.`);
    return;
  }

  // 1. Check if the address is blank or incomplete
  if (isBlankAddress(hh) || isIncompleteAddress(hh)) {
    logger.info(`Geocoding job: Household ${householdId} has a blank or incomplete address. Marking as failed.`);
    await markGeocodingFailed(db, hh);
    return;
  }

  // 2. Resolve coordinates, the free answers first.
  const geocoded = await locate(db, tenantId, hh);
  if (!geocoded) {
    logger.info(`Geocoding job: Household ${householdId} has an address that nobody knows. Marking as failed.`);
    await markGeocodingFailed(db, hh);
    return;
  }
  await storePosition(db, hh, geocoded);
}

/**
 * Where an address is, or null when nobody knows it:
 *
 *  1. The official files of cities and counties (`address-data/`): free, and no outside service sees the
 *     address. Mock and test mode skip them, so their positions stay the made-up ones.
 *  2. Google, for what is not in them. Every paid request in the product goes through
 *     `geocodeAddressCached`, which answers from `geocode_cache` when this tenant has looked the same
 *     address up before, including when the answer was "no such address", so a bad row in a repeatedly
 *     re-imported file is paid for once. The errors of geocode-errors.ts (a limit, an outage) pass through
 *     to `handleGeocodeHousehold`, which decides when the job runs again. The cache key is built from
 *     exactly the fields in the request, so the units of one building (which differ only in `apt`, never
 *     sent) share one entry and one paid request.
 *  3. The approximate position of Statistics Canada, when Google has no such address.
 */
async function locate(db: Kysely<Models>, tenantId: string, hh: Household): Promise<GeocodeResult | null> {
  if (!isMockOrTestGeocode()) {
    const official = await findOfficialAddress(db, hh, 'exact');
    if (official) return official;
  }
  const google = await geocodeAddressCached(db, tenantId, fingerprintGeocodeRequest(hh), geocodeRequestString(hh));
  return google ?? (await findOfficialAddress(db, hh, 'approximate'));
}

/**
 * Put a household on the map at the approximate position of Statistics Canada while it waits for a
 * lookup that a limit holds up. The waiting job replaces it with the exact one later.
 */
export async function placeApproximately(db: Kysely<Models>, tenantId: string, householdId: string): Promise<void> {
  const hh = await waitingHousehold(db, tenantId, householdId);
  const approximate = hh && (await findOfficialAddress(db, hh, 'approximate'));
  if (approximate) await storePosition(db, hh, approximate);
}

/**
 * Put a household on the map from the free address files alone, never with a paid lookup. Returns false
 * when they do not have it, and then nothing has changed.
 */
export async function placeFromFreeFiles(db: Kysely<Models>, tenantId: string, householdId: string): Promise<boolean> {
  const hh = await waitingHousehold(db, tenantId, householdId);
  if (!hh) return true;
  const found = (await findOfficialAddress(db, hh, 'exact')) ?? (await findOfficialAddress(db, hh, 'approximate'));
  if (found) await storePosition(db, hh, found);
  return found !== null;
}

function waitingHousehold(db: Kysely<Models>, tenantId: string, householdId: string): Promise<Household | undefined> {
  return db
    .selectFrom('households')
    .selectAll()
    .where('id', '=', householdId)
    .where('tenant_id', '=', tenantId)
    .where('geocoding_status', '=', 'pending')
    .executeTakeFirst();
}

async function storePosition(db: Kysely<Models>, hh: Household, geocoded: GeocodeResult): Promise<void> {
  const stored = await updateIfAddressUnchanged(db, hh, {
    lat: geocoded.lat,
    lng: geocoded.lng,
    formatted_address: geocoded.formatted_address,
    type: geocoded.type,
    geocoding_status: 'success',
    // Belongs to the position before this one. The match below sets it again.
    boundary_checked_at: null,
  });
  if (!stored) return;

  // Match the coordinates against every boundary layer this workspace requires, and write one
  // `household_districts` row per layer. A United States household legitimately holds a congressional
  // district AND both legislative districts AND a precinct at the same time; the three text columns this
  // replaced could hold three answers, so each pass overwrote the last. This step makes no external call
  // and is free to repeat.
  const approximate = geocoded.type === APPROXIMATE_ADDRESS;
  await matchHouseholdBoundaries(db, hh.tenant_id, hh.id, geocoded.lat, geocoded.lng, approximate);

  logger.info(`Geocoding & GIS mapping completed successfully for household ${hh.id}. Status set to success.`);
}

/**
 * Store the outcome of a lookup, unless the household is gone or its address is no longer the one that
 * was looked up. A lookup can take minutes. Staff, or a merge, may give the household another address in
 * that time, which has a lookup of its own; the outcome for the old address would overwrite that one.
 * Returns whether the outcome was stored.
 */
async function updateIfAddressUnchanged(
  db: Kysely<Models>,
  lookedUp: Household,
  outcome: Partial<
    Pick<Household, 'lat' | 'lng' | 'formatted_address' | 'type' | 'geocoding_status' | 'boundary_checked_at'>
  >,
): Promise<boolean> {
  const { id, tenant_id } = lookedUp;
  const store = async (trx: Kysely<Models>): Promise<boolean> => {
    // Locked, so that the address cannot change between this check and the update.
    const current = await trx
      .selectFrom('households')
      .selectAll()
      .where('id', '=', id)
      .where('tenant_id', '=', tenant_id)
      .forUpdate()
      .executeTakeFirst();
    if (!current || fingerprintGeocodeRequest(current) !== fingerprintGeocodeRequest(lookedUp)) return false;
    await trx
      .updateTable('households')
      .set({ ...outcome, updated_at: new Date() })
      .where('id', '=', id)
      .where('tenant_id', '=', tenant_id)
      .execute();
    return true;
  };
  const stored = await (db.isTransaction ? store(db) : db.transaction().execute(store));
  if (!stored) logger.info(`Geocoding job: the address of household ${id} changed during the lookup. Result not used.`);
  return stored;
}

/**
 * Mark a household un-geocodable and drop the areas it used to be in. `hh` is the household as it was
 * when its address was looked up; if the address has changed since, nothing is written.
 *
 * The stored areas are cleared because they were derived from coordinates that are now known to be
 * wrong or unobtainable; leaving them would report a district for an address the product cannot
 * place. Areas assigned by a CSV import are left alone — see `applyHouseholdMatches`.
 */
async function markGeocodingFailed(db: Kysely<Models>, hh: Household): Promise<void> {
  if (!(await updateIfAddressUnchanged(db, hh, { geocoding_status: 'failed', boundary_checked_at: null }))) return;
  // Deliberately unscoped, unlike a re-match: an unplaceable address invalidates every
  // geometry-derived row, not just the layers the workspace currently requires.
  await applyHouseholdMatches(db, hh.tenant_id, hh.id, []);
}

/**
 * Mark a household failed because its lookup job gave up, so the user sees it and can
 * try again. Only while it is still waiting and no other lookup is queued: the address may
 * have been located or changed since.
 */
export async function markGeocodingGivenUp(db: Kysely<Models>, tenantId: string, householdId: string): Promise<void> {
  const waiting = await waitingHousehold(db, tenantId, householdId);
  if (!waiting || (await hasWaitingGeocodeJob(db, tenantId, householdId))) return;
  await markGeocodingFailed(db, waiting);
}
