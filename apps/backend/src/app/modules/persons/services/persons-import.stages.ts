import type { Selectable } from 'kysely';

import { customFieldKey, emailSchema, parseCustomFieldValue } from '@common';
import type { CustomField, CustomFieldValue } from '@common';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { fingerprintFull, fingerprintGeocodeRequest, fingerprintStreet } from '../../../lib/address-normalize';
import { fileRowOf } from '../../../lib/import-rows';
import { readImportedAreas } from '../../../lib/gis/electoral-areas';
import type { HouseholdRepo } from '../../households/repositories/households.repo';

/**
 * Types and the stages of the people import that touch no database: cleaning one row, sorting a
 * chunk's rows into the ones worth importing, and the in-memory decisions made inside a chunk's
 * transaction. The transaction's own writes are in `persons-import.writes.ts`; the order they run
 * in is in `PersonsImportService.processImportRows`.
 */

/** One skipped or lost row kept for the History page: its 1-based row number and why. */
export type ImportSkipReason = { row: number; email?: string; reason: string };

/** Most skip reasons one import keeps; rows skipped after that are still counted. */
export const SKIP_REASONS_CAP = 500;

/** The optional settings a caller of `processImportRows` may pass. */
export interface PersonsImportOptions {
  duplicateDecision?: 'merge' | 'skip' | 'import_new';
  listName?: string;
  /** When the user confirmed that everyone in the file agreed to get email. Set: subscribe them. */
  emailConsentAt?: string;
  clientSkipReasons?: Array<{ row: number; email?: string; reason: string }>;
}

/** One row of a chunk that has something to import, cleaned, with its address fingerprints. */
export type ValidEntry = {
  sanitized: {
    first_name?: string;
    middle_names?: string;
    last_name?: string;
    email?: string;
    email2?: string;
    mobile?: string;
    notes?: string;
    home_phone?: string;
    street_num?: string;
    street1?: string;
    street2?: string;
    apt?: string;
    city?: string;
    state?: string;
    zip?: string;
    country?: string;
    company?: string;
    tags: string[];
  };
  /**
   * Electoral areas the file itself named, keyed by import field. Empty for most files, and
   * the whole point of a purchased voter file. These are NOT columns on `households` — they
   * become `household_districts` rows against an `import`-sourced boundary map, one row per
   * column the file carried.
   */
  areas: Record<string, string>;
  /** Values of the organization's custom fields, by field id, as they are stored. */
  customFields: Record<string, CustomFieldValue>;
  /**
   * Which household of this file the row belongs to. Rows with one street address share a key, its
   * fingerprint. A row that names only a town, postal code or country has a key of its own: that says
   * nothing about who lives together. Null without any address, for the shared blank household; a phone
   * number is not an address.
   */
  householdKey: string | null;
  fp_street: string | null;
  fp_full: string | null;
  /** 1-based data row of the uploaded file. */
  rowNumber: number;
};

/** A row whose email matches a person already on file, to be merged into that person. */
export type MergeEntry = { entry: ValidEntry; personId: string; householdId: string; companyId: string | null };

/** A tag the chunk's transaction created or found. */
export type TagRecord = { name: string; id: string };

/** A person row as the chunk's batch insert returned it. */
export type InsertedPerson = Selectable<Models['persons']>;

/**
 * What every stage of one people import reads. Built once before the first chunk and never
 * changed: no stage writes to it.
 */
export interface PersonsImportContext {
  readonly import_id: string;
  readonly tenant_id: string;
  readonly user_id: string;
  readonly campaign_id: string;
  /** The batch-level tags every imported or merged person gets. */
  readonly tags: string[];
  readonly options: PersonsImportOptions | undefined;
  readonly duplicateDecision: 'merge' | 'skip' | 'import_new';
  /** Rows skipped before processing started; zero on a resumed run, whose stored count already holds them. */
  readonly skippedBase: number;
  /** The `Imported-…` tag recorded on the import as its own tag. */
  readonly autoTag: string | undefined;
  /** The jurisdiction given to a boundary map this import creates. */
  readonly importJurisdiction: string;
  readonly households: HouseholdRepo;
  readonly customFields: readonly CustomField[];
}

/**
 * The running state of one people import: totals, reason lists, caches and the row cursor. Created
 * once by `processImportRows` and shared by its stages. A stage that changes it says so in its
 * comment. It is a local of one call, never a field of the service, which concurrent jobs share.
 */
export interface PersonsImportRun {
  readonly results: {
    inserted: number;
    errors: number;
    households_created: number;
    skipped: number;
    merged: number;
  };
  /** Why each skipped or lost row was skipped, capped at `SKIP_REASONS_CAP`. */
  readonly skipReasons: ImportSkipReason[];
  /** One message per chunk that failed and was rolled back. */
  readonly errorMessages: string[];
  /** The shared no-address household, once a committed chunk has found or created it. */
  cachedBlankHouseholdId: string | null;
  /** Companies resolved by committed chunks, keyed by lower(name). */
  readonly companyIdByName: Map<string, string>;
  /** Tags found or created by committed chunks, keyed by the lower-case name in the file. */
  readonly tagIdByName: Map<string, string>;
  autoTagId: string | null;
  /** The static list imported people join, once a committed chunk has found or created it. */
  staticListId: string | null;
  /** Source rows consumed so far, the resume offset included. */
  rowsSeen: number;
}

/**
 * What one chunk's transaction has counted so far. Created inside the transaction and folded into
 * the run only after it commits, so a chunk that rolls back leaves the run's totals alone.
 */
export interface ChunkTally {
  householdsCreatedDelta: number;
  skippedDelta: number;
  readonly chunkSkipReasons: ImportSkipReason[];
}

/** What a committed chunk hands back for `processImportRows` to fold into the run. */
export interface PersonsChunkOutcome {
  insertedPersons: InsertedPerson[];
  mergedPersonIds: string[];
  skippedDelta: number;
  chunkSkipReasons: ImportSkipReason[];
  householdsCreatedDelta: number;
  blankHouseholdId: string | null;
  companyIdByName: Map<string, string>;
  tagIdByName: Map<string, string>;
  autoTagId: string | null;
  staticListId: string | null;
}

/**
 * Chunk stage 1. Cleans every row of the chunk and returns the ones worth importing, each with its
 * address fingerprints and 1-based row number. Mutates the run: a row with nothing importable is
 * added to `results.skipped` and, below the cap, to `skipReasons`. A custom field value that does not fit
 * its field is left out and named in `skipReasons`; the rest of its row is imported.
 */
export function classifyChunkRows(
  chunk: Record<string, string>[],
  chunkStartRow: number,
  run: PersonsImportRun,
  customFields: readonly CustomField[] = [],
): ValidEntry[] {
  const { results, skipReasons } = run;
  const validEntries: ValidEntry[] = [];
  for (const [chunkIdx, raw] of chunk.entries()) {
    const rowNumber = fileRowOf(raw, chunkStartRow + chunkIdx + 1);
    const sanitized = sanitizeRow(raw);
    if (!saysWhoItIs(sanitized)) {
      results.skipped += 1;
      if (skipReasons.length < SKIP_REASONS_CAP) {
        const reason = raw['email']?.trim()
          ? 'The email address is not valid, and the row has no name, mobile number or notes'
          : 'Blank row: no importable fields';
        skipReasons.push({ row: rowNumber, reason });
      }
      continue;
    }
    const fp_full = fingerprintFull(sanitized);
    const custom = readImportedCustomFields(raw, customFields);
    if (custom.refused.length > 0 && skipReasons.length < SKIP_REASONS_CAP) {
      const reason = `Imported without: ${custom.refused.join('; ')}`;
      skipReasons.push({ row: rowNumber, email: sanitized.email, reason });
    }
    validEntries.push({
      sanitized,
      areas: readImportedAreas(raw),
      customFields: custom.values,
      householdKey: fp_full ?? (hasPlace(sanitized) ? `row:${rowNumber}` : null),
      fp_street: fingerprintStreet(sanitized),
      fp_full,
      rowNumber,
    });
  }
  return validEntries;
}

/** The custom field values of one row, and why each value that does not fit was left out. */
function readImportedCustomFields(
  raw: Record<string, string>,
  customFields: readonly CustomField[],
): { values: Record<string, CustomFieldValue>; refused: string[] } {
  const values: Record<string, CustomFieldValue> = {};
  const refused: string[] = [];
  for (const field of customFields) {
    const parsed = parseCustomFieldValue(field, raw[customFieldKey(field.id)]);
    if (!parsed.ok) refused.push(parsed.reason);
    else if (parsed.value !== null) values[field.id] = parsed.value;
  }
  return { values, refused };
}

/** Whether a cleaned row has enough in it to become a person. */
function saysWhoItIs(row: ValidEntry['sanitized']): boolean {
  return Boolean(row.first_name || row.last_name || row.email || row.mobile || row.notes);
}

/** The person a row of the file will be read as, or null for a row that is skipped as blank. */
export function readImportedPerson(raw: Record<string, string>): { email: string | null } | null {
  const sanitized = sanitizeRow(raw);
  return saysWhoItIs(sanitized) ? { email: sanitized.email?.toLowerCase() ?? null } : null;
}

/** Whether any part of an address is more than punctuation. An apartment number alone does not count. */
function hasPlace(address: ValidEntry['sanitized']): boolean {
  return fingerprintGeocodeRequest(address) !== null;
}

/** Records why a row was skipped, or what is missing from it, unless the import already keeps enough reasons. */
export function addChunkSkipReason(
  tally: ChunkTally,
  skipReasons: readonly ImportSkipReason[],
  entry: ValidEntry,
  reason: string,
): void {
  if (skipReasons.length + tally.chunkSkipReasons.length >= SKIP_REASONS_CAP) return;
  tally.chunkSkipReasons.push({ row: entry.rowNumber, email: entry.sanitized.email, reason });
}

type NameParts = { first_name?: string | null; last_name?: string | null };

const fullName = (name: NameParts): string => [name.first_name, name.last_name].filter(Boolean).join(' ');

/**
 * Why nobody was added for a row that was merged into the person of an earlier row of the same file,
 * or null when both rows can be about one person. Two people of one home often share one address, and
 * the merged count alone does not show that one of them is missing.
 */
export function personLostInMerge(entry: ValidEntry, earlier: NameParts): string | null {
  const { sanitized } = entry;
  // A row without a name got one from its email address; that says nothing about who it is.
  if (sanitized.email && sanitized.first_name === nameFromEmail(sanitized.email)) return null;
  const differs = (a?: string | null, b?: string | null): boolean =>
    !!a?.trim() && !!b?.trim() && a.trim().toLowerCase() !== b.trim().toLowerCase();
  if (!differs(sanitized.first_name, earlier.first_name) && !differs(sanitized.last_name, earlier.last_name)) {
    return null;
  }
  return (
    `Same email address as an earlier row in this file, so this row was merged into ${fullName(earlier)}. ` +
    `${fullName(sanitized)} was not added as a separate person`
  );
}

/** The columns a merge fills when the earlier row left them blank. The email is the same in both rows. */
const FILLED_FROM_LATER_ROW = [
  'first_name',
  'middle_names',
  'last_name',
  'email2',
  'mobile',
  'home_phone',
  'notes',
  'company',
] as const;

/**
 * One row that holds what `earlier` says, and what `later` says where `earlier` is blank. The same
 * rules as merging a row into a person on file: nothing is replaced, both rows' tags are kept, and the
 * address of the later row counts only when the earlier row has none.
 */
function mergeRows(earlier: ValidEntry, later: ValidEntry): ValidEntry {
  const sanitized = { ...earlier.sanitized, tags: [...earlier.sanitized.tags, ...later.sanitized.tags] };
  for (const column of FILLED_FROM_LATER_ROW) sanitized[column] ||= later.sanitized[column];
  const customFields = { ...later.customFields, ...earlier.customFields };
  if (earlier.householdKey !== null || later.householdKey === null) return { ...earlier, sanitized, customFields };
  const { street_num, street1, street2, apt, city, state, zip, country } = later.sanitized;
  return {
    ...earlier,
    customFields,
    sanitized: { ...sanitized, street_num, street1, street2, apt, city, state, zip, country },
    householdKey: later.householdKey,
    fp_street: later.fp_street,
    fp_full: later.fp_full,
  };
}

/**
 * Chunk stage 2e, inside the transaction but with no query. Two rows of this chunk with one email
 * cannot both be inserted with it, so the duplicate decision is applied to the later row here, as
 * `splitByExistingEmail` applies it to a row whose email a person on file has:
 *  - 'skip': the row is left out, counted as skipped and named.
 *  - 'merge': the row fills the blanks of the earlier one. It is returned in `mergedRows`.
 *  - 'import_new': the row is inserted without its email.
 * No two returned rows have the same email, which `pairPersonsWithTags` relies on.
 */
export function resolveWithinFileDuplicates(
  insertEntries: ValidEntry[],
  duplicateDecision: PersonsImportContext['duplicateDecision'],
  skipReasons: readonly ImportSkipReason[],
  tally: ChunkTally,
): { attemptEntries: ValidEntry[]; mergedRows: ValidEntry[] } {
  const attemptEntries: ValidEntry[] = [];
  const mergedRows: ValidEntry[] = [];
  const indexByEmail = new Map<string, number>();
  for (const entry of insertEntries) {
    const emailKey = entry.sanitized.email?.toLowerCase();
    const index = emailKey === undefined ? undefined : indexByEmail.get(emailKey);
    const earlier = index === undefined ? undefined : attemptEntries[index];
    if (index === undefined || earlier === undefined) {
      if (emailKey !== undefined) indexByEmail.set(emailKey, attemptEntries.length);
      attemptEntries.push(entry);
    } else if (duplicateDecision === 'merge') {
      const lost = personLostInMerge(entry, earlier.sanitized);
      if (lost) addChunkSkipReason(tally, skipReasons, entry, lost);
      attemptEntries[index] = mergeRows(earlier, entry);
      mergedRows.push(entry);
    } else if (duplicateDecision === 'import_new') {
      attemptEntries.push({ ...entry, sanitized: { ...entry.sanitized, email: undefined } });
    } else {
      tally.skippedDelta += 1;
      addChunkSkipReason(tally, skipReasons, entry, 'Duplicate of an earlier row in this file (same email address)');
    }
  }
  return { attemptEntries, mergedRows };
}

/**
 * Chunk stage 5, inside the transaction but with no query. Returns, per person id, the tags that
 * person gets. Mutates the tally: an attempted row the insert did not return is counted as skipped
 * and, below the cap, given a reason.
 */
export function pairPersonsWithTags(args: {
  tags: string[];
  tagRecords: TagRecord[];
  insertedPersons: InsertedPerson[];
  attemptEntries: ValidEntry[];
  mergeEntries: MergeEntry[];
  skipReasons: readonly ImportSkipReason[];
  tally: ChunkTally;
}): Map<string, TagRecord[]> {
  const { tags, tagRecords, insertedPersons, attemptEntries, mergeEntries, skipReasons, tally } = args;
  const { chunkSkipReasons } = tally;
  // 5. Work out which tags each person gets: every batch-level tag, plus the row's own
  // Tags-column names. Inserted persons are paired back to their source rows by position
  // when the insert dropped nothing (the normal case now that within-file duplicates are
  // removed before the insert). If ON CONFLICT DO NOTHING still dropped rows — a
  // matching contact committed concurrently between the duplicate check and the insert —
  // pairing must NOT key on email alone: a row whose invalid email the sanitizer blanked
  // still carries a Tags column that must apply. Attempted emails are unique within the
  // batch and email-less rows can never hit the unique-email index, so email rows pair
  // by email and email-less rows pair positionally among the returned email-less rows
  // (INSERT ... RETURNING yields rows in VALUES order — same reliance as the households
  // importer's electoral-areas pairing).
  const batchTagRecords = tagRecords.filter((t) => tags.some((n) => n.toLowerCase() === t.name.toLowerCase()));
  const rowTagRecords = (entry: ValidEntry | undefined): Array<{ name: string; id: string }> => {
    if (!entry) return batchTagRecords;
    const names = new Set([...tags, ...entry.sanitized.tags].map((n) => n.toLowerCase()));
    return tagRecords.filter((t) => names.has(t.name.toLowerCase()));
  };

  const personTags = new Map<string, Array<{ name: string; id: string }>>();
  if (insertedPersons.length === attemptEntries.length) {
    insertedPersons.forEach((p, idx) => personTags.set(String(p.id), rowTagRecords(attemptEntries[idx])));
  } else {
    const entryByEmail = new Map(
      attemptEntries
        .filter((e) => e.sanitized.email)
        .map((e) => [(e.sanitized.email as string).toLowerCase(), e] as const),
    );
    const noEmailEntries = attemptEntries.filter((e) => !e.sanitized.email);
    let noEmailIdx = 0;
    const returnedEmails = new Set<string>();
    for (const p of insertedPersons) {
      const emailKey = p.email ? String(p.email).toLowerCase() : null;
      const entry = emailKey ? entryByEmail.get(emailKey) : noEmailEntries[noEmailIdx++];
      if (emailKey) returnedEmails.add(emailKey);
      personTags.set(String(p.id), rowTagRecords(entry));
    }
    // Attempted email rows that did not come back were lost to the unique-email index.
    // Count and name them — they used to be counted with no reason row.
    for (const entry of attemptEntries) {
      const emailKey = entry.sanitized.email?.toLowerCase();
      if (!emailKey || returnedEmails.has(emailKey)) continue;
      tally.skippedDelta += 1;
      if (skipReasons.length + chunkSkipReasons.length < SKIP_REASONS_CAP) {
        chunkSkipReasons.push({
          row: entry.rowNumber,
          email: entry.sanitized.email,
          reason: 'Matches a person you already have (duplicate email address)',
        });
      }
    }
  }
  for (const { entry, personId } of mergeEntries) {
    personTags.set(personId, rowTagRecords(entry));
  }
  return personTags;
}

/** The most digits one phone number has. */
const PHONE_MAX_DIGITS = 15;

/**
 * A phone cell as it is stored: an ordinary number as its digits. A cell with more in it, such as an
 * extension, a remark or a second number, keeps its text, as the person form does. Its digits alone
 * would be one longer, wrong number.
 */
function sanitizePhone(v?: string) {
  if (!v) return undefined;
  const digits = v.replace(/[^0-9+]/g, '');
  const digitCount = digits.replace(/\+/g, '').length;
  if (digitCount > PHONE_MAX_DIGITS || (digitCount > 0 && /[\p{L}/;,|&#\n]/u.test(v))) return v.trim();
  if (digits.startsWith('+')) return '+' + digits.slice(1).replace(/[^0-9]/g, '');
  return digits.replace(/[^0-9]/g, '');
}

function sanitizeRow(row: {
  first_name?: string;
  middle_names?: string;
  last_name?: string;
  email?: string;
  email2?: string;
  mobile?: string;
  notes?: string;
  home_phone?: string;
  street_num?: string;
  street1?: string;
  street2?: string;
  apt?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
  company?: string;
  tags?: string;
}) {
  const trim = (v?: string) => (v ? v.trim() : undefined);

  let first_name = trim(row.first_name);
  const middle_names = trim(row.middle_names);
  const last_name = trim(row.last_name);
  let email = trim(row.email);
  const email2 = validEmail(row.email2);
  let mobile = sanitizePhone(row.mobile);
  const home_phone = sanitizePhone(row.home_phone);
  const notes = trim(row.notes);
  const company = trim(row.company);
  // A mapped Tags column holds comma/semicolon-separated names; over-long
  // names are dropped rather than failing the row (same 50-char cap as tags).
  const tags = (row.tags ?? '')
    .split(/[,;]/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && t.length <= 50);

  if (!email) {
    email = findEmail(first_name || '') || findEmail(last_name || '');
  }
  email = validEmail(email);

  if (!mobile) {
    const possiblePhone = findPhone(first_name) || findPhone(last_name);
    mobile = sanitizePhone(possiblePhone);
  }

  if (first_name) first_name = stripNoise(first_name);
  if (!first_name && email) first_name = nameFromEmail(email);

  return {
    first_name,
    middle_names,
    last_name,
    email,
    email2,
    mobile,
    notes,
    home_phone,
    street_num: trim(row.street_num),
    street1: trim(row.street1),
    street2: trim(row.street2),
    apt: trim(row.apt),
    city: trim(row.city),
    state: trim(row.state),
    zip: trim(row.zip),
    country: trim(row.country),
    company,
    tags,
  };
}

/** The email as the edit form would store it, or nothing when that form would refuse it. */
function validEmail(text: string | undefined): string | undefined {
  return text ? emailSchema.safeParse(text).data : undefined;
}

function findEmail(text: string): string | undefined {
  const m = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m?.[0];
}

function findPhone(text?: string): string | undefined {
  if (!text) return undefined;
  const m = text.match(/\+?\d[\d\s-]{7,}\d/);
  return m?.[0];
}

function stripNoise(text: string): string | undefined {
  const noEmail = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ');
  const noPhone = noEmail.replace(/\+?\d[\d\s-]{7,}\d/g, ' ');
  const cleaned = noPhone
    .replace(/[,]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || undefined;
}

function nameFromEmail(email: string): string | undefined {
  const local = (email || '').split('@')[0] || '';
  const token = local.split(/[._+-]/)[0] || '';
  if (!token) return undefined;
  return token.charAt(0).toUpperCase() + token.slice(1);
}
