import type { Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import {
  fingerprintFull,
  fingerprintGeocodeRequest,
  fingerprintStreet,
  isBlankAddress,
  isIncompleteAddress,
} from '../../../lib/address-normalize';
import { BaseRepository } from '../../../lib/base.repo';
import { enqueueGeocodeJobs } from '../../../lib/gis/geocode-queue';
import { assertDifferentRecords, KEEP_DELIVERY_TIME, pickMergePair } from '../../../lib/merge-pair';
import { CLEARED, CONVERSATION } from '../../../lib/undone-knock';

/** Who is merging what: the tenant, the household kept (target), the one merged away (source), the acting user. */
interface HouseholdMergeIds {
  tenant_id: string;
  target_id: string;
  source_id: string;
  user_id: string;
}

/**
 * What every step of a household merge reads. Built once at the start of the merge transaction and
 * never changed: no step writes to it.
 */
interface HouseholdMergeContext {
  readonly input: Readonly<HouseholdMergeIds>;
  /** The kept household's row as it was when the merge started, before any step changed it. */
  readonly target: Readonly<Selectable<Models['households']>>;
  /** The merged-away household's row as it was when the merge started. */
  readonly source: Readonly<Selectable<Models['households']>>;
}

const ADDRESS_FIELDS = ['apt', 'street_num', 'street1', 'street2', 'city', 'state', 'zip', 'country'] as const;

/** Filling one of these makes it another address. The other fields only complete the same one. */
const BUILDING_FIELDS: readonly (typeof ADDRESS_FIELDS)[number][] = ['street_num', 'street1', 'street2', 'city'];

type AddressFields = Partial<Record<(typeof ADDRESS_FIELDS)[number], string | null>>;

/** Where the kept household is on the map after the merge has filled its blank address fields. */
type MergedLocation =
  /** Its own position still holds, or it has none for a reason the merge does not change. */
  | 'own'
  /** The address is now the merged-away household's, which has been located. */
  | 'source'
  /** The address is a new one, or was never located: it has to be looked up. */
  | 'lookup';

export class HouseholdsMergeRepo extends BaseRepository<'households'> {
  constructor() {
    super('households');
  }

  /**
   * Merges the source household into the target household in one transaction. The steps run in a
   * fixed order: a step that drops or closes a colliding row runs before the update that would
   * otherwise break a unique key, and the source household is deleted only after every row naming
   * it has moved. Every step lives in this file, below this method:
   * `merge-household-references.spec.ts` reads the file from this method down and fails if a table
   * that names a household is not mentioned.
   */
  public async mergeHouseholds(input: {
    tenant_id: string;
    target_id: string;
    source_id: string;
    user_id: string;
  }): Promise<{ success: boolean }> {
    assertDifferentRecords(input, 'household');
    return this.transaction().execute(async (trx) => {
      const locked = await trx
        .selectFrom('households')
        .selectAll()
        .where('tenant_id', '=', input.tenant_id)
        .where('id', 'in', [input.target_id, input.source_id])
        .orderBy('id')
        .forUpdate()
        .execute();
      const { target, source } = pickMergePair(locked, input, 'household');

      const ctx: HouseholdMergeContext = { input, target, source };

      await this.fillBlankFieldsOnTarget(trx, ctx);
      await transferTags(trx, ctx);
      await transferLists(trx, ctx);
      await markResidentsOfUnmarkedRecord(trx, ctx);
      await reassignResidents(trx, ctx);
      await copyBoundaryDistricts(trx, ctx);
      await deleteUndoneDoorResults(trx, ctx);
      await repointCanvassingRows(trx, ctx);
      await mergeDeliveryRequests(trx, ctx);
      await repointUserActivity(trx, ctx);

      // 9. Delete source household
      await this.delete({ tenant_id: input.tenant_id, id: input.source_id }, trx);

      return { success: true };
    });
  }

  /**
   * Fills the kept household's blank fields from the merged-away household. When that changes the
   * address, the position on the map, the stored address keys and the electoral areas follow it. Must
   * run inside the merge transaction, before the electoral areas are copied.
   */
  private async fillBlankFieldsOnTarget(
    trx: Transaction<Models>,
    { input, target, source }: HouseholdMergeContext,
  ): Promise<void> {
    // 1. Merge fields (copy null/empty fields from source to target)
    const targetUpdate: Record<string, unknown> = {};
    const address: AddressFields = {};

    for (const field of [...ADDRESS_FIELDS, 'home_phone', 'notes'] as const) {
      const targetVal = target[field];
      const sourceVal = source[field];
      if (
        (targetVal == null || String(targetVal).trim() === '') &&
        sourceVal != null &&
        String(sourceVal).trim() !== ''
      ) {
        targetUpdate[field] = sourceVal;
        if (field !== 'home_phone' && field !== 'notes') address[field] = sourceVal;
      }
    }

    const merged = { ...target, ...address };
    const location = locationAfterMerge(target, source, address);
    if (Object.keys(address).length > 0) {
      // Imports and forms find a household by these keys.
      targetUpdate['address_fp_street'] = fingerprintStreet(merged);
      targetUpdate['address_fp_full'] = fingerprintFull(merged);
    }
    if (location === 'source') {
      targetUpdate['lat'] = source.lat;
      targetUpdate['lng'] = source.lng;
      targetUpdate['formatted_address'] = source.formatted_address;
      targetUpdate['type'] = source.type;
      targetUpdate['geocoding_status'] = source.geocoding_status;
      targetUpdate['boundary_checked_at'] = source.boundary_checked_at;
      await clearMappedAreas(trx, input.tenant_id, [input.target_id]);
    } else if (location === 'lookup') {
      targetUpdate['lat'] = null;
      targetUpdate['lng'] = null;
      targetUpdate['formatted_address'] = null;
      targetUpdate['type'] = null;
      targetUpdate['boundary_checked_at'] = null;
      targetUpdate['geocoding_status'] = isBlankAddress(merged) || isIncompleteAddress(merged) ? 'failed' : 'pending';
      // Neither household's areas are known to be right for the new address.
      await clearMappedAreas(trx, input.tenant_id, [input.target_id, input.source_id]);
    }

    // `file_id` names the import that created a household, and deleting that import can delete every
    // household carrying its id. So the kept household never takes the other one's id, and keeps its
    // own only when both came from the same import. The person merge follows the same rule.
    if (target.file_id != null && (source.file_id == null || String(source.file_id) !== String(target.file_id))) {
      targetUpdate['file_id'] = null;
    }

    // Both records are the same home, so it stays do-not-contact when either was. The earliest mark is
    // kept with its name.
    const marks = [target, source]
      .filter((household) => household.do_not_contact)
      .sort((a, b) => (a.do_not_contact_at?.getTime() ?? 0) - (b.do_not_contact_at?.getTime() ?? 0));
    if (marks[0] === source) {
      targetUpdate['do_not_contact'] = true;
      targetUpdate['do_not_contact_at'] = source.do_not_contact_at;
      targetUpdate['do_not_contact_by'] = source.do_not_contact_by;
    }

    if (Object.keys(targetUpdate).length > 0) {
      targetUpdate['updatedby_id'] = input.user_id;
      targetUpdate['updated_at'] = sql`now()`;
      await this.update({ tenant_id: input.tenant_id, id: input.target_id, row: targetUpdate }, trx);
    }
    if (targetUpdate['geocoding_status'] === 'pending') {
      await enqueueGeocodeJobs(trx, input.tenant_id, [input.target_id]);
    }
  }
}

/** Decides what the merge does to the kept household's place on the map. `filled` holds the address fields it takes over. */
function locationAfterMerge(
  target: HouseholdMergeContext['target'],
  source: HouseholdMergeContext['source'],
  filled: AddressFields,
): MergedLocation {
  const isLocated = (household: HouseholdMergeContext['target']): boolean =>
    household.geocoding_status === 'success' && household.lat != null && household.lng != null;
  const address = fingerprintGeocodeRequest({ ...target, ...filled });
  const sameAddress = address === fingerprintGeocodeRequest(target);

  if (sameAddress && isLocated(target)) return 'own';
  if (address !== null && address === fingerprintGeocodeRequest(source) && isLocated(source)) return 'source';
  if (sameAddress) return 'own';
  // A postal code or a province added to an address that was found does not move the building.
  if (isLocated(target) && !BUILDING_FIELDS.some((field) => filled[field] != null)) return 'own';
  return 'lookup';
}

/**
 * Deletes the electoral areas of these households that came from a map, because the position they came
 * from no longer holds. Areas named by an import stay: no map can give them back.
 */
async function clearMappedAreas(trx: Transaction<Models>, tenant_id: string, household_ids: string[]): Promise<void> {
  await trx
    .deleteFrom('household_districts')
    .where('tenant_id', '=', tenant_id)
    .where('household_id', 'in', household_ids)
    .where('set_id', 'in', (eb) =>
      eb.selectFrom('boundary_sets').select('id').where('tenant_id', '=', tenant_id).where('source', '<>', 'import'),
    )
    .execute();
}

/** Copies the tags the kept household lacks from the merged-away household, then deletes the latter's tag rows. */
async function transferTags(trx: Transaction<Models>, { input }: HouseholdMergeContext): Promise<void> {
  // 2. Transfer tags (map_households_tags)
  const targetTags = await trx
    .selectFrom('map_households_tags')
    .select('tag_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.target_id)
    .execute();
  const targetTagIds = new Set(targetTags.map((t) => String(t.tag_id)));

  const sourceTags = await trx
    .selectFrom('map_households_tags')
    .select(['tag_id'])
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.source_id)
    .execute();

  for (const st of sourceTags) {
    const tagIdStr = String(st.tag_id);
    if (!targetTagIds.has(tagIdStr)) {
      await trx
        .insertInto('map_households_tags')
        .values({
          tenant_id: input.tenant_id,
          household_id: input.target_id,
          tag_id: st.tag_id,
          createdby_id: input.user_id,
          updatedby_id: input.user_id,
        })
        .execute();
    }
  }
  await trx
    .deleteFrom('map_households_tags')
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.source_id)
    .execute();
}

/** Adds the kept household to the lists only the merged-away household was on, then deletes the latter's list rows. */
async function transferLists(trx: Transaction<Models>, { input }: HouseholdMergeContext): Promise<void> {
  // 3. Transfer lists (map_lists_households)
  const targetLists = await trx
    .selectFrom('map_lists_households')
    .select('list_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.target_id)
    .execute();
  const targetListIds = new Set(targetLists.map((l) => String(l.list_id)));

  const sourceLists = await trx
    .selectFrom('map_lists_households')
    .select(['list_id'])
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.source_id)
    .execute();

  for (const sl of sourceLists) {
    if (!targetListIds.has(String(sl.list_id))) {
      await trx
        .insertInto('map_lists_households')
        .values({
          tenant_id: input.tenant_id,
          household_id: input.target_id,
          list_id: sl.list_id,
          createdby_id: input.user_id,
          updatedby_id: input.user_id,
        })
        .execute();
    }
  }
  await trx
    .deleteFrom('map_lists_households')
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.source_id)
    .execute();
}

/**
 * "Do not contact" on a household covers everyone who lives there, and letters, emails and calls are
 * decided by person. When only one of the two records has the mark, the people of the other record get
 * it here, on every channel. The people of the marked record keep what they have: staff may have taken
 * the mark off one of them. Must run before the residents move, while it is known who lived where.
 */
async function markResidentsOfUnmarkedRecord(
  trx: Transaction<Models>,
  { input, target, source }: HouseholdMergeContext,
): Promise<void> {
  if (target.do_not_contact === source.do_not_contact) return;
  await trx
    .updateTable('persons')
    .set({
      do_not_contact: true,
      do_not_contact_channels: null,
      updated_at: sql`now()`,
      updatedby_id: input.user_id,
    })
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', target.do_not_contact ? input.source_id : input.target_id)
    .where((eb) => eb.or([eb('do_not_contact', '=', false), eb('do_not_contact_channels', 'is not', null)]))
    .execute();
}

/** Moves the people living in the merged-away household to the kept household. */
async function reassignResidents(trx: Transaction<Models>, { input }: HouseholdMergeContext): Promise<void> {
  // 4. Reassign people (persons.household_id)
  await trx
    .updateTable('persons')
    .set({ household_id: input.target_id, updated_at: sql`now()`, updatedby_id: input.user_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.source_id)
    .execute();
}

/**
 * Copies the merged-away household's boundary-area rows to the kept household for every boundary
 * set where the kept household has none. The originals go when the merged-away household is deleted.
 */
async function copyBoundaryDistricts(trx: Transaction<Models>, { input }: HouseholdMergeContext): Promise<void> {
  // 5. Move the source's boundary rows (household_districts) to the target wherever the
  // target has no row for that set yet. Without this the FK cascade on the source delete
  // below silently drops them — including rows against an `import`-sourced boundary set,
  // whose area names arrived in a spreadsheet and cannot be recomputed from any polygon.
  await sql`
    INSERT INTO household_districts (tenant_id, household_id, set_id, name, code, unconfirmed, matched_at)
    SELECT tenant_id, ${input.target_id}, set_id, name, code, unconfirmed, matched_at
    FROM household_districts
    WHERE tenant_id = ${input.tenant_id} AND household_id = ${input.source_id}
    ON CONFLICT (household_id, set_id) DO NOTHING
  `.execute(trx);
}

/**
 * An undo takes back the earlier outcomes of its door. After the merge the two doors are one, so an undo
 * made at one of them would also take back the results of the other. On every turf where both
 * households have knocks, each household's undos are deleted together with the results they took back.
 * Surveys, and results recorded for a resident, are not affected by an undo and stay. Must run before
 * the knocks move.
 */
async function deleteUndoneDoorResults(trx: Transaction<Models>, { input }: HouseholdMergeContext): Promise<void> {
  await sql`
    WITH shared AS (
      SELECT turf_id
      FROM turf_knocks
      WHERE tenant_id = ${input.tenant_id} AND household_id IN (${input.target_id}, ${input.source_id})
      GROUP BY turf_id
      HAVING count(DISTINCT household_id) = 2
    ), last_undo AS (
      SELECT DISTINCT ON (turf_id, household_id) turf_id, household_id, knocked_at, id
      FROM turf_knocks
      WHERE tenant_id = ${input.tenant_id}
        AND household_id IN (${input.target_id}, ${input.source_id})
        AND turf_id IN (SELECT turf_id FROM shared)
        AND outcome = ${CLEARED}
      ORDER BY turf_id, household_id, knocked_at DESC, id DESC
    )
    DELETE FROM turf_knocks AS knock
    USING last_undo
    WHERE knock.tenant_id = ${input.tenant_id}
      AND knock.turf_id = last_undo.turf_id
      AND knock.household_id = last_undo.household_id
      AND (
        knock.outcome = ${CLEARED}
        OR (
          knock.person_id IS NULL
          AND knock.outcome <> ${CONVERSATION}
          AND (knock.knocked_at, knock.id) < (last_undo.knocked_at, last_undo.id)
        )
      )
  `.execute(trx);
}

/**
 * Canvassing rows. Moves the knocks, then the turf memberships: a membership in a turf the kept
 * household is already in is deleted first, because moving it would break the primary key.
 */
async function repointCanvassingRows(trx: Transaction<Models>, { input }: HouseholdMergeContext): Promise<void> {
  // 6. Re-point the canvassing rows. turf_knocks.household_id and turf_households.household_id
  // are both ON DELETE CASCADE on households(id), so the source delete below would erase every
  // knock ever recorded at that door and drop the address out of the turf it belongs to —
  // silent loss of field history that no other step restores. Same class of re-pointing the
  // PERSON merge does for its child rows.
  //
  // turf_knocks: the only unique key is uq_turf_knocks_client
  // (tenant_id, turf_id, client_knock_id) WHERE client_knock_id IS NOT NULL. The household is
  // not part of that key, so a plain re-point cannot collide.
  await trx
    .updateTable('turf_knocks')
    .set({ household_id: input.target_id, updated_at: sql`now()`, updatedby_id: input.user_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.source_id)
    .execute();

  // 7. turf_households: primary key (tenant_id, turf_id, household_id). Where the target is
  // already in the same turf, re-pointing the source's row would violate that key, so the
  // source's membership row is deleted instead and the target's own row (with its own
  // walk_order) survives. Memberships in turfs the target is not in move across normally.
  const targetTurfs = await trx
    .selectFrom('turf_households')
    .select('turf_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.target_id)
    .execute();
  const targetTurfIds = targetTurfs.map((r) => String(r.turf_id));
  if (targetTurfIds.length > 0) {
    await trx
      .deleteFrom('turf_households')
      .where('tenant_id', '=', input.tenant_id)
      .where('household_id', '=', input.source_id)
      .where('turf_id', 'in', targetTurfIds)
      .execute();
  }
  await trx
    .updateTable('turf_households')
    .set({ household_id: input.target_id, updated_at: sql`now()`, updatedby_id: input.user_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.source_id)
    .execute();
}

/**
 * Delivery requests. Declines the merged-away household's open request of any kind the kept
 * household already has open, then moves all of its requests to the kept household.
 *
 * When an outing carries the declined request, the kept request takes its place in that outing, unless
 * it is already in another one. An outing that then carries nothing for the kept household loses the
 * door. Must run after the turf doors have moved.
 */
async function mergeDeliveryRequests(trx: Transaction<Models>, { input }: HouseholdMergeContext): Promise<void> {
  // 8. delivery_requests.household_id is also ON DELETE CASCADE, so sign/flyer requests at the
  // source address would vanish with it. uq_delivery_requests_open_per_household_purpose is a
  // partial unique index on (tenant_id, household_id, purpose) WHERE status IN
  // ('new','approved'), so only one OPEN request OF EACH KIND may point at the surviving
  // household. For each purpose where both households hold an open request, the target's stays
  // open and the source's is declined first, with the reason recorded — that moves it out of
  // the partial index while keeping the row as history. A source request whose purpose the
  // target does not hold open moves across untouched, as do delivered/declined rows.
  const open = await trx
    .selectFrom('delivery_requests')
    .select(['id', 'household_id', 'campaign_id', 'purpose', 'turf_id', 'skip_reason'])
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', 'in', [input.target_id, input.source_id])
    .where('status', 'in', ['new', 'approved'])
    .orderBy('id')
    .forUpdate()
    .execute();
  const belongsTo = (householdId: string) => (request: (typeof open)[number]) =>
    BigInt(request.household_id) === BigInt(householdId);
  const keptByPurpose = new Map(open.filter(belongsTo(input.target_id)).map((request) => [request.purpose, request]));
  const releasedTurfIds: string[] = [];
  for (const declined of open.filter(belongsTo(input.source_id))) {
    const kept = keptByPurpose.get(declined.purpose);
    if (!kept) continue;
    await trx
      .updateTable('delivery_requests')
      .set({
        status: 'declined',
        skip_reason: 'Household records merged — the surviving household already has an open request of this kind',
        turf_id: null,
        updated_at: sql`now()`,
        updatedby_id: input.user_id,
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', declined.id)
      .execute();
    if (declined.turf_id == null) continue;
    if (kept.turf_id != null || String(kept.campaign_id) !== String(declined.campaign_id)) {
      releasedTurfIds.push(declined.turf_id);
      continue;
    }
    await trx
      .updateTable('delivery_requests')
      .set({
        // An outing carries approved requests only.
        status: 'approved',
        turf_id: declined.turf_id,
        skip_reason: kept.skip_reason ?? declined.skip_reason,
        updated_at: sql`now()`,
        updatedby_id: input.user_id,
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', kept.id)
      .execute();
  }
  await trx
    .updateTable('delivery_requests')
    .set({
      household_id: input.target_id,
      delivered_at: KEEP_DELIVERY_TIME,
      updated_at: sql`now()`,
      updatedby_id: input.user_id,
    })
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.source_id)
    .execute();
  if (releasedTurfIds.length === 0) return;
  await trx
    .deleteFrom('turf_households')
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.target_id)
    .where('turf_id', 'in', releasedTurfIds)
    .where(({ eb, not, exists }) =>
      not(
        exists(
          eb
            .selectFrom('delivery_requests')
            .select('delivery_requests.id')
            .where('delivery_requests.tenant_id', '=', input.tenant_id)
            .where('delivery_requests.household_id', '=', input.target_id)
            .whereRef('delivery_requests.turf_id', '=', 'turf_households.turf_id'),
        ),
      ),
    )
    .execute();
}

/** Moves the merged-away household's activity log entries to the kept household. */
async function repointUserActivity(
  trx: Transaction<Models>,
  { input, target, source }: HouseholdMergeContext,
): Promise<void> {
  // 8b. user_activity keys history by a plain (entity, entity_id) text pair with no foreign
  // key, so the source address's logged visits and notes would keep naming an id that no
  // longer exists and become unreachable from either record. Re-point them onto the survivor.
  // Older entries carry the singular name.
  await trx
    .updateTable('user_activity')
    .set({ entity_id: String(target.id), updated_at: sql`now()`, updatedby_id: input.user_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('entity', 'in', ['household', 'households'])
    .where('entity_id', '=', String(source.id))
    .execute();
}
