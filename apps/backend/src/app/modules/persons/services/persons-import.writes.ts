import { sql } from 'kysely';
import type { Transaction } from 'kysely';

import { slugAfterRename } from '@common';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { isBlankAddress } from '../../../lib/address-normalize';
import { personNotOptedOut } from '../../../lib/email-opt-outs.repo';
import { RecordGoneError } from '../../../lib/run-again';
import { ensureImportedBoundarySets, writeImportedAreas } from '../../households/electoral-areas';
import { lockHouseholdAddresses } from '../../households/submitted-address';
import { addChunkSkipReason, personLostInMerge } from './persons-import.stages';
import type {
  ChunkTally,
  ImportSkipReason,
  InsertedPerson,
  MergeEntry,
  PersonsImportContext,
  TagRecord,
  ValidEntry,
} from './persons-import.stages';

/**
 * The database steps of one people-import chunk. Every function here must run inside the chunk's
 * transaction, with the `trx` it is given, in the order `PersonsImportService` calls them.
 */

/**
 * Person-ids (or person/tag pairs) per automation-trigger background job enqueued by the import.
 * Same size as the shipped list-creation batching (lists/controller.ts LIST_JOINED_TRIGGER_CHUNK_SIZE).
 */
const IMPORT_TRIGGER_JOB_CHUNK_SIZE = 500;

/**
 * Step 2a. The shared no-address household for this chunk: the known one, else the workspace's
 * existing one, else a new one. Returns null when no row of the chunk needs it and none is known.
 * Mutates the tally when it creates the household.
 */
export async function resolveBlankHousehold(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  validEntries: ValidEntry[],
  knownBlankHouseholdId: string | null,
  tally: ChunkTally,
): Promise<string | null> {
  const { households, tenant_id, campaign_id, user_id, import_id } = ctx;
  let localBlankHouseholdId = knownBlankHouseholdId;
  // 2a. Resolve blank household once for the whole chunk. Also covers rows that look
  // addressed but fingerprint to nothing (e.g. an address column holding only
  // punctuation): they get no household of their own either, so they need the blank one.
  if (validEntries.some((e) => !e.householdKey)) {
    if (localBlankHouseholdId) {
      const existing = await stillExisting(trx, 'households', tenant_id, [localBlankHouseholdId]);
      if (!existing.has(localBlankHouseholdId)) localBlankHouseholdId = null;
    }
    if (!localBlankHouseholdId) {
      const existingBlank = await households.getBlankHousehold({ tenant_id }, trx);
      if (existingBlank?.id) {
        localBlankHouseholdId = String(existingBlank.id);
      } else {
        const created = await households.add(
          {
            row: {
              tenant_id,
              campaign_id,
              createdby_id: user_id,
              updatedby_id: user_id,
              file_id: import_id,
            } as OperationDataType<'households', 'insert'>,
          },
          trx,
        );
        localBlankHouseholdId = String(created?.id);
        tally.householdsCreatedDelta += 1;
      }
    }
  }
  return localBlankHouseholdId;
}

/** Step 2b. The households the workspace already has for this chunk's addresses, keyed by full-address fingerprint. */
export async function findExistingHouseholdsByAddress(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  validEntries: ValidEntry[],
): Promise<Map<string, string>> {
  // 2b. Batch-resolve addressed households with a single IN query
  const uniqueFps = [...new Set(validEntries.map((e) => e.fp_full).filter((fp) => fp !== null))];
  return householdsAt(trx, ctx.tenant_id, uniqueFps);
}

/** The household of each of these full-address fingerprints the workspace has one for. */
async function householdsAt(
  trx: Transaction<Models>,
  tenant_id: string,
  uniqueFps: string[],
): Promise<Map<string, string>> {
  const householdIdByKey = new Map<string, string>(); // ValidEntry.householdKey -> household_id
  if (uniqueFps.length > 0) {
    const existingHouseholds = await trx
      .selectFrom('households')
      .select(['id', 'address_fp_full'])
      .where('tenant_id', '=', tenant_id)
      .where('address_fp_full', 'in', uniqueFps)
      .execute();
    for (const h of existingHouseholds) {
      if (h.address_fp_full) householdIdByKey.set(h.address_fp_full, String(h.id));
    }
  }
  return householdIdByKey;
}

/**
 * Step 2c. Creates a household for each address of the chunk that `householdIdByKey` does not hold yet.
 * Mutates `householdIdByKey` (adds each new household) and the tally (counts it). Waits for another import
 * or a public submission that is adding one of these addresses, and then uses its household.
 */
export async function createMissingHouseholds(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  validEntries: ValidEntry[],
  householdIdByKey: Map<string, string>,
  tally: ChunkTally,
): Promise<void> {
  const { households, tenant_id, campaign_id, user_id, import_id } = ctx;
  const newFps = [
    ...new Set(validEntries.flatMap(({ fp_full }) => (fp_full && !householdIdByKey.has(fp_full) ? [fp_full] : []))),
  ];
  await lockHouseholdAddresses(trx, tenant_id, newFps);
  for (const [key, id] of await householdsAt(trx, tenant_id, newFps)) householdIdByKey.set(key, id);
  // 2c. Create only missing households (deduplicated within this chunk)
  for (const entry of validEntries) {
    const { sanitized, householdKey, fp_street, fp_full } = entry;
    if (!householdKey || householdIdByKey.has(householdKey)) continue;
    const hhRow = {
      tenant_id,
      campaign_id,
      createdby_id: user_id,
      updatedby_id: user_id,
      home_phone: sanitized.home_phone ?? null,
      street_num: sanitized.street_num ?? null,
      street1: sanitized.street1 ?? null,
      street2: sanitized.street2 ?? null,
      apt: sanitized.apt ?? null,
      city: sanitized.city ?? null,
      state: sanitized.state ?? null,
      zip: sanitized.zip ?? null,
      country: sanitized.country ?? null,
      address_fp_street: fp_street,
      address_fp_full: fp_full,
      notes: null,
      file_id: import_id,
    } as OperationDataType<'households', 'insert'>;
    const household = await households.add({ row: hhRow }, trx);
    householdIdByKey.set(householdKey, String(household?.id));
    tally.householdsCreatedDelta += 1;
  }
}

/** Step 2c bis. Records the electoral areas the file named against the household each row resolved to. */
export async function writeElectoralAreas(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  validEntries: ValidEntry[],
  householdIdByKey: Map<string, string>,
): Promise<void> {
  const { tenant_id, user_id, importJurisdiction } = ctx;
  // 2c bis. Electoral areas the file named. This is the cheapest way a workspace gets real
  // electoral geography, and it costs nothing at all: the area name arrived already
  // assigned to the row, so there is no polygon to match and — the part that matters — no
  // paid address lookup. Nothing below calls a geocoding service, and nothing below changes
  // whether or when one is called: coordinates remain a separate concern, metered by the
  // plan gate and per-workspace daily limit in lib/gis/geocode-queue.ts.
  //
  // Written with `upsertHouseholdAreas` (via `writeImportedAreas`) rather than
  // `applyHouseholdMatches`, because that opens its own transaction and Kysely issues a
  // fresh BEGIN/COMMIT on the same connection rather than a savepoint — calling it here
  // would commit this import's transaction early.
  //
  // Areas are written for the household the row resolved to, whether this chunk created it
  // or it was already on file, because a district is a fact about the address and a
  // purchased voter file is exactly the case where the addresses already exist. Rows with
  // no address at all are excluded: they all share the one blank household, so recording
  // one voter's district there would attach it to every address-less person in the
  // workspace.
  //
  // Several voters share one door, so the per-household areas are merged first. Two rows
  // for the same household in one INSERT would make Postgres refuse the statement outright
  // ("ON CONFLICT DO UPDATE command cannot affect row a second time").
  const areasByHousehold = new Map<string, Record<string, string>>();
  for (const entry of validEntries) {
    if (!entry.householdKey) continue;
    if (Object.keys(entry.areas).length === 0) continue;
    const householdId = householdIdByKey.get(entry.householdKey);
    if (!householdId) continue;
    areasByHousehold.set(householdId, { ...(areasByHousehold.get(householdId) ?? {}), ...entry.areas });
  }
  if (areasByHousehold.size > 0) {
    const areaEntries = [...areasByHousehold].map(([household_id, areas]) => ({ household_id, areas }));
    const usedFields = [...new Set(areaEntries.flatMap((e) => Object.keys(e.areas)))];
    const setIdByField = await ensureImportedBoundarySets(trx, tenant_id, user_id, usedFields, importJurisdiction);
    await writeImportedAreas(trx, tenant_id, areaEntries, setIdByField);
  }
}

/**
 * The rows whose company is going to be stored: every new person, and for each matched person who has
 * no company the first row that names one. No company is made for the other rows, because nobody
 * would belong to it.
 */
export function rowsThatUseTheirCompany(attemptEntries: ValidEntry[], mergeEntries: MergeEntry[]): ValidEntry[] {
  const firstByPerson = new Map<string, ValidEntry>();
  for (const { entry, personId, companyId } of mergeEntries) {
    if (companyId === null && entry.sanitized.company && !firstByPerson.has(personId)) {
      firstByPerson.set(personId, entry);
    }
  }
  return [...attemptEntries, ...firstByPerson.values()];
}

/**
 * Which of these ids, remembered from an earlier chunk, still exist. Staff can delete or merge a
 * record between two chunks, and a row that names a missing one would make the whole chunk fail. The
 * rows found stay locked against deletion until this chunk commits.
 */
export async function stillExisting(
  trx: Transaction<Models>,
  table: 'companies' | 'households' | 'lists',
  tenant_id: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await sql<{ id: string }>`
    SELECT id FROM ${sql.table(table)}
    WHERE tenant_id = ${tenant_id} AND id IN (${sql.join(ids)})
    ORDER BY id
    FOR KEY SHARE`.execute(trx);
  return new Set(found.rows.map((row) => String(row.id)));
}

/**
 * Step 2c'. Finds or creates the companies this chunk names. Returns a copy of `companyIdByName`
 * with this chunk's companies added and the ones that are gone replaced; the map passed in is not
 * changed.
 */
export async function resolveCompanies(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  validEntries: ValidEntry[],
  companyIdByName: ReadonlyMap<string, string>,
): Promise<Map<string, string>> {
  const { tenant_id, user_id, import_id } = ctx;
  // 2c'. Resolve companies by case-insensitive name: one IN query for the
  // chunk's unmatched names, then create whatever is still missing —
  // attributed to this import via file_id so deleting the import can
  // clean them up. Kept in a chunk-local map and merged into the outer
  // cache only after commit.
  const localCompanyIdByName = new Map<string, string>(companyIdByName);
  const chunkCompanyNames = new Map<string, string>(); // lower(name) -> original casing
  for (const entry of validEntries) {
    const name = entry.sanitized.company;
    if (name && !chunkCompanyNames.has(name.toLowerCase())) chunkCompanyNames.set(name.toLowerCase(), name);
  }
  const remembered = [...chunkCompanyNames.keys()].flatMap((name) => localCompanyIdByName.get(name) ?? []);
  const existing = await stillExisting(trx, 'companies', tenant_id, remembered);
  for (const lowerName of [...chunkCompanyNames.keys()]) {
    const id = localCompanyIdByName.get(lowerName);
    if (id === undefined) continue;
    if (existing.has(id)) chunkCompanyNames.delete(lowerName);
    else localCompanyIdByName.delete(lowerName);
  }
  if (chunkCompanyNames.size > 0) {
    const existingCompanies = await trx
      .selectFrom('companies')
      .select(['id', 'name'])
      .where('tenant_id', '=', tenant_id)
      .where(sql`lower(name)`, 'in', [...chunkCompanyNames.keys()])
      .forKeyShare()
      .execute();
    for (const c of existingCompanies) {
      localCompanyIdByName.set(c.name.toLowerCase(), String(c.id));
    }
    for (const [lowerName, name] of chunkCompanyNames) {
      if (localCompanyIdByName.has(lowerName)) continue;
      const created = await trx
        .insertInto('companies')
        .values({
          tenant_id,
          createdby_id: user_id,
          updatedby_id: user_id,
          name,
          file_id: import_id,
        } as OperationDataType<'companies', 'insert'>)
        .returning('id')
        .executeTakeFirst();
      if (created?.id) localCompanyIdByName.set(lowerName, String(created.id));
    }
  }
  return localCompanyIdByName;
}

/**
 * Step 2d. Sorts the chunk's rows by whether their email matches a person already on file and by
 * the duplicate decision. Mutates the tally: under the Skip decision each matching row is counted
 * as skipped and, below the cap, given a reason. Under the Merge decision a row about another person of
 * this file is given one too.
 */
export async function splitByExistingEmail(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  validEntries: ValidEntry[],
  skipReasons: readonly ImportSkipReason[],
  tally: ChunkTally,
): Promise<{ mergeEntries: MergeEntry[]; insertEntries: ValidEntry[] }> {
  const { tenant_id, duplicateDecision } = ctx;
  // 2d. Duplicate-email resolution (spec §17 Review step — a single
  // decision governs every row whose email matches a person that
  // already exists; email is the match key app-wide, same as
  // Duplicates and Forms).
  //  - 'skip' (default): exclude the row; counted + reasoned below.
  //  - 'merge': fill the existing person's blank fields from the row
  //    (never overwrite), don't insert a second person.
  //  - 'import_new': insert as a brand-new person anyway; the email
  //    is cleared first so it can't collide with the unique
  //    (tenant_id, email) index — the row becomes a
  //    name-only duplicate for the Duplicates page to reconcile.
  const mergeEntries: MergeEntry[] = [];
  const insertEntries: typeof validEntries = [];
  const candidateEmails = [
    ...new Set(validEntries.map((e) => e.sanitized.email).filter((email): email is string => !!email)),
  ];
  type Match = Omit<MergeEntry, 'entry'> & {
    first_name: string | null;
    last_name: string | null;
    isFromThisFile: boolean;
  };
  const existingByEmail = new Map<string, Match>();
  if (candidateEmails.length > 0) {
    const existing = await trx
      .selectFrom('persons')
      .select(['id', 'email', 'household_id', 'company_id', 'first_name', 'last_name', 'file_id'])
      .where('tenant_id', '=', tenant_id)
      .where(
        'email',
        'in',
        candidateEmails.map((email) => email.toLowerCase()),
      )
      .execute();
    for (const p of existing) {
      if (!p.email) continue;
      existingByEmail.set(p.email.toLowerCase(), {
        personId: String(p.id),
        householdId: String(p.household_id),
        companyId: p.company_id == null ? null : String(p.company_id),
        first_name: p.first_name,
        last_name: p.last_name,
        isFromThisFile: p.file_id != null && String(p.file_id) === ctx.import_id,
      });
    }
  }

  for (const entry of validEntries) {
    const match = entry.sanitized.email ? existingByEmail.get(entry.sanitized.email.toLowerCase()) : null;
    if (!match) {
      insertEntries.push(entry);
      continue;
    }
    if (duplicateDecision === 'merge') {
      const lost = match.isFromThisFile ? personLostInMerge(entry, match) : null;
      if (lost) addChunkSkipReason(tally, skipReasons, entry, lost);
      const { personId, householdId, companyId } = match;
      mergeEntries.push({ entry, personId, householdId, companyId });
    } else if (duplicateDecision === 'import_new') {
      // Keep the row, but the email must go so the insert doesn't
      // collide with the existing person's email.
      insertEntries.push({ ...entry, sanitized: { ...entry.sanitized, email: undefined } });
    } else {
      tally.skippedDelta += 1;
      addChunkSkipReason(tally, skipReasons, entry, 'Matches a person you already have. Duplicate decision was Skip');
    }
  }
  return { mergeEntries, insertEntries };
}

/**
 * Step 2e. The matched persons who have no address on file while their row names one, each with
 * the first such row. "No address" means living in the workspace's placeholder household or in one
 * with every address box blank, the same rule as merging two people (persons-merge.repo.ts). A
 * household's phone number is not read, because it is not an address.
 */
export async function findMergesThatAddAnAddress(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  mergeEntries: MergeEntry[],
): Promise<Map<string, MergeEntry>> {
  const { tenant_id } = ctx;
  const addressed = mergeEntries.filter(({ entry }) => entry.householdKey !== null);
  const moves = new Map<string, MergeEntry>(); // person_id -> the row whose address they get
  if (addressed.length === 0) return moves;
  const tenant = await trx
    .selectFrom('tenants')
    .select('placeholder_household_id')
    .where('id', '=', tenant_id)
    .executeTakeFirst();
  const current = await trx
    .selectFrom('households')
    .select(['id', 'street_num', 'street1', 'street2', 'apt', 'city', 'state', 'zip', 'country'])
    .where('tenant_id', '=', tenant_id)
    .where('id', 'in', [...new Set(addressed.map((m) => m.householdId))])
    .execute();
  // The household form can save a box left empty as '', which is as blank as NULL.
  const blankIds = new Set(
    current
      .filter((h) => String(h.id) === String(tenant?.placeholder_household_id) || isBlankAddress(h))
      .map((h) => String(h.id)),
  );
  for (const merge of addressed) {
    if (blankIds.has(merge.householdId) && !moves.has(merge.personId)) moves.set(merge.personId, merge);
  }
  return moves;
}

/** Step 3. Inserts the chunk's new persons in one statement and returns the rows the insert created. */
export async function insertPersons(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  attemptEntries: ValidEntry[],
  localBlankHouseholdId: string | null,
  householdIdByKey: ReadonlyMap<string, string>,
  companyIdFor: (entry: ValidEntry) => string | null,
): Promise<InsertedPerson[]> {
  const { tenant_id, campaign_id, user_id, import_id } = ctx;
  // 3. Batch insert all persons in one statement
  const personRows = attemptEntries.map((entry) => {
    const { sanitized, householdKey } = entry;
    return {
      tenant_id,
      campaign_id,
      createdby_id: user_id,
      updatedby_id: user_id,
      household_id: (householdKey ? householdIdByKey.get(householdKey) : undefined) ?? localBlankHouseholdId ?? '',
      first_name: sanitized.first_name ?? null,
      middle_names: sanitized.middle_names ?? null,
      last_name: sanitized.last_name ?? null,
      email: sanitized.email ?? null,
      email2: sanitized.email2 ?? null,
      mobile: sanitized.mobile ?? null,
      home_phone: sanitized.home_phone || null,
      company_id: companyIdFor(entry),
      file_id: import_id,
      notes: sanitized.notes ?? null,
      custom_fields: JSON.stringify(entry.customFields),
    };
  });
  const insertedPersons = personRows.length
    ? await trx
        .insertInto('persons')
        .values(personRows)
        .onConflict((oc) => oc.doNothing())
        .returningAll()
        .execute()
    : [];
  return insertedPersons;
}

/** The person columns a merge may fill from the file. */
type MergeableTextColumn = 'first_name' | 'middle_names' | 'last_name' | 'email2' | 'mobile' | 'home_phone' | 'notes';

/**
 * The stored value of `column`, or `value` when nothing but spaces is stored. The person form saves
 * a box left empty as '', so NULL alone does not mean blank. A stored value is never changed, not
 * even trimmed, and an empty cell never replaces anything.
 */
function fillIfBlank(column: MergeableTextColumn, value: string | undefined) {
  const stored = sql.ref(`persons.${column}`);
  return sql<
    string | null
  >`CASE WHEN btrim(COALESCE(${stored}, '')) = '' THEN COALESCE(NULLIF(${value ?? null}::text, ''), ${stored}) ELSE ${stored} END`;
}

/**
 * Step 3b. Fills the blank fields of each matched person from its row, and moves those in `moves`
 * into the household of their row. Returns the ids of the persons merged into. Throws RecordGoneError
 * when one was merged away or deleted since the chunk looked them up; the chunk is then run again.
 */
export async function fillBlankFieldsOfMatchedPersons(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  mergeEntries: MergeEntry[],
  companyIdFor: (entry: ValidEntry) => string | null,
  moves: ReadonlyMap<string, MergeEntry>,
  householdIdByKey: ReadonlyMap<string, string>,
): Promise<string[]> {
  const { tenant_id, user_id } = ctx;
  // 3b. Merge decision: fill only the existing person's blank fields — never overwrite.
  const mergedPersonIds: string[] = [];
  // In id order, so that two files with the same people wait for each other. The rows of one person keep
  // their order.
  const inIdOrder = mergeEntries.toSorted((a, b) => Number(a.personId) - Number(b.personId));
  for (const { entry, personId } of inIdOrder) {
    const person = await trx
      .updateTable('persons')
      .set({
        first_name: fillIfBlank('first_name', entry.sanitized.first_name),
        middle_names: fillIfBlank('middle_names', entry.sanitized.middle_names),
        last_name: fillIfBlank('last_name', entry.sanitized.last_name),
        email2: fillIfBlank('email2', entry.sanitized.email2),
        mobile: fillIfBlank('mobile', entry.sanitized.mobile),
        home_phone: fillIfBlank('home_phone', entry.sanitized.home_phone),
        company_id: sql`COALESCE(persons.company_id, ${companyIdFor(entry)})`,
        notes: fillIfBlank('notes', entry.sanitized.notes),
        // Of a field in both, the value on the right is kept: the stored one.
        custom_fields: sql`${JSON.stringify(entry.customFields)}::jsonb || persons.custom_fields`,
        updated_at: sql`now()`,
        updatedby_id: user_id,
      })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', personId)
      .returning(['first_name', 'last_name', 'public_id', 'slug'])
      .executeTakeFirst();
    if (!person) throw new RecordGoneError(`Person ${personId} was removed while the import was updating them`);
    // A name that was blank until now also goes into the person's web address.
    const { slug } = slugAfterRename(person, person);
    if (slug && slug !== person.slug) {
      await trx
        .updateTable('persons')
        .set({ slug })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', personId)
        .execute();
    }
    mergedPersonIds.push(personId);
  }
  for (const [personId, { entry, householdId }] of moves) {
    const newHouseholdId = entry.householdKey ? householdIdByKey.get(entry.householdKey) : undefined;
    if (!newHouseholdId) continue;
    await trx
      .updateTable('persons')
      .set({ household_id: newHouseholdId })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', personId)
      // Only out of the household without an address found above, never out of a real one.
      .where('household_id', '=', householdId)
      .execute();
  }
  return mergedPersonIds;
}

/** Step 5, the write. Inserts the person/tag pairs and returns the ones that were new, as `person_id:tag_id`. */
export async function insertPersonTagMaps(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  personTags: ReadonlyMap<string, TagRecord[]>,
): Promise<Set<string>> {
  const { tenant_id, user_id } = ctx;
  const tagMapRows = [...personTags.entries()].flatMap(([person_id, records]) =>
    records.map(({ id: tag_id }) => ({
      tenant_id,
      person_id,
      tag_id: tag_id as unknown as string,
      createdby_id: user_id,
      updatedby_id: user_id,
    })),
  );
  // Which person/tag pairs this chunk actually created, as `${person_id}:${tag_id}`.
  // A re-import of the same file hits onConflict-doNothing for every pair the contact
  // already had; firing the tag_added automation for those would re-enroll the same
  // people on every overlapping import, so only the returned rows are announced below.
  const newTagPairs = new Set<string>();
  if (tagMapRows.length > 0) {
    // Merged persons may already carry a tag from an earlier import — don't fail the batch on that.
    const insertedTagMaps = await trx
      .insertInto('map_peoples_tags')
      .values(tagMapRows)
      .onConflict((oc) => oc.doNothing())
      .returning(['person_id', 'tag_id'])
      .execute();
    for (const map of insertedTagMaps) {
      newTagPairs.add(`${String(map.person_id)}:${String(map.tag_id)}`);
    }
  }
  return newTagPairs;
}

/**
 * Step 6. Queues the `trigger_contact_created` and `trigger_tag_added` background jobs for this
 * chunk, in batches, inside the chunk's transaction.
 */
export async function queueAutomationTriggers(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  contactCreatedIds: string[],
  personTags: ReadonlyMap<string, TagRecord[]>,
  newTagPairs: ReadonlySet<string>,
): Promise<void> {
  const { tenant_id } = ctx;
  const tagAddedPairs: Array<{ person_id: string; tag_id: string; tag_name: string }> = [];
  // Two names of the file can be one tag, when the tag was renamed while the file was read.
  const toAnnounce = new Set(newTagPairs);
  for (const [personId, records] of personTags) {
    for (const { id: tagId, name } of records) {
      if (toAnnounce.delete(`${personId}:${tagId}`)) {
        tagAddedPairs.push({ person_id: personId, tag_id: tagId, tag_name: name });
      }
    }
  }
  const triggerJobRows: OperationDataType<'background_jobs', 'insert'>[] = [];
  for (let i = 0; i < contactCreatedIds.length; i += IMPORT_TRIGGER_JOB_CHUNK_SIZE) {
    triggerJobRows.push({
      tenant_id,
      queue: 'default',
      status: 'pending',
      payload: JSON.stringify({
        type: 'trigger_contact_created',
        tenant_id,
        person_ids: contactCreatedIds.slice(i, i + IMPORT_TRIGGER_JOB_CHUNK_SIZE),
      }),
      run_at: new Date(),
    } as OperationDataType<'background_jobs', 'insert'>);
  }
  for (let i = 0; i < tagAddedPairs.length; i += IMPORT_TRIGGER_JOB_CHUNK_SIZE) {
    triggerJobRows.push({
      tenant_id,
      queue: 'default',
      status: 'pending',
      payload: JSON.stringify({
        type: 'trigger_tag_added',
        tenant_id,
        pairs: tagAddedPairs.slice(i, i + IMPORT_TRIGGER_JOB_CHUNK_SIZE),
      }),
      run_at: new Date(),
    } as OperationDataType<'background_jobs', 'insert'>);
  }
  if (triggerJobRows.length > 0) {
    await trx.insertInto('background_jobs').values(triggerJobRows).execute();
  }
}

/**
 * Subscribes the imported and merged people of this chunk to the importing campaign, on the word of the
 * user who imported them. Never changes a row that exists: someone who unsubscribed stays unsubscribed,
 * and someone who has not confirmed a sign-up yet still has to. Leaves out people without an address,
 * those marked do-not-contact and those who unsubscribed from all email of the organization.
 *
 * No `new_subscriber` automation starts: these people signed up elsewhere, some of them years ago, and a
 * welcome series to a whole list at once is not what anyone importing one expects.
 */
export async function subscribeImportedPersons(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  personIds: string[],
  consentAt: string,
): Promise<void> {
  const { tenant_id, user_id, campaign_id } = ctx;
  if (personIds.length === 0 || !campaign_id) return;
  await trx
    .insertInto('campaign_subscriptions')
    .columns([
      'tenant_id',
      'campaign_id',
      'person_id',
      'email',
      'status',
      'consent_source',
      'consent_at',
      'createdby_id',
      'updatedby_id',
    ])
    .expression(
      trx
        .selectFrom('persons')
        .select([
          'persons.tenant_id',
          sql<string>`${campaign_id}::bigint`.as('campaign_id'),
          'persons.id as person_id',
          'persons.email',
          sql<'subscribed'>`'subscribed'`.as('status'),
          sql<'import'>`'import'`.as('consent_source'),
          sql<Date>`${consentAt}::timestamptz`.as('consent_at'),
          sql<string>`${user_id}::bigint`.as('createdby_id'),
          sql<string>`${user_id}::bigint`.as('updatedby_id'),
        ])
        .where('persons.tenant_id', '=', tenant_id)
        .where('persons.id', 'in', personIds)
        .where('persons.email', 'is not', null)
        .where('persons.email', '<>', '')
        .where('persons.do_not_contact', '=', false)
        .where(personNotOptedOut()),
    )
    .onConflict((oc) => oc.columns(['tenant_id', 'campaign_id', 'person_id']).doNothing())
    .execute();
}
