import type { Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models, TypeTenantId } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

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
    return this.transaction().execute(async (trx) => {
      const target = (await this.getOneBy(
        'id',
        { tenant_id: input.tenant_id as TypeTenantId<'households'>, value: input.target_id },
        trx,
      )) as Selectable<Models['households']>;
      const source = (await this.getOneBy(
        'id',
        { tenant_id: input.tenant_id as TypeTenantId<'households'>, value: input.source_id },
        trx,
      )) as Selectable<Models['households']>;

      if (!target || !source) {
        throw new Error('Target or Source household not found');
      }

      const ctx: HouseholdMergeContext = { input, target, source };

      await this.fillBlankFieldsOnTarget(trx, ctx);
      await transferTags(trx, ctx);
      await transferLists(trx, ctx);
      await reassignResidents(trx, ctx);
      await copyBoundaryDistricts(trx, ctx);
      await repointCanvassingRows(trx, ctx);
      await mergeDeliveryRequests(trx, ctx);
      await repointUserActivity(trx, ctx);

      // 9. Delete source household
      await this.delete({ tenant_id: input.tenant_id, id: input.source_id }, trx);

      return { success: true };
    });
  }

  /** Fills the kept household's blank fields from the merged-away household. Must run inside the merge transaction. */
  private async fillBlankFieldsOnTarget(
    trx: Transaction<Models>,
    { input, target, source }: HouseholdMergeContext,
  ): Promise<void> {
    // 1. Merge fields (copy null/empty fields from source to target)
    const targetUpdate: Record<string, unknown> = {};
    const fields = [
      'apt',
      'street_num',
      'street1',
      'street2',
      'city',
      'state',
      'zip',
      'country',
      'home_phone',
      'notes',
    ] as const;

    for (const field of fields) {
      const targetVal = target[field];
      const sourceVal = source[field];
      if (
        (targetVal == null || String(targetVal).trim() === '') &&
        sourceVal != null &&
        String(sourceVal).trim() !== ''
      ) {
        targetUpdate[field] = sourceVal;
      }
    }

    // `file_id` names the import that created a household, and deleting that import can delete every
    // household carrying its id. So the kept household never takes the other one's id, and keeps its
    // own only when both came from the same import. The person merge follows the same rule.
    if (target.file_id != null && (source.file_id == null || String(source.file_id) !== String(target.file_id))) {
      targetUpdate['file_id'] = null;
    }

    if (Object.keys(targetUpdate).length > 0) {
      targetUpdate['updatedby_id'] = input.user_id;
      targetUpdate['updated_at'] = sql`now()`;
      await this.update({ tenant_id: input.tenant_id, id: input.target_id, row: targetUpdate }, trx);
    }
  }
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
    INSERT INTO household_districts (tenant_id, household_id, set_id, name, code, matched_at)
    SELECT tenant_id, ${input.target_id}, set_id, name, code, matched_at
    FROM household_districts
    WHERE tenant_id = ${input.tenant_id} AND household_id = ${input.source_id}
    ON CONFLICT (household_id, set_id) DO NOTHING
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
  const targetOpenRows = await trx
    .selectFrom('delivery_requests')
    .select('purpose')
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.target_id)
    .where('status', 'in', ['new', 'approved'])
    .execute();
  const collidingPurposes = [...new Set(targetOpenRows.map((r) => r.purpose))];
  if (collidingPurposes.length > 0) {
    await trx
      .updateTable('delivery_requests')
      .set({
        status: 'declined',
        skip_reason: 'Household records merged — the surviving household already has an open request of this kind',
        updated_at: sql`now()`,
        updatedby_id: input.user_id,
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('household_id', '=', input.source_id)
      .where('purpose', 'in', collidingPurposes)
      .where('status', 'in', ['new', 'approved'])
      .execute();
  }
  await trx
    .updateTable('delivery_requests')
    .set({ household_id: input.target_id, updated_at: sql`now()`, updatedby_id: input.user_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', input.source_id)
    .execute();
}

/** Moves the merged-away household's activity log entries to the kept household. */
async function repointUserActivity(trx: Transaction<Models>, { input }: HouseholdMergeContext): Promise<void> {
  // 8b. user_activity keys history by a plain (entity, entity_id) text pair with no foreign
  // key, so the source address's logged visits and notes would keep naming an id that no
  // longer exists and become unreachable from either record. Re-point them onto the survivor.
  await trx
    .updateTable('user_activity')
    .set({ entity_id: String(input.target_id), updated_at: sql`now()`, updatedby_id: input.user_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('entity', '=', 'households')
    .where('entity_id', '=', String(input.source_id))
    .execute();
}
