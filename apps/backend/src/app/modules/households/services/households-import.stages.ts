import type { OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { fingerprintFull, fingerprintStreet } from '../../../lib/address-normalize';
import { fileRowOf } from '../../../lib/import-rows';
import { readImportedAreas } from '../electoral-areas';
import type { HouseholdRepo } from '../repositories/households.repo';

/**
 * Types and the stages of the households import that touch no database: cleaning and
 * fingerprinting a chunk's rows, and deciding which of them become new households. The order the
 * stages run in is in `HouseholdsImportService.processImportRows`.
 */

// Rows kept downloadable with the reason each was skipped or lost, same as the people
// importer. Until now this importer wrote none, so a failed batch left an error count
// with nothing behind it.
export const SKIP_REASONS_CAP = 500;

/** One skipped or lost row kept for the History page: its 1-based row number and why. */
export type HouseholdSkipReason = { row: number; reason: string };

/** One row of a chunk that has something to import, cleaned, with its address fingerprints. */
export type Entry = {
  sanitized: {
    street_num: string | null;
    apt: string | null;
    street1: string | null;
    street2: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    country: string | null;
    home_phone: string | null;
    notes: string | null;
  };
  /**
   * Electoral areas the file itself named, keyed by import field. Empty for most files.
   * These are NOT columns on `households` — they become `household_districts` rows against
   * an `import`-sourced boundary set, one row per column the file carried.
   */
  areas: Record<string, string>;
  fp_street: string | null;
  fp_full: string | null;
  /** 1-based data row of the uploaded file. */
  rowNumber: number;
};

/** The household rows a chunk's batch insert returned. */
export type CreatedHouseholds = Awaited<ReturnType<HouseholdRepo['addMany']>>;

/**
 * What every stage of one households import reads. Built once before the first chunk and never
 * changed: no stage writes to it.
 */
export interface HouseholdsImportContext {
  readonly import_id: string;
  readonly tenant_id: string;
  readonly user_id: string;
  readonly campaign_id: string;
  /** Rows skipped before processing started; zero on a resumed run, whose stored count already holds them. */
  readonly skippedBase: number;
  /** The batch-level tags, keyed by lower(name), holding the first casing given. */
  readonly uniqueTagNames: ReadonlyMap<string, string>;
  /** The jurisdiction given to a boundary set this import creates. */
  readonly importJurisdiction: string;
}

/**
 * The running state of one households import: totals, reason lists and the row cursor. Created
 * once by `processImportRows` and shared by its stages. A stage that changes it says so in its
 * comment. It is a local of one call, never a field of the service, which concurrent jobs share.
 */
export interface HouseholdsImportRun {
  readonly results: { inserted: number; errors: number; skipped: number };
  /** One message per chunk that failed and was rolled back. */
  readonly errorMessages: string[];
  /** Why each skipped or lost row was skipped, capped at `SKIP_REASONS_CAP`. */
  readonly skipReasons: HouseholdSkipReason[];
  /** The import's tags as committed chunks found or created them, keyed by lower-case name. */
  readonly tagIdByName: Map<string, string>;
  /** Source rows consumed so far, the resume offset included. */
  rowsSeen: number;
}

/** A cell's text with surrounding spaces removed, or null when nothing is left. */
const trim = (value: string | null | undefined): string | null => {
  const text = (value ?? '').toString().trim();
  return text.length > 0 ? text : null;
};

/**
 * Chunk stage 1. Cleans and fingerprints every row of the chunk and returns the ones that have an
 * address, a phone number or notes, each with its 1-based row number. Mutates the run: a row with
 * none of those is added to `results.skipped`.
 */
export function classifyChunkRows(
  chunk: Record<string, string>[],
  chunkStartRow: number,
  run: HouseholdsImportRun,
): Entry[] {
  const { results } = run;
  const entries: Entry[] = [];
  for (const [chunkIdx, raw] of chunk.entries()) {
    const rowNumber = fileRowOf(raw, chunkStartRow + chunkIdx + 1);
    const areas = readImportedAreas(raw);
    const sanitized = {
      street_num: trim(raw['street_num']),
      apt: trim(raw['apt']),
      street1: trim(raw['street1']),
      street2: trim(raw['street2']),
      city: trim(raw['city']),
      state: trim(raw['state']),
      zip: trim(raw['zip']),
      country: trim(raw['country']),
      home_phone: trim(raw['home_phone']),
      notes: trim(raw['notes']),
    };
    const hasAddress =
      sanitized.street_num != null ||
      sanitized.apt != null ||
      sanitized.street1 != null ||
      sanitized.street2 != null ||
      sanitized.city != null ||
      sanitized.state != null ||
      sanitized.zip != null ||
      sanitized.country != null;
    if (!hasAddress && sanitized.home_phone == null && sanitized.notes == null) {
      results.skipped += 1;
      continue;
    }
    entries.push({
      sanitized,
      areas,
      fp_street: hasAddress
        ? fingerprintStreet({
            street_num: sanitized.street_num,
            street1: sanitized.street1,
            street2: sanitized.street2,
          })
        : null,
      fp_full: hasAddress
        ? fingerprintFull({
            apt: sanitized.apt,
            street_num: sanitized.street_num,
            street1: sanitized.street1,
            street2: sanitized.street2,
            city: sanitized.city,
            state: sanitized.state,
            zip: sanitized.zip,
            country: sanitized.country,
          })
        : null,
      rowNumber,
    });
  }
  return entries;
}

/**
 * Chunk stage 3, inside the transaction but with no query. Decides which rows become new
 * households: a row whose address the workspace already has, or an earlier row of this chunk has,
 * is counted as skipped and, below the cap, given a reason. Returns the rows to insert, the
 * electoral areas of each in the same order, the skipped count and the reasons. Changes nothing
 * it is given.
 */
export function planHouseholdInserts(
  ctx: HouseholdsImportContext,
  entries: Entry[],
  existingFps: ReadonlySet<string>,
  skipReasons: readonly HouseholdSkipReason[],
): {
  toInsert: OperationDataType<'households', 'insert'>[];
  insertedAreas: Record<string, string>[];
  skippedInChunk: number;
  duplicateReasons: HouseholdSkipReason[];
} {
  const { tenant_id, campaign_id, user_id, import_id } = ctx;
  let skippedInChunk = 0;
  // Why each duplicate address was skipped. Collected inside the transaction and
  // merged into the running list only after it commits, exactly like the counters —
  // History used to show a skipped count for these rows with no reason behind it,
  // so the "download the skipped rows" promise listed none of them.
  const duplicateReasons: Array<{ row: number; reason: string }> = [];
  // 3. Insert only addresses the tenant doesn't have yet (also deduped within the file)
  const seenFps = new Set<string>();
  const toInsert: OperationDataType<'households', 'insert'>[] = [];
  // Same length and order as `toInsert`, so a created row's areas are found by index.
  const insertedAreas: Record<string, string>[] = [];
  for (const entry of entries) {
    if (entry.fp_full && (existingFps.has(entry.fp_full) || seenFps.has(entry.fp_full))) {
      skippedInChunk += 1;
      if (skipReasons.length + duplicateReasons.length < SKIP_REASONS_CAP) {
        duplicateReasons.push({
          row: entry.rowNumber,
          reason: existingFps.has(entry.fp_full)
            ? `Row ${entry.rowNumber} was skipped: this workspace already has a household at that address`
            : `Row ${entry.rowNumber} was skipped: an earlier row in this file has the same address`,
        });
      }
      continue;
    }
    if (entry.fp_full) seenFps.add(entry.fp_full);
    toInsert.push({
      tenant_id,
      campaign_id: campaign_id || null,
      createdby_id: user_id,
      updatedby_id: user_id,
      ...entry.sanitized,
      address_fp_street: entry.fp_street,
      address_fp_full: entry.fp_full,
      file_id: import_id,
    } as OperationDataType<'households', 'insert'>);
    insertedAreas.push(entry.areas);
  }
  return { toInsert, insertedAreas, skippedInChunk, duplicateReasons };
}
