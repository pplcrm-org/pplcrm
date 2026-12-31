import type { Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import { isMergedContactField, planContactMerge, readCustomFieldValues, slugAfterRename } from '@common';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { isBlankAddress } from '../../../lib/address-normalize';
import { BaseRepository } from '../../../lib/base.repo';
import { assertDifferentRecords, KEEP_DELIVERY_TIME, pickMergePair } from '../../../lib/merge-pair';
import { torontoDateString } from '../../../lib/pdf/pdf-common';
import { EmailOptOutsRepo } from '../../../lib/email-opt-outs.repo';
import {
  mergeCampaignPersonFacts,
  mergeEventRegistrations,
  mergeVolunteerShifts,
  mergeWorkflowEnrollments,
  type PersonMergeIds,
} from './merge-status-rows';

/**
 * What every step of a person merge reads. Built once at the start of the merge transaction and
 * never changed: no step writes to it.
 */
interface PersonMergeContext {
  /** The tenant, the person kept (target), the person merged away (source) and the acting user. */
  readonly input: Readonly<PersonMergeIds>;
  /** The kept person's row as it was when the merge started, before any step changed it. */
  readonly target: Readonly<Selectable<Models['persons']>>;
  /** The merged-away person's row as it was when the merge started. */
  readonly source: Readonly<Selectable<Models['persons']>>;
}

/**
 * The `persons` columns a merge copies from the merged-away person when the kept person has nothing
 * in them. Emails and phone numbers follow `planContactMerge`, which also uses the free second field. `persons.repo.spec.ts` fails when a column is neither here nor in its list of columns
 * left out on purpose.
 */
export const MERGE_FILLED_FIELDS = [
  'first_name',
  'middle_names',
  'last_name',
  'email',
  'email2',
  'mobile',
  'home_phone',
  'notes',
  'company_id',
  'volunteer_status',
  'staff_status',
  'deceased_at',
  'senior',
  'linkedin',
  'twitter',
  'facebook',
  'instagram',
  'assigned_to',
  'preferred_contact',
] as const;

export class PersonsMergeRepo extends BaseRepository<'persons'> {
  constructor() {
    super('persons');
  }

  /**
   * Merges the source person into the target person in one transaction. The steps run in a fixed
   * order: a step that drops or closes a colliding row runs before the update that would otherwise
   * break a unique key, and the source person is deleted only after every row naming it has moved.
   * Every step lives in this file, below this method: `merge-person-references.spec.ts` reads the
   * file from this method down and fails if a table that names a person is not mentioned.
   *
   * `onMerged` runs last, inside the transaction, with the merged-away person's row as it was before
   * the merge. What it writes is saved only if the merge is.
   */
  public async mergePersons(
    input: { tenant_id: string; target_id: string; source_id: string; user_id: string },
    onMerged?: (trx: Transaction<Models>, removed: Readonly<Selectable<Models['persons']>>) => Promise<void>,
  ) {
    assertDifferentRecords(input, 'person');
    return this.transaction().execute(async (trx) => {
      const locked = await trx
        .selectFrom('persons')
        .selectAll()
        .where('tenant_id', '=', input.tenant_id)
        .where('id', 'in', [input.target_id, input.source_id])
        .orderBy('id')
        .forUpdate()
        .execute();
      const { target, source } = pickMergePair(locked, input, 'person');

      const ctx: PersonMergeContext = { input, target, source };

      await this.fillBlankFieldsOnTarget(trx, ctx);
      await transferTags(trx, ctx);
      await transferLists(trx, ctx);
      await transferTeamMemberships(trx, ctx);
      await reassignTeamCaptaincy(trx, ctx);
      await cancelOutdatedStatements(trx, ctx);
      await repointRowsWithNoPerPersonUniqueness(trx, ctx);
      await closeAllButNewestOpenShift(trx, ctx);
      await repointCanvassShiftsAndPings(trx, ctx);

      // 7. Children keyed uniquely per person: one row has to go when both exist; re-point the rest.
      await mergeCampaignPersonFacts(trx, input);

      // Children with a status: when both people have a row, the stronger state is kept.
      await mergeEventRegistrations(trx, input);
      await mergeVolunteerShifts(trx, input);
      await mergeWorkflowEnrollments(trx, input);

      await mergeCompanionVolunteers(trx, ctx);
      await mergeTurfAssignments(trx, ctx);
      await mergeCampaignSubscriptions(trx, ctx);
      await mergeEmailOptOuts(trx, ctx);
      await repointPersonConnections(trx, ctx);
      await repointUserActivity(trx, ctx);

      // 10. Delete source person. Remaining references clean themselves up: the source's
      // potential_duplicates rows are ON DELETE CASCADE (stale groups are recomputed by the
      // duplicate-maintenance service), and dismissed_duplicate_groups carries no person FK.
      await this.delete({ tenant_id: input.tenant_id, id: input.source_id }, trx);

      await deleteSourceHouseholdIfEmpty(trx, ctx);
      await onMerged?.(trx, source);

      return { success: true };
    });
  }

  /**
   * Fills the kept person's blank fields from the merged-away person, the address included, clears an
   * import id the two do not share, and carries do-not-contact over. Must run inside the merge
   * transaction.
   */
  private async fillBlankFieldsOnTarget(trx: Transaction<Models>, ctx: PersonMergeContext): Promise<void> {
    const { input, target, source } = ctx;
    // 1. Merge fields (copy null/empty fields from source to target)
    const targetUpdate: Record<string, unknown> = {};
    for (const field of MERGE_FILLED_FIELDS) {
      if (isMergedContactField(field)) continue;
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

    const ownValues = readCustomFieldValues(target.custom_fields);
    const otherValues = readCustomFieldValues(source.custom_fields);
    if (Object.keys(otherValues).some((id) => ownValues[id] === undefined)) {
      targetUpdate['custom_fields'] = JSON.stringify({ ...otherValues, ...ownValues });
    }

    for (const { to, value } of planContactMerge(target, source).moved) {
      // Addresses are stored in lower case everywhere.
      targetUpdate[to] = to === 'email' || to === 'email2' ? value.toLowerCase() : value;
    }

    // A name that was blank until now also goes into the person's web address.
    Object.assign(targetUpdate, slugAfterRename(targetUpdate, target));

    if (await onlySourceHasAddress(trx, ctx)) targetUpdate['household_id'] = source.household_id;

    // `file_id` is deliberately NOT in the list above. It names the import that created a
    // person, and deleting that import with "also delete people" deletes every person carrying
    // its id (ImportsController.deleteImport). Copying it from the source therefore made an
    // older person deletable by an import that never created them (REVIEW9 DATA-5).
    //
    // The same loss ran the other way: when the imported row was the one kept, it kept the
    // import's id while now holding the older person's tags, lists and history. So the
    // survivor keeps an import's id only when both rows came from that same import; in every
    // other case it holds data from outside that import and is attributed to no import.
    if (target.file_id != null && (source.file_id == null || String(source.file_id) !== String(target.file_id))) {
      targetUpdate['file_id'] = null;
    }

    // Do-not-contact carries over — a merge must never make someone MORE contactable.
    // Channels merge as a union; null means "all channels", so a union with null stays null.
    if (source.do_not_contact) {
      if (!target.do_not_contact) {
        targetUpdate['do_not_contact'] = true;
        targetUpdate['do_not_contact_channels'] = source.do_not_contact_channels ?? null;
      } else if (target.do_not_contact_channels != null) {
        targetUpdate['do_not_contact_channels'] =
          source.do_not_contact_channels == null
            ? null
            : Array.from(new Set([...target.do_not_contact_channels, ...source.do_not_contact_channels]));
      }
    }

    if (Object.keys(targetUpdate).length > 0) {
      // idx_persons_tenant_email_unique forbids two rows in a tenant holding the same
      // address, and the source row is only deleted at the end of this transaction — so
      // copying its email onto the target would collide with the source's own row and
      // roll the whole merge back. Free the address on the source first (it is about to
      // be deleted anyway).
      if (targetUpdate['email'] != null) {
        await this.update({ tenant_id: input.tenant_id, id: input.source_id, row: { email: null } }, trx);
      }
      targetUpdate['updatedby_id'] = input.user_id;
      targetUpdate['updated_at'] = sql`now()`;
      await this.update({ tenant_id: input.tenant_id, id: input.target_id, row: targetUpdate }, trx);
    }
  }
}

/**
 * True when the merged-away person has an address and the kept person has none: they are in the
 * workspace's placeholder household, or in another one with every address field blank (an import can
 * create one). A household's phone number is not read, because it is not an address. The kept person must then move, or the address is deleted with its household.
 */
async function onlySourceHasAddress(
  trx: Transaction<Models>,
  { input, target, source }: PersonMergeContext,
): Promise<boolean> {
  if (String(target.household_id) === String(source.household_id)) return false;
  const tenant = await trx
    .selectFrom('tenants')
    .select('placeholder_household_id')
    .where('id', '=', input.tenant_id)
    .executeTakeFirst();
  const households = await trx
    .selectFrom('households')
    .select(['id', 'street_num', 'street1', 'street2', 'apt', 'city', 'state', 'zip', 'country'])
    .where('tenant_id', '=', input.tenant_id)
    .where('id', 'in', [target.household_id, source.household_id])
    .execute();
  const hasAddress = (householdId: string): boolean => {
    if (String(tenant?.placeholder_household_id) === String(householdId)) return false;
    const household = households.find((row) => String(row.id) === String(householdId));
    return household != null && !isBlankAddress(household);
  };
  return hasAddress(source.household_id) && !hasAddress(target.household_id);
}

/** Copies the tags the kept person lacks from the merged-away person, then deletes the latter's tag rows. */
async function transferTags(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  // 2. Transfer tags (map_peoples_tags)
  const targetTags = await trx
    .selectFrom('map_peoples_tags')
    .select('tag_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.target_id)
    .execute();
  const targetTagIds = new Set(targetTags.map((t) => String(t.tag_id)));

  const sourceTags = await trx
    .selectFrom('map_peoples_tags')
    .select(['tag_id'])
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();

  for (const st of sourceTags) {
    const tagIdStr = String(st.tag_id);
    if (!targetTagIds.has(tagIdStr)) {
      await trx
        .insertInto('map_peoples_tags')
        .values({
          tenant_id: input.tenant_id,
          person_id: input.target_id,
          tag_id: st.tag_id,
          createdby_id: input.user_id,
          updatedby_id: input.user_id,
        })
        .execute();
    }
  }
  await trx
    .deleteFrom('map_peoples_tags')
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
}

/** Adds the kept person to the lists only the merged-away person was on, then deletes the latter's list rows. */
async function transferLists(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  // 3. Transfer lists (map_lists_persons)
  const targetLists = await trx
    .selectFrom('map_lists_persons')
    .select('list_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.target_id)
    .execute();
  const targetListIds = new Set(targetLists.map((l) => String(l.list_id)));

  const sourceLists = await trx
    .selectFrom('map_lists_persons')
    .select(['list_id'])
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();

  for (const sl of sourceLists) {
    if (!targetListIds.has(String(sl.list_id))) {
      await trx
        .insertInto('map_lists_persons')
        .values({
          tenant_id: input.tenant_id,
          person_id: input.target_id,
          list_id: sl.list_id,
          createdby_id: input.user_id,
          updatedby_id: input.user_id,
        })
        .execute();
    }
  }
  await trx
    .deleteFrom('map_lists_persons')
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
}

/** Adds the kept person to the teams only the merged-away person was on, then deletes the latter's team rows. */
async function transferTeamMemberships(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  // 4. Transfer teams (map_teams_persons)
  const targetTeams = await trx
    .selectFrom('map_teams_persons')
    .select('team_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.target_id)
    .execute();
  const targetTeamIds = new Set(targetTeams.map((t) => String(t.team_id)));

  const sourceTeams = await trx
    .selectFrom('map_teams_persons')
    .select(['team_id'])
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();

  for (const st of sourceTeams) {
    if (!targetTeamIds.has(String(st.team_id))) {
      await trx
        .insertInto('map_teams_persons')
        .values({
          tenant_id: input.tenant_id,
          person_id: input.target_id,
          team_id: st.team_id,
          createdby_id: input.user_id,
          updatedby_id: input.user_id,
        })
        .execute();
    }
  }
  await trx
    .deleteFrom('map_teams_persons')
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
}

/** Makes the kept person captain of every team the merged-away person captained. */
async function reassignTeamCaptaincy(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  // 5. Reassign captaincy if source was captain of any team
  await trx
    .updateTable('teams')
    .set({ team_captain_id: input.target_id, updated_at: sql`now()`, updatedby_id: input.user_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('team_captain_id', '=', input.source_id)
    .execute();
}

/**
 * Cancels the issued year-end statements that the merge makes wrong, so that running the year again
 * writes one statement with both people's gifts. Must run before the gifts and the receipts move:
 * the affected years are read from the merged-away person, and issued statements are unique per
 * person and year.
 *
 * - The merged-away person's statement: the donor it was written for no longer exists.
 * - The kept person's statement for a year in which the merged-away person has gifts or a statement:
 *   it does not list those gifts, and the year-end run skips a donor who still has a statement.
 *
 * Official tax receipts (per_gift, cumulative) are numbered and are never cancelled here. A year for
 * which either person holds an issued cumulative receipt is skipped by the year-end run, so a cancelled
 * statement would not be replaced. In such a year a statement is cancelled only when both people have
 * one, and then it is the merged-away person's.
 */
async function cancelOutdatedStatements(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  const gifts = await trx
    .selectFrom('donations')
    .select('created_at')
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .where('status', '=', 'succeeded')
    .execute();
  // The year a statement counts a gift in: its calendar year in Toronto.
  const giftYears = [...new Set(gifts.map((gift) => Number(torontoDateString(gift.created_at).slice(0, 4))))];
  await sql`
    WITH issued AS (
      SELECT id, person_id, kind, coalesce(coverage_year, year) AS covered_year
      FROM donation_receipts
      WHERE tenant_id = ${input.tenant_id}
        AND person_id IN (${input.target_id}, ${input.source_id})
        AND kind IN ('statement', 'cumulative')
        AND status = 'issued'
    ), affected AS (
      SELECT covered_year FROM issued WHERE kind = 'statement' AND person_id = ${input.source_id}
      UNION
      SELECT unnest(${giftYears}::int[])
    )
    UPDATE donation_receipts
    SET status = 'cancelled',
        cancelled_reason = 'Donor records merged — rerun year-end statements',
        cancelled_at = now(),
        cancelled_by = ${input.user_id},
        updated_at = now(),
        updatedby_id = ${input.user_id}
    WHERE tenant_id = ${input.tenant_id}
      AND id IN (
        SELECT statement.id
        FROM issued AS statement
        JOIN affected USING (covered_year)
        WHERE statement.kind = 'statement'
          AND (
            NOT EXISTS (
              SELECT 1 FROM issued AS receipt
              WHERE receipt.kind = 'cumulative' AND receipt.covered_year = statement.covered_year
            )
            OR (
              statement.person_id = ${input.source_id}
              AND EXISTS (
                SELECT 1 FROM issued AS other
                WHERE other.kind = 'statement'
                  AND other.person_id = ${input.target_id}
                  AND other.covered_year = statement.covered_year
              )
            )
          )
      )
  `.execute(trx);
}

/**
 * Moves the rows that name the merged-away person and have no per-person unique key: donations,
 * pledges, receipts, giving-portal links, delivery requests and routes, knocks, form submissions, tasks,
 * workflow runs and street claims. A plain update each, in this order.
 */
async function repointRowsWithNoPerPersonUniqueness(
  trx: Transaction<Models>,
  { input }: PersonMergeContext,
): Promise<void> {
  // 6. Re-point child rows with no per-person uniqueness constraint. Without this,
  // deleting the source would SET NULL (donations, donation_pledges, delivery_requests,
  // delivery_routes.volunteer_person_id, tasks, turf_knocks) or CASCADE-delete
  // (form_submissions) this history — silent data loss. workflow_runs.person_id and
  // turf_segment_claims.volunteer_person_id carry NO foreign key at all, so nothing in
  // the database would even null them: they would keep pointing at a row that is gone.
  await trx
    .updateTable('donations')
    .set({ person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  await trx
    .updateTable('donation_pledges')
    .set({ person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  // The donor name and address printed on an issued receipt are a frozen snapshot and stay as issued.
  await trx
    .updateTable('donation_receipts')
    .set({ person_id: input.target_id, updatedby_id: input.user_id, updated_at: sql`now()` })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  // Giving-portal links follow the surviving person — without this the composite person FK
  // would either reject the source delete or (via CASCADE) silently kill the donor's links.
  await trx
    .updateTable('donor_portal_links')
    .set({ person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  await trx
    .updateTable('delivery_requests')
    .set({ person_id: input.target_id, delivered_at: KEEP_DELIVERY_TIME })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  // The volunteer who handed the item over.
  await trx
    .updateTable('delivery_requests')
    .set({ delivered_by_person_id: input.target_id, delivered_at: KEEP_DELIVERY_TIME })
    .where('tenant_id', '=', input.tenant_id)
    .where('delivered_by_person_id', '=', input.source_id)
    .execute();
  await trx
    .updateTable('delivery_routes')
    .set({ volunteer_person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('volunteer_person_id', '=', input.source_id)
    .execute();
  await trx
    .updateTable('turf_knocks')
    .set({ person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  await trx
    .updateTable('form_submissions')
    .set({ person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  await trx
    .updateTable('tasks')
    .set({ person_id: input.target_id, updatedby_id: input.user_id, updated_at: sql`now()` })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  // workflow_runs has no updatedby_id/updated_at columns — it is an append-only log.
  await trx
    .updateTable('workflow_runs')
    .set({ person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  // The volunteer whose tablet sent a sign-up sheet entry (provenance of the response and of an entry
  // waiting for staff). Deleting the source would set both to null and lose who sent it.
  await trx
    .updateTable('form_submissions')
    .set({ volunteer_person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('volunteer_person_id', '=', input.source_id)
    .execute();
  await trx
    .updateTable('stall_review_entries')
    .set({ volunteer_person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('volunteer_person_id', '=', input.source_id)
    .execute();
  // turf_segment_claims is unique on (tenant_id, turf_id, assignment_id) where the claim
  // is still live — the volunteer is not part of that key, so a plain re-point is safe.
  await trx
    .updateTable('turf_segment_claims')
    .set({ volunteer_person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('volunteer_person_id', '=', input.source_id)
    .execute();
}

/**
 * A person has at most one open canvassing shift (a unique index holds this). When both people have
 * one, the shift used last stays open and the other is closed at its last activity, the way a shift
 * that nobody ended is closed.
 */
async function closeAllButNewestOpenShift(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  const open = await trx
    .selectFrom('canvass_shifts')
    .select('id')
    .where('tenant_id', '=', input.tenant_id)
    .where('volunteer_person_id', 'in', [input.target_id, input.source_id])
    .where('ended_at', 'is', null)
    .orderBy('last_activity_at', 'desc')
    .orderBy('id', 'desc')
    .forUpdate()
    .execute();
  const older = open.slice(1).map((shift) => shift.id);
  if (older.length === 0) return;
  await trx
    .updateTable('canvass_shifts')
    .set({ ended_at: sql`last_activity_at`, end_reason: 'timeout' })
    .where('tenant_id', '=', input.tenant_id)
    .where('id', 'in', older)
    .execute();
}

/** Moves the merged-away person's walked canvass shifts and location pings to the kept person. */
async function repointCanvassShiftsAndPings(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  // canvass_shifts / canvass_location_pings CASCADE-delete with the person, which would
  // silently erase walked-shift history (and tonight's live pings) on a merge. The one unique
  // key, one open shift per volunteer, was made safe by closeAllButNewestOpenShift.
  await trx
    .updateTable('canvass_shifts')
    .set({ volunteer_person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('volunteer_person_id', '=', input.source_id)
    .execute();
  await trx
    .updateTable('canvass_location_pings')
    .set({ volunteer_person_id: input.target_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('volunteer_person_id', '=', input.source_id)
    .execute();
}

/**
 * Companion volunteer access. When the kept person already has a volunteer row, the merged-away
 * person's row is deleted with its device sessions and approval tokens; otherwise that row moves over.
 */
async function mergeCompanionVolunteers(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  // companion_volunteers — unique (tenant_id, person_id), and unlike every other row
  // here it is an ACCESS GRANT: `status = 'approved'` is what lets someone open the
  // canvass/deliveries companion apps and read voter data. So the collision rule is
  // the target's row wins outright, and
  // deliberately NOT "whichever row is further along its lifecycle". Keeping the more
  // permissive row would let a merge hand out access nobody granted — a target whose
  // access was explicitly revoked would come back approved because the source happened
  // to be approved. The cost of choosing this direction is the mirror case: merging an
  // approved source into a target who was only ever invited takes companion access
  // away, and that volunteer has to verify a code again on the surviving record. That
  // is the safe direction to be wrong in, but it IS user-visible, so an admin merging
  // an active canvasser into another record should expect to re-approve them.
  const targetVolunteer = await trx
    .selectFrom('companion_volunteers')
    .select('id')
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.target_id)
    .executeTakeFirst();
  if (targetVolunteer) {
    // The source's volunteer row is about to go. Its device sessions and outstanding
    // approve-by-text tokens are keyed on that row's id and go with it.
    const sourceVolunteers = await trx
      .selectFrom('companion_volunteers')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.source_id)
      .execute();
    const sourceVolunteerIds = sourceVolunteers.map((v) => String(v.id));
    if (sourceVolunteerIds.length > 0) {
      await trx
        .deleteFrom('companion_sessions')
        .where('tenant_id', '=', input.tenant_id)
        .where('volunteer_id', 'in', sourceVolunteerIds)
        .execute();
      await trx
        .deleteFrom('companion_approval_tokens')
        .where('tenant_id', '=', input.tenant_id)
        .where('volunteer_id', 'in', sourceVolunteerIds)
        .execute();
      await trx
        .deleteFrom('companion_volunteers')
        .where('tenant_id', '=', input.tenant_id)
        .where('person_id', '=', input.source_id)
        .execute();
    }
  }
  // Only the source is a volunteer: move the row wholesale, which keeps its approval
  // state, its device sessions and its join-code provenance intact under the survivor.
  await trx
    .updateTable('companion_volunteers')
    .set({ person_id: input.target_id, updatedby_id: input.user_id, updated_at: sql`now()` })
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
}

/**
 * Turf assignments. Revokes the merged-away person's active assignment on any turf the kept person
 * is already actively assigned to, then moves all of that person's assignments to the kept person.
 */
async function mergeTurfAssignments(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  // turf_assignments.volunteer_person_id — partial unique index
  // uq_turf_assignments_active_volunteer (tenant_id, turf_id, volunteer_person_id)
  // WHERE status = 'active', added by 2026-07-28-turf-multiple-canvassers. Revoke rather
  // than delete the source's active row on a turf the target is already walking: that is
  // what the migration itself did to collapse duplicates, revoked rows fall outside the
  // partial index, and the assignment row is history worth keeping.
  const targetActiveTurfs = await trx
    .selectFrom('turf_assignments')
    .select('turf_id')
    .where('tenant_id', '=', input.tenant_id)
    .where('volunteer_person_id', '=', input.target_id)
    .where('status', '=', 'active')
    .execute();
  const targetActiveTurfIds = targetActiveTurfs.map((r) => String(r.turf_id));
  if (targetActiveTurfIds.length > 0) {
    await trx
      .updateTable('turf_assignments')
      .set({ status: 'revoked', updatedby_id: input.user_id, updated_at: sql`now()` })
      .where('tenant_id', '=', input.tenant_id)
      .where('volunteer_person_id', '=', input.source_id)
      .where('status', '=', 'active')
      .where('turf_id', 'in', targetActiveTurfIds)
      .execute();
  }
  await trx
    .updateTable('turf_assignments')
    .set({ volunteer_person_id: input.target_id, updatedby_id: input.user_id, updated_at: sql`now()` })
    .where('tenant_id', '=', input.tenant_id)
    .where('volunteer_person_id', '=', input.source_id)
    .execute();
}

/**
 * Campaign email subscriptions, one row per campaign per person. Moves the rows only the merged-away
 * person had; where both have one, keeps the kept person's row, unsubscribed if either was.
 */
async function mergeCampaignSubscriptions(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  // 8. campaign_subscriptions — unique (tenant_id, campaign_id, person_id). Keep the
  // target's row on collision, but consent is MOST-restrictive: if either record for a
  // campaign is unsubscribed, the surviving row must be unsubscribed. A merge must never
  // make someone more contactable.
  const targetSubs = await trx
    .selectFrom('campaign_subscriptions')
    .select(['id', 'campaign_id', 'status'])
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.target_id)
    .execute();
  const targetSubByCampaign = new Map(targetSubs.map((s) => [String(s.campaign_id), s]));
  const sourceSubs = await trx
    .selectFrom('campaign_subscriptions')
    .select(['id', 'campaign_id', 'status', 'unsubscribed_at'])
    .where('tenant_id', '=', input.tenant_id)
    .where('person_id', '=', input.source_id)
    .execute();
  for (const sub of sourceSubs) {
    const existing = targetSubByCampaign.get(String(sub.campaign_id));
    if (!existing) {
      await trx
        .updateTable('campaign_subscriptions')
        .set({ person_id: input.target_id, updatedby_id: input.user_id, updated_at: sql`now()` })
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', sub.id)
        .execute();
      continue;
    }
    if (sub.status === 'unsubscribed' && existing.status !== 'unsubscribed') {
      await trx
        .updateTable('campaign_subscriptions')
        .set({
          status: 'unsubscribed',
          unsubscribed_at: sub.unsubscribed_at ?? sql`now()`,
          updatedby_id: input.user_id,
          updated_at: sql`now()`,
        })
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', existing.id)
        .execute();
    }
    await trx
      .deleteFrom('campaign_subscriptions')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', sub.id)
      .execute();
  }
}

/**
 * The unsubscribe from all email. If either contact had one in force, the kept person has it too, for the
 * addresses of both, and no campaign may count them as subscribed. The merged-away person's own rows in
 * `email_opt_outs` lose their person when it is deleted and keep protecting the address.
 */
async function mergeEmailOptOuts(
  trx: Transaction<Models>,
  { input, target, source }: PersonMergeContext,
): Promise<void> {
  await new EmailOptOutsRepo().combine({ tenant_id: input.tenant_id, kept: target, merged: source }, trx);
}

/**
 * Person-to-person connections, both directions. Deletes an edge that would join the kept person to
 * itself or repeat an edge the kept person already has, and moves the rest. Of two mutual edges that
 * join the same two people from opposite sides, the older one is kept.
 */
async function repointPersonConnections(trx: Transaction<Models>, { input }: PersonMergeContext): Promise<void> {
  // 9. person_connections — re-point both edge directions. Drop edges that would become a
  // self-loop (source connected to target) or collide with an identical existing target
  // edge (unique on tenant/from/to/relation_type; CHECK forbids from = to).
  const targetFromEdges = await trx
    .selectFrom('person_connections')
    .select(['to_person_id', 'relation_type'])
    .where('tenant_id', '=', input.tenant_id)
    .where('from_person_id', '=', input.target_id)
    .execute();
  const targetFromKeys = new Set(targetFromEdges.map((e) => `${String(e.to_person_id)}|${e.relation_type}`));
  const sourceFromEdges = await trx
    .selectFrom('person_connections')
    .select(['id', 'to_person_id', 'relation_type'])
    .where('tenant_id', '=', input.tenant_id)
    .where('from_person_id', '=', input.source_id)
    .execute();
  for (const edge of sourceFromEdges) {
    const key = `${String(edge.to_person_id)}|${edge.relation_type}`;
    if (String(edge.to_person_id) === String(input.target_id) || targetFromKeys.has(key)) {
      await trx
        .deleteFrom('person_connections')
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', edge.id)
        .execute();
    } else {
      targetFromKeys.add(key);
      await trx
        .updateTable('person_connections')
        .set({ from_person_id: input.target_id, updatedby_id: input.user_id, updated_at: sql`now()` })
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', edge.id)
        .execute();
    }
  }
  // (to-side selected after the from-side re-point so freshly moved edges count too)
  const targetToEdges = await trx
    .selectFrom('person_connections')
    .select(['from_person_id', 'relation_type'])
    .where('tenant_id', '=', input.tenant_id)
    .where('to_person_id', '=', input.target_id)
    .execute();
  const targetToKeys = new Set(targetToEdges.map((e) => `${String(e.from_person_id)}|${e.relation_type}`));
  const sourceToEdges = await trx
    .selectFrom('person_connections')
    .select(['id', 'from_person_id', 'relation_type'])
    .where('tenant_id', '=', input.tenant_id)
    .where('to_person_id', '=', input.source_id)
    .execute();
  for (const edge of sourceToEdges) {
    const key = `${String(edge.from_person_id)}|${edge.relation_type}`;
    if (String(edge.from_person_id) === String(input.target_id) || targetToKeys.has(key)) {
      await trx
        .deleteFrom('person_connections')
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', edge.id)
        .execute();
    } else {
      targetToKeys.add(key);
      await trx
        .updateTable('person_connections')
        .set({ to_person_id: input.target_id, updatedby_id: input.user_id, updated_at: sql`now()` })
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', edge.id)
        .execute();
    }
  }
  // A mutual connection is shown on both people. When the two merged people had the same one, entered
  // from opposite sides, the person would now list it twice, so only the older one is kept.
  await trx
    .deleteFrom('person_connections as pc')
    .where('pc.tenant_id', '=', input.tenant_id)
    .where('pc.is_mutual', '=', true)
    .where((eb) => eb.or([eb('pc.from_person_id', '=', input.target_id), eb('pc.to_person_id', '=', input.target_id)]))
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('person_connections as other')
          .select('other.id')
          .where('other.tenant_id', '=', input.tenant_id)
          .where('other.is_mutual', '=', true)
          .whereRef('other.from_person_id', '=', 'pc.to_person_id')
          .whereRef('other.to_person_id', '=', 'pc.from_person_id')
          .whereRef('other.relation_type', '=', 'pc.relation_type')
          .whereRef('other.id', '<', 'pc.id'),
      ),
    )
    .execute();
}

/** Moves the merged-away person's activity log entries to the kept person. */
async function repointUserActivity(
  trx: Transaction<Models>,
  { input, target, source }: PersonMergeContext,
): Promise<void> {
  // 9b. user_activity keys history by a plain (entity, entity_id) text pair with no foreign
  // key, so the duplicate's logged door-knocks, calls and notes would keep naming an id that
  // no longer exists and become unreachable from either record. Re-point them onto the
  // survivor so the merged person's history stays complete. Older entries carry the singular name.
  await trx
    .updateTable('user_activity')
    .set({ entity_id: String(target.id), updated_at: sql`now()`, updatedby_id: input.user_id })
    .where('tenant_id', '=', input.tenant_id)
    .where('entity', 'in', ['person', 'persons'])
    .where('entity_id', '=', String(source.id))
    .execute();
}

/**
 * Deletes the merged-away person's household, with its tag and list rows, when nobody lives there
 * any more. Must run after the merged-away person has been deleted.
 *
 * Three kinds of household stay even when empty:
 * - The workspace's placeholder household. Deleting it clears `tenants.placeholder_household_id`
 *   (ON DELETE SET NULL), and then nobody without an address can be added.
 * - An address with delivery requests, turf doors or door knocks. The delete would remove the
 *   first two and blank the notes on the third, and they describe the address, not the person: moving
 *   them to the kept person's household would send a yard sign to a different house.
 * - A do-not-contact address. Deleting it would lose the mark, and volunteers could be sent there again.
 */
async function deleteSourceHouseholdIfEmpty(
  trx: Transaction<Models>,
  { input, target, source }: PersonMergeContext,
): Promise<void> {
  // 11. Clean up empty household if source's household is now empty
  const sourceHhId = source.household_id;
  if (!sourceHhId || sourceHhId === target.household_id) return;

  // Locked first, in its own statement: a row that names this household and is being saved right now is
  // then either seen by the check below or refused. Without the lock it is deleted with the household.
  await trx
    .selectFrom('households')
    .select('id')
    .where('tenant_id', '=', input.tenant_id)
    .where('id', '=', sourceHhId)
    .forUpdate()
    .execute();

  const removable = await trx
    .selectFrom('households')
    .select('households.id')
    .where('households.tenant_id', '=', input.tenant_id)
    .where('households.id', '=', sourceHhId)
    .where('households.do_not_contact', '=', false)
    .where((eb) =>
      eb.not(
        eb.or([
          eb.exists(
            eb
              .selectFrom('tenants')
              .select('tenants.id')
              .where('tenants.id', '=', input.tenant_id)
              .whereRef('tenants.placeholder_household_id', '=', 'households.id'),
          ),
          ...(['persons', 'delivery_requests', 'turf_households', 'turf_knocks'] as const).map((table) =>
            eb.exists(
              eb
                .selectFrom(table)
                .select('household_id')
                .where('tenant_id', '=', input.tenant_id)
                .where('household_id', '=', sourceHhId),
            ),
          ),
        ]),
      ),
    )
    .executeTakeFirst();
  if (!removable) return;

  // Clean up orphaned household associations before deletion
  await trx
    .deleteFrom('map_households_tags')
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', sourceHhId)
    .execute();
  await trx
    .deleteFrom('map_lists_households')
    .where('tenant_id', '=', input.tenant_id)
    .where('household_id', '=', sourceHhId)
    .execute();
  await trx.deleteFrom('households').where('tenant_id', '=', input.tenant_id).where('id', '=', sourceHhId).execute();
}
