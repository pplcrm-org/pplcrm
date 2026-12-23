import type { Selectable } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { fingerprintFull, fingerprintStreet } from '../../../lib/address-normalize';
import { fileRowOf } from '../../../lib/import-rows';
import { readImportedAreas } from '../../households/electoral-areas';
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
  isBlankAddress: boolean;
  fp_street: string | null;
  fp_full: string | null;
  /** 1-based data row of the uploaded file. */
  rowNumber: number;
};

/** A row whose email matches a person already on file, to be merged into that person. */
export type MergeEntry = { entry: ValidEntry; personId: string; householdId: string };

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
  autoTagId: string | null;
  staticListId: string | null;
}

/**
 * Chunk stage 1. Cleans every row of the chunk and returns the ones worth importing, each with its
 * address fingerprints and 1-based row number. Mutates the run: a row with nothing importable is
 * added to `results.skipped` and, below the cap, to `skipReasons`.
 */
export function classifyChunkRows(
  chunk: Record<string, string>[],
  chunkStartRow: number,
  run: PersonsImportRun,
): ValidEntry[] {
  const { results, skipReasons } = run;
  const validEntries: ValidEntry[] = [];
  for (const [chunkIdx, raw] of chunk.entries()) {
    const rowNumber = fileRowOf(raw, chunkStartRow + chunkIdx + 1);
    const sanitized = sanitizeRow(raw);
    if (!sanitized.first_name && !sanitized.last_name && !sanitized.email && !sanitized.mobile && !sanitized.notes) {
      results.skipped += 1;
      if (skipReasons.length < SKIP_REASONS_CAP) {
        skipReasons.push({ row: rowNumber, reason: 'Blank row: no importable fields' });
      }
      continue;
    }
    // A phone number is not an address. Counting home_phone here made a phone-only row
    // "addressed", so no household was ever created for it and its household_id came out
    // empty — a NOT NULL violation that rolled back the whole 100-row chunk. Such rows now
    // join the shared blank household, like any other row with no address.
    const isBlankAddress =
      !sanitized.street_num &&
      !sanitized.street1 &&
      !sanitized.street2 &&
      !sanitized.apt &&
      !sanitized.city &&
      !sanitized.state &&
      !sanitized.zip &&
      !sanitized.country;
    validEntries.push({
      sanitized,
      areas: readImportedAreas(raw),
      isBlankAddress,
      fp_street: isBlankAddress
        ? null
        : fingerprintStreet({
            street_num: sanitized.street_num,
            street1: sanitized.street1,
            street2: sanitized.street2,
          }),
      fp_full: isBlankAddress
        ? null
        : fingerprintFull({
            apt: sanitized.apt,
            street_num: sanitized.street_num,
            street1: sanitized.street1,
            street2: sanitized.street2,
            city: sanitized.city,
            state: sanitized.state,
            zip: sanitized.zip,
            country: sanitized.country,
          }),
      rowNumber,
    });
  }
  return validEntries;
}

/**
 * Chunk stage 2e, inside the transaction but with no query. Returns the rows to insert with later
 * same-email rows of this chunk removed. Mutates the tally: each removed row is counted as skipped
 * and, below the cap, given a reason.
 */
export function dropWithinFileDuplicates(
  insertEntries: ValidEntry[],
  skipReasons: readonly ImportSkipReason[],
  tally: ChunkTally,
): ValidEntry[] {
  const { chunkSkipReasons } = tally;
  // 2e. Within-file duplicates: two rows of this chunk sharing one email cannot both
  // insert — the batch insert's ON CONFLICT DO NOTHING used to drop the later row
  // silently, which (a) left a skipped count with no matching skip-reason row and
  // (b) made the returned rows fewer than the attempted rows, breaking the positional
  // row↔person pairing that carries each row's Tags column. Drop the later rows here,
  // named, before the insert. ('import_new' rows had their email cleared above, so they
  // are never dropped by this.)
  const emailsSeenInChunk = new Set<string>();
  const attemptEntries: ValidEntry[] = [];
  for (const entry of insertEntries) {
    const emailKey = entry.sanitized.email?.toLowerCase();
    if (emailKey && emailsSeenInChunk.has(emailKey)) {
      tally.skippedDelta += 1;
      if (skipReasons.length + chunkSkipReasons.length < SKIP_REASONS_CAP) {
        chunkSkipReasons.push({
          row: entry.rowNumber,
          email: entry.sanitized.email,
          reason: 'Duplicate of an earlier row in this file (same email address)',
        });
      }
      continue;
    }
    if (emailKey) emailsSeenInChunk.add(emailKey);
    attemptEntries.push(entry);
  }
  return attemptEntries;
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

function sanitizePhone(v?: string) {
  if (!v) return undefined;
  const digits = v.replace(/[^0-9+]/g, '');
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
  let email = (trim(row.email) || '').toLowerCase();
  let email2 = (trim(row.email2) || '').toLowerCase();
  if (email2 && !/.+@.+\..+/.test(email2)) email2 = '';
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
    email = (findEmail(first_name || '') || findEmail(last_name || '') || '').toLowerCase();
  }
  if (email && !/.+@.+\..+/.test(email)) email = '';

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
    email: email || undefined,
    email2: email2 || undefined,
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
