import type { Transaction } from 'kysely';

import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { importRowsFailureText } from '../../../lib/failure-text';
import { chunkRows, IMPORT_CHUNK_SIZE } from '../../../lib/import-rows';
import { LOCK_TIMEOUT, MISSING_REFERENCE, runAgainAfterCollision } from '../../../lib/run-again';
import { backfillMissingSlugs } from '../../../lib/slug';
import { BadRequestError, ConflictError, NotFoundError } from '../../../errors/app-errors';
import { logger } from '../../../logger';
import { createUploadImport } from '../../imports/upload-intake';
import { ensureImportedBoundarySets, writeImportedAreas } from '../electoral-areas';
import { lockHouseholdAddresses } from '../submitted-address';
import { HouseholdsServiceBase } from './households-service.base';
import { classifyChunkRows, planHouseholdInserts, SKIP_REASONS_CAP } from './households-import.stages';
import type {
  CreatedHouseholds,
  Entry,
  HouseholdSkipReason,
  HouseholdsImportContext,
  HouseholdsImportRun,
} from './households-import.stages';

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

/** Longest text stored in `data_imports.error_message`. */
const ERROR_MESSAGE_MAX = 1000;

/**
 * Chunk stage 3b. Records the electoral areas the file named against the households this chunk
 * created. Must run inside the chunk's transaction.
 */
async function writeAreasOfCreatedHouseholds(
  trx: Transaction<Models>,
  ctx: HouseholdsImportContext,
  created: CreatedHouseholds,
  insertedAreas: Record<string, string>[],
): Promise<void> {
  const { tenant_id, user_id, import_id, importJurisdiction } = ctx;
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
      const setIdByField = await ensureImportedBoundarySets(trx, tenant_id, user_id, usedFields, importJurisdiction);
      await writeImportedAreas(trx, tenant_id, areaEntries, setIdByField);
    }
  }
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
      /** The campaign the import is for; the caller's own, or the office context, when absent (Campaigns §15). */
      campaign_id?: string;
    },
    auth: IAuthKeyPayload,
  ) {
    const campaign_id = input.campaign_id
      ? await this.assertCampaignWritable(auth.tenant_id, input.campaign_id)
      : await this.currentCampaign.getCurrentCampaignId(auth);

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

  /** The named campaign, once it is known to be this workspace's own and not archived (Campaigns §15). */
  private async assertCampaignWritable(tenant_id: string, campaign_id: string): Promise<string> {
    const campaign = await this.relatedRepo.findCampaignStatus(tenant_id, campaign_id);
    if (!campaign) throw new NotFoundError('We couldn’t find that campaign.');
    if (campaign.status === 'archived') {
      throw new BadRequestError('This campaign is archived and read-only. Unarchive it to make changes.');
    }
    return campaign_id;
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
    const { ctx, run } = await this.startImportRun(import_id, tenant_id, user_id, campaign_id, tags, skipped);
    const { results, errorMessages } = run;
    const { skippedBase } = ctx;

    for await (const chunk of chunkRows(rows, IMPORT_CHUNK_SIZE)) {
      const chunkStartRow = run.rowsSeen;
      run.rowsSeen += chunk.length;
      // 1. Sanitize and fingerprint valid rows upfront
      const entries = classifyChunkRows(chunk, chunkStartRow, run);

      // Whether this chunk's transaction committed — committed chunks persist their counters and
      // resume offset inside the transaction; everything else is recorded after the fact below.
      let chunkCommitted = false;
      if (entries.length > 0) {
        chunkCommitted = await this.importChunkInOneTransaction(ctx, run, entries, chunkStartRow);
      }

      // A committed chunk already persisted its counters and offset atomically with its rows.
      // Rolled-back and all-skipped chunks are recorded here, after the fact: if the process
      // dies before this write, the chunk simply re-runs on resume — nothing was committed, so
      // nothing can be imported twice or double-counted.
      // Same compare-and-set as the committed path, so a second concurrent delivery cannot
      // silently step the cursor forward here either.
      if (!chunkCommitted) {
        await this.recordUncommittedChunk(ctx, run, chunkStartRow);
      }
    }

    await this.backfillHouseholdSlugs(tenant_id);
    await this.persistFinalImportFacts(ctx, run);

    return {
      inserted: results.inserted,
      errors: results.errors,
      skipped: skippedBase + results.skipped,
      errorMessages,
    };
  }

  /**
   * Setup, once per run. Reads the progress an earlier run of this import stored and the importing
   * campaign's jurisdiction, and returns the read-only context plus the run state, seeded from the
   * stored progress when the run is a resume.
   */
  private async startImportRun(
    import_id: string,
    tenant_id: string,
    user_id: string,
    campaign_id: string,
    tags: string[],
    skipped: number,
  ): Promise<{ ctx: HouseholdsImportContext; run: HouseholdsImportRun }> {
    const results = { inserted: 0, errors: 0, skipped: 0 };
    const errorMessages: string[] = [];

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
    const rowsSeen = resumeOffset;

    return {
      ctx: { import_id, tenant_id, user_id, campaign_id, skippedBase, uniqueTagNames, importJurisdiction },
      run: { results, errorMessages, skipReasons, tagIdByName: new Map(), rowsSeen },
    };
  }

  /**
   * Imports one chunk's rows in a single transaction: claims the chunk's slice of the file by
   * moving the resume cursor, then writes the households and the counters. Returns true when the
   * transaction committed. Mutates the run: after a commit it adds the chunk's totals and skip
   * reasons; after a rollback it counts every row of the chunk as an error and names it. A chunk the
   * database cancelled because of other work at the same moment is run again first. When
   * another run of the same import has moved the cursor it rethrows that `ConflictError` and
   * leaves the run alone.
   */
  private async importChunkInOneTransaction(
    ctx: HouseholdsImportContext,
    run: HouseholdsImportRun,
    entries: Entry[],
    chunkStartRow: number,
  ): Promise<boolean> {
    const { tenant_id, import_id } = ctx;
    const { results, skipReasons, errorMessages } = run;
    // Set when the compare-and-set below finds the stored offset is no longer where this run
    // left it, which means a second delivery of the same import is running. That is not a row
    // error to count and carry on from — it aborts the run (see the rethrow in the catch).
    let offsetConflict = false;
    try {
      // Counted inside the transaction but added to the running totals only after it
      // commits — a chunk that rolls back counts its rows as errors and nothing else.
      const importChunk = () =>
        this.getRepo()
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
              to: run.rowsSeen,
            });
            if (advanced === 0) {
              offsetConflict = true;
              throw new ConflictError(
                `Import ${import_id} advanced past row ${chunkStartRow} in another run; this chunk was rolled back rather than imported twice`,
              );
            }

            return this.writeChunkRows(trx, ctx, run, entries);
          });
      const committed = await runAgainAfterCollision(importChunk, { also: [MISSING_REFERENCE, LOCK_TIMEOUT] });
      results.inserted += committed.inserted;
      results.skipped += committed.skipped;
      skipReasons.push(...committed.chunkSkipReasons);
      for (const [lowerName, tagId] of committed.tagIdByName) run.tagIdByName.set(lowerName, tagId);
      return true;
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
      return false;
    }
  }

  /**
   * Everything one chunk writes after its slice of the file has been claimed: the new households,
   * their electoral areas, the batch tags, and last the chunk's counters and skip reasons. Must run
   * inside the chunk's transaction. Reads the run and does not change it: the caller adds the
   * returned counts and reasons to the run only after the commit.
   */
  private async writeChunkRows(
    trx: Transaction<Models>,
    ctx: HouseholdsImportContext,
    run: Readonly<HouseholdsImportRun>,
    entries: Entry[],
  ): Promise<{
    inserted: number;
    skipped: number;
    chunkSkipReasons: HouseholdSkipReason[];
    tagIdByName: ReadonlyMap<string, string>;
  }> {
    const { tenant_id, user_id, import_id, skippedBase } = ctx;
    const { results, skipReasons } = run;
    let insertedInChunk = 0;
    // 2. Dedupe against existing households by full-address fingerprint
    const uniqueFps = [...new Set(entries.map((e) => e.fp_full).filter((fp): fp is string => fp != null))];
    const existingFps = new Set<string>();
    const findExisting = async (fingerprints: string[]): Promise<void> => {
      if (fingerprints.length === 0) return;
      const existing = await this.getRepo().findExistingFullFingerprints(trx, tenant_id, fingerprints);
      for (const h of existing) {
        if (h.address_fp_full) existingFps.add(h.address_fp_full);
      }
    };
    await findExisting(uniqueFps);
    // Another import or a public submission may be adding one of the new addresses now: wait, look again.
    const newFps = uniqueFps.filter((fp) => !existingFps.has(fp));
    await lockHouseholdAddresses(trx, tenant_id, newFps);
    await findExisting(newFps);

    const { toInsert, insertedAreas, skippedInChunk, chunkSkipReasons } = planHouseholdInserts(
      ctx,
      entries,
      existingFps,
      skipReasons,
    );

    const created = toInsert.length > 0 ? await this.getRepo().addMany({ rows: toInsert }, trx) : [];
    insertedInChunk += created.length;

    await writeAreasOfCreatedHouseholds(trx, ctx, created, insertedAreas);

    const tagIdByName = await this.applyBatchTags(trx, ctx, created, run.tagIdByName);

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
          skip_reasons: JSON.stringify([...skipReasons, ...chunkSkipReasons]),
          updatedby_id: user_id,
          updated_at: new Date(),
        } as unknown as OperationDataType<'data_imports', 'update'>,
      },
      trx,
    );

    return { inserted: insertedInChunk, skipped: skippedInChunk, chunkSkipReasons, tagIdByName };
  }

  /**
   * Chunk stage 4. Finds or creates each batch-level tag and applies all of them to every household
   * this chunk created. Does nothing when the chunk created none or the import has no tags. `remembered`
   * holds the tags of the chunks before this one; returns the tags of this one. Must run inside the
   * chunk's transaction.
   */
  private async applyBatchTags(
    trx: Transaction<Models>,
    ctx: HouseholdsImportContext,
    created: CreatedHouseholds,
    remembered: ReadonlyMap<string, string>,
  ): Promise<ReadonlyMap<string, string>> {
    const { tenant_id, user_id, uniqueTagNames } = ctx;
    // 4. Apply the batch-level tags to every created household
    if (created.length > 0 && uniqueTagNames.size > 0) {
      const names = uniqueTagNames.keys();
      const tagIdByName = await this.tagsRepo.findOrAddAll(trx, { tenant_id, user_id, names, remembered });
      const tagIds = [...tagIdByName.values()];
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
      return tagIdByName;
    }
    return new Map();
  }

  /**
   * Records a chunk that committed nothing (every row blank, or its transaction rolled back): the
   * run's counters, skip reasons and the moved resume cursor, in one compare-and-set update. Throws
   * `ConflictError` when another run of the same import has already moved the cursor.
   */
  private async recordUncommittedChunk(
    ctx: HouseholdsImportContext,
    run: Readonly<HouseholdsImportRun>,
    chunkStartRow: number,
  ): Promise<void> {
    const { tenant_id, user_id, import_id, skippedBase } = ctx;
    const { results, skipReasons } = run;
    const advanced = await this.relatedRepo.recordUncommittedChunk({
      tenant_id,
      import_id,
      from: chunkStartRow,
      to: run.rowsSeen,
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

  /** After the last chunk: gives bulk-inserted households their record slugs. A failure is logged, not thrown. */
  private async backfillHouseholdSlugs(tenant_id: string): Promise<void> {
    // Bulk-inserted rows get their record slugs in one set-based pass (spec §1).
    try {
      await backfillMissingSlugs(this.getRepo().db, 'households', tenant_id);
    } catch (err) {
      logger.error({ err }, 'Failed to backfill household slugs after import');
    }
  }

  /** After the last chunk: stores the skip reasons and the failure text on the import. A failure is logged, not thrown. */
  private async persistFinalImportFacts(
    ctx: HouseholdsImportContext,
    run: Readonly<HouseholdsImportRun>,
  ): Promise<void> {
    const { tenant_id, user_id, import_id } = ctx;
    const { skipReasons, errorMessages } = run;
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
  }
}
