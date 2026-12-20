import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import type { OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { fingerprintFull, fingerprintStreet } from '../../../lib/address-normalize';
import { importRowsFailureText } from '../../../lib/failure-text';
import { chunkRows, IMPORT_CHUNK_SIZE } from '../../../lib/import-rows';
import { backfillMissingSlugs } from '../../../lib/slug';
import { ConflictError } from '../../../errors/app-errors';
import { logger } from '../../../logger';
import { createUploadImport } from '../../imports/upload-intake';
import { ensureImportedBoundarySets, readImportedAreas, writeImportedAreas } from '../electoral-areas';
import { HouseholdsServiceBase } from './households-service.base';

/** Separator between the distinct chunk-failure messages stored in `data_imports.error_message`. */
const ERROR_MESSAGE_JOINER = '; ';

/**
 * The chunk-failure messages an earlier segment of this import already stored. A resumed or
 * continued run seeds its in-memory list from these, the same way it seeds skip_reasons, so a
 * later segment that happens to be clean cannot blank out text an earlier segment recorded.
 */
function storedErrorMessages(stored: string | null | undefined): string[] {
  return (stored ?? '').split(ERROR_MESSAGE_JOINER).filter((message) => message.length > 0);
}

export class HouseholdsImportService extends HouseholdsServiceBase {
  /**
   * CSV import (spec §17): record the import in data_imports and queue the `import_csv`
   * background job that stream-parses the uploaded file. Upload-based intake is the ONLY
   * request shape since 2026-08-05 — the legacy rows-in-body variant was removed once the
   * wizard stopped sending it.
   */
  public async importRows(
    input: {
      /** Upload-based intake: the CSV is already in blob storage (imports.getUploadUrl). */
      upload_handle: string;
      /** Stringified 0-based CSV column index → import field key (HouseholdsImportMappingObj). */
      mapping: Record<string, string>;
      tags?: string[];
      file_name?: string | null;
    },
    auth: IAuthKeyPayload,
  ) {
    const campaign_id = await this.currentCampaign.getCurrentCampaignId(auth);

    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    const autoName = `Imported-Households-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

    const created = await createUploadImport({
      auth,
      importsRepo: this.importsRepo,
      storageService: this.storageService,
      source: 'households',
      input,
      fallbackFileName: `${autoName}.csv`,
      tagName: null,
      jobExtras: { campaign_id, tags: input.tags ?? [] },
    });
    return {
      inserted: 0,
      errors: 0,
      skipped: 0,
      file_name: created.file_name,
      import_id: created.import_id,
      tenant_id: auth.tenant_id,
      status: 'pending',
    };
  }

  /**
   * Background-job half of the households CSV import. Rows are deduplicated by
   * address fingerprint — against households the tenant already has and within
   * the file itself — matching how the persons import resolves households.
   * Inserts go through HouseholdRepo.addMany so geocoding jobs are queued in
   * the same transaction.
   */
  public async processImportRows(
    import_id: string,
    tenant_id: string,
    user_id: string,
    campaign_id: string,
    tags: string[],
    skipped: number,
    // Any row source works (arrays included); the import job passes a lazy
    // iterator so the full file is never materialized at once.
    rows: Iterable<Record<string, string>> | AsyncIterable<Record<string, string>>,
  ) {
    const results = { inserted: 0, errors: 0, skipped: 0 };
    const errorMessages: string[] = [];
    // Rows kept downloadable with the reason each was skipped or lost, same as the people
    // importer. Until now this importer wrote none, so a failed batch left an error count
    // with nothing behind it.
    const SKIP_REASONS_CAP = 500;
    const ERROR_MESSAGE_MAX = 1000;

    // Crash/continuation resume: each per-chunk counter write below also records, atomically
    // with the chunk's inserts, how many source rows have been durably consumed
    // (`processed_row_offset`). A re-entering run (worker crash recovered by stale-job recovery,
    // or a continuation job) finds a non-zero offset; its caller has already stream-skipped that
    // many rows, so totals, skip reasons and row numbering continue from what the database holds.
    const importState = await this.relatedRepo.findImportProgress(tenant_id, import_id);
    const resumeOffset = Number(importState?.processed_row_offset ?? 0);
    const resuming = resumeOffset > 0;
    // On resume the pre-processing skips (wizard/count-pass) are already inside the stored
    // skipped_count, so the base contribution must not be added a second time.
    const skippedBase = resuming ? 0 : skipped;
    if (resuming) {
      results.inserted = Number(importState?.inserted_count ?? 0);
      results.errors = Number(importState?.error_count ?? 0);
      results.skipped = Number(importState?.skipped_count ?? 0);
      // Seeded from the text earlier segments stored, exactly as skip_reasons is seeded below.
      // The final write replaces the whole error_message column, so without this a later segment
      // that happened to be clean stored NULL and erased what an earlier segment recorded, even
      // though error_count still counted those rows.
      errorMessages.push(...storedErrorMessages(importState?.error_message));
    }
    // Seeded from what is already on file — the CSV job records the counting pass's validation
    // skips there before processing starts, and a resumed run must keep every reason an earlier
    // run persisted (this importer's final write replaces the whole array).
    const storedReasons: unknown = importState?.skip_reasons;
    const skipReasons: Array<{ row: number; reason: string }> = Array.isArray(storedReasons)
      ? storedReasons.filter(
          (value): value is { row: number; reason: string } =>
            typeof value === 'object' &&
            value !== null &&
            'row' in value &&
            'reason' in value &&
            typeof value.row === 'number' &&
            typeof value.reason === 'string',
        )
      : [];
    const trim = (value: string | null | undefined): string | null => {
      const text = (value ?? '').toString().trim();
      return text.length > 0 ? text : null;
    };
    const uniqueTagNames = new Map<string, string>(); // lower(name) -> original casing
    for (const name of tags) {
      const clean = (name ?? '').trim();
      if (clean && !uniqueTagNames.has(clean.toLowerCase())) uniqueTagNames.set(clean.toLowerCase(), clean);
    }

    // Which jurisdiction any boundary set created by this import belongs to. A spreadsheet does not
    // say, so the importing campaign's own jurisdiction is the best available answer; 'other' is the
    // honest default for a workspace that has not declared one.
    const importCampaign = campaign_id
      ? await this.relatedRepo.findCampaignJurisdiction(tenant_id, campaign_id)
      : undefined;
    const importJurisdiction = importCampaign?.jurisdiction ?? 'other';

    // Rows consumed from the source so far, so a skipped or lost row can be named by its
    // 1-based position in the file. Starts at the resume offset: the caller already
    // stream-skipped that many rows.
    let rowsSeen = resumeOffset;
    for await (const chunk of chunkRows(rows, IMPORT_CHUNK_SIZE)) {
      const chunkStartRow = rowsSeen;
      rowsSeen += chunk.length;
      // 1. Sanitize and fingerprint valid rows upfront
      type Entry = {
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
        /** 1-based position of this row in the uploaded file. */
        rowNumber: number;
      };
      const entries: Entry[] = [];
      for (const [chunkIdx, raw] of chunk.entries()) {
        const rowNumber = chunkStartRow + chunkIdx + 1;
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

      // Whether this chunk's transaction committed — committed chunks persist their counters and
      // resume offset inside the transaction; everything else is recorded after the fact below.
      let chunkCommitted = false;
      // Set when the compare-and-set below finds the stored offset is no longer where this run
      // left it, which means a second delivery of the same import is running. That is not a row
      // error to count and carry on from — it aborts the run (see the rethrow in the catch).
      let offsetConflict = false;
      if (entries.length > 0) {
        try {
          // Counted inside the transaction but added to the running totals only after it
          // commits — a chunk that rolls back counts its rows as errors and nothing else.
          const committed = await this.getRepo()
            .transaction()
            .execute(async (trx) => {
              // Claim this chunk's slice of the file before doing any work in the transaction.
              // The cursor moves by compare-and-set: the update only lands while the stored
              // offset is still exactly where this run read it. Two concurrent deliveries of one
              // import (a continuation queued before the first job's completion write landed,
              // then that job requeued) both start from the same offset; whichever reaches this
              // statement second matches no row, throws, and the whole transaction — inserts
              // included — rolls back instead of writing the same households twice. Doing it
              // first also takes the cursor row's lock before any insert work is wasted.
              const advanced = await this.relatedRepo.advanceImportOffset(trx, {
                tenant_id,
                import_id,
                from: chunkStartRow,
                to: rowsSeen,
              });
              if (advanced === 0) {
                offsetConflict = true;
                throw new ConflictError(
                  `Import ${import_id} advanced past row ${chunkStartRow} in another run; this chunk was rolled back rather than imported twice`,
                );
              }

              let insertedInChunk = 0;
              let skippedInChunk = 0;
              // Why each duplicate address was skipped. Collected inside the transaction and
              // merged into the running list only after it commits, exactly like the counters —
              // History used to show a skipped count for these rows with no reason behind it,
              // so the "download the skipped rows" promise listed none of them.
              const duplicateReasons: Array<{ row: number; reason: string }> = [];
              // 2. Dedupe against existing households by full-address fingerprint
              const uniqueFps = [...new Set(entries.map((e) => e.fp_full).filter((fp): fp is string => fp != null))];
              const existingFps = new Set<string>();
              if (uniqueFps.length > 0) {
                const existing = await this.getRepo().findExistingFullFingerprints(trx, tenant_id, uniqueFps);
                for (const h of existing) {
                  if (h.address_fp_full) existingFps.add(h.address_fp_full);
                }
              }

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

              const created = toInsert.length > 0 ? await this.getRepo().addMany({ rows: toInsert }, trx) : [];
              insertedInChunk += created.length;

              // 3b. Electoral areas the file named — the cheapest way a workspace gets real
              // electoral geography, because it costs nothing at all. A purchased US voter file
              // already carries the congressional district, both legislative district numbers and
              // the precinct on every row, so taking those columns writes `household_districts`
              // rows with no polygon data and no paid address lookup.
              //
              // Geocoding is still queued for these rows by `addMany`, and deliberately so: the
              // areas answer "which boundaries" but not "where on the map", and coordinates are
              // what the map pins and the turf cutter need. The cost of that lookup is controlled
              // where it always was — the plan gate and the per-tenant daily limit in
              // lib/gis/geocode-queue.ts.
              //
              // A multi-row INSERT ... RETURNING gives its rows back in VALUES order, which is what
              // pairs a created household with the areas its own file row carried. If that ever
              // stops holding, writing the areas against the wrong households would be worse than
              // not writing them, so the mismatch is reported rather than guessed at.
              if (created.length !== insertedAreas.length) {
                logger.error(
                  { importId: import_id, inserted: created.length, expected: insertedAreas.length },
                  'Household insert returned a different number of rows than it was given; skipping imported electoral areas for this chunk',
                );
              } else {
                const areaEntries = created
                  .map((h, i) => ({ household_id: h?.id != null ? String(h.id) : '', areas: insertedAreas[i] ?? {} }))
                  .filter((e) => e.household_id.length > 0 && Object.keys(e.areas).length > 0);
                if (areaEntries.length > 0) {
                  const usedFields = [...new Set(areaEntries.flatMap((e) => Object.keys(e.areas)))];
                  const setIdByField = await ensureImportedBoundarySets(
                    trx,
                    tenant_id,
                    user_id,
                    usedFields,
                    importJurisdiction,
                  );
                  await writeImportedAreas(trx, tenant_id, areaEntries, setIdByField);
                }
              }

              // 4. Apply the batch-level tags to every created household
              if (created.length > 0 && uniqueTagNames.size > 0) {
                const tagIds: string[] = [];
                for (const name of uniqueTagNames.values()) {
                  const tag = await this.tagsRepo.addOrGet(
                    {
                      row: {
                        name,
                        tenant_id,
                        createdby_id: user_id,
                        updatedby_id: user_id,
                      } as OperationDataType<'tags', 'insert'>,
                      onConflictColumn: 'name',
                    },
                    trx,
                  );
                  if (tag?.id != null) tagIds.push(String(tag.id));
                }
                const mapRows = created
                  .filter((h) => h?.id != null)
                  .flatMap((h) =>
                    tagIds.map((tag_id) => ({
                      tenant_id,
                      household_id: String(h.id),
                      tag_id,
                      createdby_id: user_id,
                      updatedby_id: user_id,
                    })),
                  );
                if (mapRows.length > 0) {
                  await this.mapHouseholdsTagRepo.insertSkippingConflicts(
                    trx,
                    mapRows as unknown as OperationDataType<'map_households_tags', 'insert'>[],
                  );
                }
              }

              // The chunk's counters and the resume offset, in the SAME transaction as its rows:
              // committed-rows-without-offset (double import on resume) and offset-without-rows
              // (row loss) are both impossible. The cursor was already claimed by the
              // compare-and-set at the top of this transaction, so this write only carries the
              // counters and reasons.
              await this.importsRepo.update(
                {
                  tenant_id,
                  id: import_id,
                  row: {
                    inserted_count: results.inserted + insertedInChunk,
                    error_count: results.errors,
                    skipped_count: skippedBase + results.skipped + skippedInChunk,
                    households_created: results.inserted + insertedInChunk,
                    skip_reasons: JSON.stringify([...skipReasons, ...duplicateReasons]),
                    updatedby_id: user_id,
                    updated_at: new Date(),
                  } as unknown as OperationDataType<'data_imports', 'update'>,
                },
                trx,
              );

              return { inserted: insertedInChunk, skipped: skippedInChunk, duplicateReasons };
            });
          results.inserted += committed.inserted;
          results.skipped += committed.skipped;
          skipReasons.push(...committed.duplicateReasons);
          chunkCommitted = true;
        } catch (err) {
          // A duplicate concurrent run is not a data error: counting these rows as failures and
          // carrying on would let the losing run overwrite the winner's counters. Stop the run.
          if (offsetConflict) throw err;
          results.errors += entries.length;
          const message = importRowsFailureText(err);
          errorMessages.push(message);
          logger.error({ err, message, importId: import_id }, 'Household import chunk failed');
          // Name the rows that were lost, so History can list them instead of showing an
          // error count with nothing behind it.
          for (const entry of entries) {
            if (skipReasons.length >= SKIP_REASONS_CAP) break;
            skipReasons.push({
              row: entry.rowNumber,
              reason: `Row ${entry.rowNumber} was not imported: its batch failed and was rolled back (${message})`,
            });
          }
        }
      }

      // A committed chunk already persisted its counters and offset atomically with its rows.
      // Rolled-back and all-skipped chunks are recorded here, after the fact: if the process
      // dies before this write, the chunk simply re-runs on resume — nothing was committed, so
      // nothing can be imported twice or double-counted.
      // Same compare-and-set as the committed path, so a second concurrent delivery cannot
      // silently step the cursor forward here either.
      if (!chunkCommitted) {
        const advanced = await this.relatedRepo.recordUncommittedChunk({
          tenant_id,
          import_id,
          from: chunkStartRow,
          to: rowsSeen,
          inserted_count: results.inserted,
          error_count: results.errors,
          skipped_count: skippedBase + results.skipped,
          skip_reasons: JSON.stringify(skipReasons),
          user_id,
        });
        if (advanced === 0) {
          throw new ConflictError(
            `Import ${import_id} advanced past row ${chunkStartRow} in another run; this run stopped rather than double-counting it`,
          );
        }
      }
    }

    // Bulk-inserted rows get their record slugs in one set-based pass (spec §1).
    try {
      await backfillMissingSlugs(this.getRepo().db, 'households', tenant_id);
    } catch (err) {
      logger.error({ err }, 'Failed to backfill household slugs after import');
    }

    // What was lost and why. The job handler discards the returned errorMessages, so an
    // import that dropped a batch used to read as a clean success on the History page.
    try {
      await this.importsRepo.update({
        tenant_id,
        id: import_id,
        row: {
          skip_reasons: JSON.stringify(skipReasons),
          error_message:
            errorMessages.length > 0 ? [...new Set(errorMessages)].join('; ').substring(0, ERROR_MESSAGE_MAX) : null,
          updatedby_id: user_id,
          updated_at: new Date(),
        } as unknown as OperationDataType<'data_imports', 'update'>,
      });
    } catch (err) {
      logger.error({ err }, 'Failed to persist final household import stats');
    }

    return {
      inserted: results.inserted,
      errors: results.errors,
      skipped: skippedBase + results.skipped,
      errorMessages,
    };
  }
}
