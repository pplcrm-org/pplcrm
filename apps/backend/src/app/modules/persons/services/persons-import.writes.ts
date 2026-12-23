import { sql } from 'kysely';
import type { Transaction } from 'kysely';

import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { isBlankAddress } from '../../../lib/address-normalize';
import { ensureImportedBoundarySets, writeImportedAreas } from '../../households/electoral-areas';
import { SKIP_REASONS_CAP } from './persons-import.stages';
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
  if (validEntries.some((e) => e.isBlankAddress || !e.fp_full)) {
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
  const { tenant_id } = ctx;
  // 2b. Batch-resolve addressed households with a single IN query
  const fpCache = new Map<string, string>(); // fp_full -> household_id
  const uniqueFps = [
    ...new Set(validEntries.filter((e) => !e.isBlankAddress && e.fp_full).map((e) => e.fp_full as string)),
  ];
  if (uniqueFps.length > 0) {
    const existingHouseholds = await trx
      .selectFrom('households')
      .select(['id', 'address_fp_full'])
      .where('tenant_id', '=', tenant_id)
      .where('address_fp_full', 'in', uniqueFps)
      .execute();
    for (const h of existingHouseholds) {
      if (h.address_fp_full) fpCache.set(h.address_fp_full, String(h.id));
    }
  }
  return fpCache;
}

/**
 * Step 2c. Creates a household for each address of the chunk that `fpCache` does not hold yet.
 * Mutates `fpCache` (adds each new household) and the tally (counts it).
 */
export async function createMissingHouseholds(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  validEntries: ValidEntry[],
  fpCache: Map<string, string>,
  tally: ChunkTally,
): Promise<void> {
  const { households, tenant_id, campaign_id, user_id, import_id } = ctx;
  // 2c. Create only missing households (deduplicated within this chunk)
  for (const entry of validEntries) {
    if (entry.isBlankAddress || !entry.fp_full) continue;
    if (fpCache.has(entry.fp_full)) continue;
    const { sanitized, fp_street, fp_full } = entry;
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
    fpCache.set(fp_full, String(household?.id));
    tally.householdsCreatedDelta += 1;
  }
}

/** Step 2c bis. Records the electoral areas the file named against the household each row resolved to. */
export async function writeElectoralAreas(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  validEntries: ValidEntry[],
  fpCache: Map<string, string>,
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
    if (entry.isBlankAddress || !entry.fp_full) continue;
    if (Object.keys(entry.areas).length === 0) continue;
    const householdId = fpCache.get(entry.fp_full);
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
 * Step 2c'. Finds or creates the companies this chunk names. Returns a copy of `companyIdByName`
 * with this chunk's companies added; the map passed in is not changed.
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
    if (name && !localCompanyIdByName.has(name.toLowerCase())) {
      if (!chunkCompanyNames.has(name.toLowerCase())) chunkCompanyNames.set(name.toLowerCase(), name);
    }
  }
  if (chunkCompanyNames.size > 0) {
    const existingCompanies = await trx
      .selectFrom('companies')
      .select(['id', 'name'])
      .where('tenant_id', '=', tenant_id)
      .where(sql`lower(name)`, 'in', [...chunkCompanyNames.keys()])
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
 * as skipped and, below the cap, given a reason.
 */
export async function splitByExistingEmail(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  validEntries: ValidEntry[],
  skipReasons: readonly ImportSkipReason[],
  tally: ChunkTally,
): Promise<{ mergeEntries: MergeEntry[]; insertEntries: ValidEntry[] }> {
  const { tenant_id, duplicateDecision } = ctx;
  const { chunkSkipReasons } = tally;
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
  const existingByEmail = new Map<string, { id: string; householdId: string }>();
  if (candidateEmails.length > 0) {
    const existing = await trx
      .selectFrom('persons')
      .select(['id', 'email', 'household_id'])
      .where('tenant_id', '=', tenant_id)
      .where(
        'email',
        'in',
        candidateEmails.map((email) => email.toLowerCase()),
      )
      .execute();
    for (const p of existing) {
      if (p.email)
        existingByEmail.set(p.email.toLowerCase(), { id: String(p.id), householdId: String(p.household_id) });
    }
  }

  for (const entry of validEntries) {
    const match = entry.sanitized.email ? existingByEmail.get(entry.sanitized.email.toLowerCase()) : null;
    if (!match) {
      insertEntries.push(entry);
      continue;
    }
    if (duplicateDecision === 'merge') {
      mergeEntries.push({ entry, personId: match.id, householdId: match.householdId });
    } else if (duplicateDecision === 'import_new') {
      // Keep the row, but the email must go so the insert doesn't
      // collide with the existing person's email.
      insertEntries.push({ ...entry, sanitized: { ...entry.sanitized, email: undefined } });
    } else {
      tally.skippedDelta += 1;
      if (skipReasons.length + chunkSkipReasons.length < SKIP_REASONS_CAP) {
        chunkSkipReasons.push({
          row: entry.rowNumber,
          email: entry.sanitized.email,
          reason: 'Matches a person you already have. Duplicate decision was Skip',
        });
      }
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
  const addressed = mergeEntries.filter(({ entry }) => !entry.isBlankAddress && entry.fp_full);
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
  fpCache: ReadonlyMap<string, string>,
  companyIdFor: (entry: ValidEntry) => string | null,
): Promise<InsertedPerson[]> {
  const { tenant_id, campaign_id, user_id, import_id } = ctx;
  // 3. Batch insert all persons in one statement
  const personRows = attemptEntries.map((entry) => {
    const { sanitized, isBlankAddress, fp_full } = entry;
    return {
      tenant_id,
      campaign_id,
      createdby_id: user_id,
      updatedby_id: user_id,
      household_id:
        (isBlankAddress || !fp_full ? localBlankHouseholdId : (fpCache.get(fp_full) ?? localBlankHouseholdId)) ?? '',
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
 * into the household of their row. Returns the ids of the persons merged into.
 */
export async function fillBlankFieldsOfMatchedPersons(
  trx: Transaction<Models>,
  ctx: PersonsImportContext,
  mergeEntries: MergeEntry[],
  companyIdFor: (entry: ValidEntry) => string | null,
  moves: ReadonlyMap<string, MergeEntry>,
  fpCache: ReadonlyMap<string, string>,
): Promise<string[]> {
  const { tenant_id, user_id } = ctx;
  // 3b. Merge decision: fill only the existing person's blank fields — never overwrite.
  const mergedPersonIds: string[] = [];
  for (const { entry, personId } of mergeEntries) {
    await trx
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
        updated_at: sql`now()`,
        updatedby_id: user_id,
      })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', personId)
      .execute();
    mergedPersonIds.push(personId);
  }
  for (const [personId, { entry, householdId }] of moves) {
    const newHouseholdId = entry.fp_full ? fpCache.get(entry.fp_full) : undefined;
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
  for (const [personId, records] of personTags) {
    for (const { id: tagId, name } of records) {
      if (newTagPairs.has(`${personId}:${tagId}`)) {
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
