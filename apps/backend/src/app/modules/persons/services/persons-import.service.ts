import { sql } from 'kysely';
import type { Transaction } from 'kysely';

import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BadRequestError, ConflictError } from '../../../errors/app-errors';
import { chunkRows, IMPORT_CHUNK_SIZE } from '../../../lib/import-rows';
import { backfillMissingSlugs } from '../../../lib/slug';
import { backfillPersonPublicIds } from '../../../lib/person-public-id';
import { resolveCampaignPin } from '../../../lib/campaign-pin';
import { importRowsFailureText } from '../../../lib/failure-text';
import { LOCK_TIMEOUT, MISSING_REFERENCE, runAgainAfterCollision } from '../../../lib/run-again';
import { logger } from '../../../logger';
import { countNewSubscribers } from '../../billing/import-subscribers';
import { CustomFieldsRepo } from '../../../lib/custom-fields.repo';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { createUploadImport } from '../../imports/upload-intake';
import { PersonsServiceBase } from './persons-service.base';
import {
  classifyChunkRows,
  pairPersonsWithTags,
  resolveWithinFileDuplicates,
  SKIP_REASONS_CAP,
} from './persons-import.stages';
import type {
  ChunkTally,
  ImportSkipReason,
  PersonsChunkOutcome,
  PersonsImportContext,
  PersonsImportOptions,
  PersonsImportRun,
  TagRecord,
  ValidEntry,
} from './persons-import.stages';
import {
  createMissingHouseholds,
  fillBlankFieldsOfMatchedPersons,
  findExistingHouseholdsByAddress,
  findMergesThatAddAnAddress,
  insertPersons,
  insertPersonTagMaps,
  queueAutomationTriggers,
  resolveBlankHousehold,
  resolveCompanies,
  rowsThatUseTheirCompany,
  splitByExistingEmail,
  stillExisting,
  subscribeImportedPersons,
  writeElectoralAreas,
} from './persons-import.writes';

/** Longest text stored in `data_imports.error_message` — the History page shows it inline. */
const ERROR_MESSAGE_MAX = 1000;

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

function isImportSkipReason(value: unknown): value is ImportSkipReason {
  if (typeof value !== 'object' || value === null) return false;
  if (!('row' in value) || !('reason' in value)) return false;
  return typeof value.row === 'number' && typeof value.reason === 'string';
}

/** The skip reasons a previous run persisted on `data_imports.skip_reasons` (jsonb → JS array). */
function storedSkipReasons(stored: unknown): ImportSkipReason[] {
  return Array.isArray(stored) ? stored.filter(isImportSkipReason) : [];
}

/**
 * Upload-based intake for `persons.import`: the browser PUT the raw CSV to blob storage via
 * `imports.getUploadUrl`, and the mutation carries only the signed handle and the column
 * mapping. The `import_csv` background job stream-parses the file server-side.
 */
export interface PersonsUploadImportInput {
  upload_handle: string;
  /** Stringified 0-based CSV column index → import field key (PersonsImportMappingObj). */
  mapping: Record<string, string>;
  file_name?: string | null;
  tags?: string[];
  duplicate_decision?: 'merge' | 'skip' | 'import_new';
  list_name?: string;
  /** The user confirmed that everyone in the file agreed to get email, so the import subscribes them. */
  email_consent_confirmed?: boolean;
  /** The campaign the import is for; the caller's own, or the office context, when absent (Campaigns §15). */
  campaign_id?: string;
}

export class PersonsImportService extends PersonsServiceBase {
  /**
   * Upload-based intake: verify the handle and size, record the import, and enqueue the
   * `import_csv` job — the file is already in blob storage, so nothing row-shaped happens here.
   */
  private async importFromUpload(input: PersonsUploadImportInput, auth: IAuthKeyPayload) {
    // An import belongs to the campaign the user works in, so the list it creates is one they can open.
    // An Admin works in the campaign selected in the browser, which the request names.
    const campaign_id = await this.campaignsRepo.resolveForWrite({
      tenant_id: auth.tenant_id,
      campaign_id: input.campaign_id,
    });
    await this.assertListNameUsable(auth.tenant_id, campaign_id, input.list_name);
    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    const autoTag = `Imported-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const tags = [...(input.tags ?? []), autoTag].filter((t) => !!t && t.trim().length > 0);

    const created = await createUploadImport({
      auth,
      importsRepo: this.importsRepo,
      storageService: this.storageService,
      source: 'persons',
      input,
      fallbackFileName: `${autoTag}.csv`,
      tagName: autoTag,
      jobExtras: {
        campaign_id,
        tags,
        duplicate_decision: input.duplicate_decision ?? 'skip',
        list_name: input.list_name ?? null,
        email_consent_confirmed: input.email_consent_confirmed ?? false,
      },
    });

    return {
      inserted: 0,
      errors: 0,
      skipped: 0,
      tag: autoTag,
      file_name: created.file_name,
      import_id: created.import_id,
      tenant_id: auth.tenant_id,
      campaign_id,
      status: 'pending',
    };
  }

  /** How many of these addresses the import would add to the subscriber count. */
  public async countNewSubscribers(
    input: { emails: string[]; duplicate_decision: 'merge' | 'skip' | 'import_new'; campaign_id?: string },
    auth: IAuthKeyPayload,
  ): Promise<{ added: number }> {
    const campaignId = await this.campaignsRepo.resolveForWrite({
      tenant_id: auth.tenant_id,
      campaign_id: input.campaign_id,
    });
    const added = await countNewSubscribers(
      auth.tenant_id,
      {
        emails: new Set(input.emails.map((email) => email.toLowerCase())),
        duplicateDecision: input.duplicate_decision,
        campaignId,
      },
      this.personsRepo.db,
    );
    return { added };
  }

  /**
   * Refuses a list name that a smart list or a household list of the campaign already has. Imported
   * people cannot be added to either, and a second list cannot take the name.
   */
  private async assertListNameUsable(
    tenant_id: string,
    campaign_id: string,
    listName: string | undefined,
  ): Promise<void> {
    const name = listName?.trim();
    if (!name || !campaign_id) return;
    const sameName = await this.listsRepo.findByNameInCampaign({ tenant_id, campaign_id, name });
    const taken = sameName[0];
    if (!taken || sameName.some((list) => list.object === 'people' && !list.is_dynamic)) return;
    const kind = taken.object === 'people' ? 'smart list' : 'household list';
    throw new BadRequestError(
      `"${taken.name}" is already the name of a ${kind}, and imported people cannot be added to it. Choose another list name.`,
    );
  }

  /**
   * Upload-based intake is the ONLY request shape since 2026-08-05 — the legacy rows-in-body
   * variant (rows + source_csv + client-computed skips in the mutation) was removed once the
   * wizard stopped sending it.
   */
  public async importRows(input: PersonsUploadImportInput, auth: IAuthKeyPayload) {
    return this.importFromUpload(input, auth);
  }

  /**
   * Background-job half of the people CSV import. Reads the progress an earlier run stored, then
   * takes the rows a chunk at a time: sort out the rows worth importing, write them in one
   * transaction that also moves the resume cursor, and record a chunk that wrote nothing after the
   * fact. After the last chunk it backfills identifiers, stores the final facts for the History
   * page, logs the activity and queues the usage check.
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
    options?: PersonsImportOptions,
  ) {
    const { ctx, run } = await this.startImportRun(import_id, tenant_id, user_id, campaign_id, tags, skipped, options);
    const { results, errorMessages } = run;
    const { skippedBase } = ctx;

    for await (const chunk of chunkRows(rows, IMPORT_CHUNK_SIZE)) {
      const chunkStartRow = run.rowsSeen;
      run.rowsSeen += chunk.length;

      // 1. Sanitize and classify all valid rows in the chunk upfront
      const validEntries = classifyChunkRows(chunk, chunkStartRow, run, ctx.customFields);

      // Whether this chunk's transaction committed — committed chunks persist their counters and
      // resume offset inside the transaction; rolled-back and all-skipped chunks are recorded
      // after the fact below.
      let chunkCommitted = false;

      if (validEntries.length > 0) {
        chunkCommitted = await this.importChunkInOneTransaction(ctx, run, validEntries, chunkStartRow);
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

    await this.backfillRecordIdentifiers(tenant_id);
    await this.persistFinalImportFacts(ctx, run);
    await this.logImportActivity(ctx, run);
    await this.queueUsageLimitCheckIfAnyImported(ctx, run);

    return {
      inserted: results.inserted,
      errors: results.errors,
      skipped: skippedBase + results.skipped,
      merged: results.merged,
      households_created: results.households_created,
      tag_id: run.autoTagId,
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
    options: PersonsImportOptions | undefined,
  ): Promise<{ ctx: PersonsImportContext; run: PersonsImportRun }> {
    const households = new HouseholdRepo();
    const duplicateDecision = options?.duplicateDecision ?? 'skip';

    // Crash/continuation resume: every per-chunk counter write below also records, atomically
    // with the chunk's inserts, how many source rows have been durably consumed
    // (`processed_row_offset`). A re-entering run (worker crash recovered by stale-job recovery,
    // or a continuation job) finds a non-zero offset; its caller has already stream-skipped that
    // many rows, so totals, the skip-reason list and the row numbering continue from what the
    // database holds instead of restarting from zero — which is what used to re-import from the
    // start.
    const importState = await this.importsRepo.db
      .selectFrom('data_imports')
      .select([
        'processed_row_offset',
        'inserted_count',
        'error_count',
        'skipped_count',
        'merged_count',
        'households_created',
        'skip_reasons',
        'tag_id',
        'error_message',
      ])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', import_id)
      .executeTakeFirst();
    const resumeOffset = Number(importState?.processed_row_offset ?? 0);
    const resuming = resumeOffset > 0;
    // On resume the pre-processing skips (wizard/count-pass) are already inside the stored
    // skipped_count, so the base contribution must not be added a second time.
    const skippedBase = resuming ? 0 : skipped;

    const results: {
      inserted: number;
      errors: number;
      households_created: number;
      skipped: number;
      merged: number;
    } = {
      inserted: resuming ? Number(importState?.inserted_count ?? 0) : 0,
      errors: resuming ? Number(importState?.error_count ?? 0) : 0,
      households_created: resuming ? Number(importState?.households_created ?? 0) : 0,
      skipped: resuming ? Number(importState?.skipped_count ?? 0) : 0,
      merged: resuming ? Number(importState?.merged_count ?? 0) : 0,
    };
    // Rows kept downloadable with the reason each was skipped (History page, spec §17) —
    // seeded with the wizard's own client-side skips (bad-email "Skip") on a fresh run, or with
    // the reasons earlier runs already persisted when resuming; appended to below.
    const skipReasons: Array<{ row: number; email?: string; reason: string }> = resuming
      ? storedSkipReasons(importState?.skip_reasons)
      : [...(options?.clientSkipReasons ?? [])];

    // Seeded from the text earlier segments stored, exactly as skipReasons is seeded above. The
    // final write replaces the whole error_message column, so without this a later segment that
    // happened to be clean stored NULL and erased what an earlier segment recorded, even though
    // error_count still counted those rows.
    const errorMessages: string[] = resuming ? storedErrorMessages(importState?.error_message) : [];
    const cachedBlankHouseholdId: string | null = null;
    // Companies resolved so far, keyed by lower(name) — merged from each chunk's
    // transaction only after it commits, so a rolled-back create is never reused.
    const companyIdByName = new Map<string, string>();
    const tagIdByName = new Map<string, string>();
    const autoTagId: string | null = resuming && importState?.tag_id != null ? String(importState.tag_id) : null;
    const autoTag = tags.find((t) => t.startsWith('Imported-')) || tags[0];
    // Static list every imported/merged person joins (spec §17), resolved lazily inside the
    // first chunk transaction that has members for it and cached for the rest of the run.
    const staticListId: string | null = null;

    // Which jurisdiction a boundary map created by this import belongs to, unless its column names one
    // level of government (a state house district). A spreadsheet never says, so the importing
    // campaign's own jurisdiction is the best available answer, and 'other' is the honest default for a
    // workspace that has not declared one. Same rule as the households importer
    // (modules/households/controller.ts), so a workspace that imports both files ends up with one set
    // of maps rather than two.
    const importCampaign = campaign_id
      ? await this.personsRepo.db
          .selectFrom('campaigns')
          .select('jurisdiction')
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', campaign_id)
          .executeTakeFirst()
      : undefined;
    const importJurisdiction = importCampaign?.jurisdiction ?? 'other';

    // Total rows consumed from the source so far — replaces rows.length now
    // that the source may be a lazy iterator (also drives 1-based row numbers).
    // Starts at the resume offset: the caller already stream-skipped that many rows.
    const rowsSeen = resumeOffset;

    return {
      ctx: {
        import_id,
        tenant_id,
        user_id,
        campaign_id,
        tags,
        options,
        duplicateDecision,
        skippedBase,
        autoTag,
        importJurisdiction,
        households,
        customFields: await new CustomFieldsRepo().list(tenant_id),
      },
      run: {
        results,
        skipReasons,
        errorMessages,
        cachedBlankHouseholdId,
        companyIdByName,
        tagIdByName,
        autoTagId,
        staticListId,
        rowsSeen,
      },
    };
  }

  /**
   * Imports one chunk's valid rows in a single transaction: claims the chunk's slice of the file by
   * moving the resume cursor, then writes the rows and the counters. Returns true when the
   * transaction committed. Mutates the run: after a commit it adds the chunk's totals, skip reasons
   * and caches; after a rollback it counts every row of the chunk as an error and names it. A chunk the
   * database cancelled because of other work at the same moment (a second import, a merge) is run again
   * first, which leaves the run as it was. When
   * another run of the same import has moved the cursor it rethrows that `ConflictError` and
   * leaves the run alone.
   */
  private async importChunkInOneTransaction(
    ctx: PersonsImportContext,
    run: PersonsImportRun,
    validEntries: ValidEntry[],
    chunkStartRow: number,
  ): Promise<boolean> {
    const { tenant_id, import_id } = ctx;
    const { results, skipReasons, errorMessages, companyIdByName } = run;
    // Set when the compare-and-set below finds the stored offset is no longer where this run
    // left it, which means a second delivery of the same import is running. That is not a row
    // error to count and carry on from — it aborts the run (see the rethrow in the catch).
    let offsetConflict = false;
    try {
      const importChunk = () =>
        this.personsRepo.transaction().execute(async (trx) => {
          // Claim this chunk's slice of the file before doing any work in the transaction.
          // The cursor moves by compare-and-set: the update only lands while the stored offset
          // is still exactly where this run read it. Two concurrent deliveries of one import
          // (a continuation queued before the first job's completion write landed, then that
          // job requeued) both start from the same offset; whichever reaches this statement
          // second matches no row, throws, and the whole transaction — inserts included —
          // rolls back. This importer's email dedupe only covers the default 'skip' duplicate
          // decision, so this is what stops 'import_new' and 'merge' runs writing rows twice.
          // Doing it first also takes the cursor row's lock before any insert work is wasted.
          const advanced = await trx
            .updateTable('data_imports')
            .set({ processed_row_offset: run.rowsSeen })
            .where('tenant_id', '=', tenant_id)
            .where('id', '=', import_id)
            .where('processed_row_offset', '=', chunkStartRow)
            .executeTakeFirst();
          if (Number(advanced?.numUpdatedRows ?? 0) === 0) {
            offsetConflict = true;
            throw new ConflictError(
              `Import ${import_id} advanced past row ${chunkStartRow} in another run; this chunk was rolled back rather than imported twice`,
            );
          }

          return this.writeChunkRows(trx, ctx, run, validEntries);
        });
      // The ids kept from earlier chunks stay: each run checks that they still exist. Looking the records
      // up by the names in the file instead would add a renamed tag, list or company a second time.
      const outcome = await runAgainAfterCollision(importChunk, { also: [MISSING_REFERENCE, LOCK_TIMEOUT] });

      // The workflow triggers and the static-list memberships were queued/written inside
      // the transaction above; nothing per-person runs out here any more.
      results.inserted += outcome.insertedPersons.length;
      results.merged += outcome.mergedPersonIds.length;
      results.households_created += outcome.householdsCreatedDelta;
      results.skipped += outcome.skippedDelta;
      skipReasons.push(...outcome.chunkSkipReasons);
      if (outcome.blankHouseholdId) run.cachedBlankHouseholdId = outcome.blankHouseholdId;
      for (const [lowerName, companyId] of outcome.companyIdByName) companyIdByName.set(lowerName, companyId);
      for (const [lowerName, tagId] of outcome.tagIdByName) run.tagIdByName.set(lowerName, tagId);
      if (outcome.autoTagId) run.autoTagId = outcome.autoTagId;
      if (outcome.staticListId) run.staticListId = outcome.staticListId;
      return true;
    } catch (err: unknown) {
      // A duplicate concurrent run is not a data error: counting these rows as failures and
      // carrying on would let the losing run overwrite the winner's counters. Stop the run.
      if (offsetConflict) throw err;
      // If the chunk transaction fails, count all valid rows in the chunk as errors
      results.errors += validEntries.length;
      const message = importRowsFailureText(err);
      errorMessages.push(message);
      logger.error({ err, message }, 'Import chunk failed');
      // Name the rows that were lost. Without this the History page shows an error count
      // with nothing behind it, and the user has no way to tell which rows to re-import.
      for (const entry of validEntries) {
        if (skipReasons.length >= SKIP_REASONS_CAP) break;
        skipReasons.push({
          row: entry.rowNumber,
          email: entry.sanitized.email,
          reason: `Row ${entry.rowNumber} was not imported: its batch failed and was rolled back (${message})`,
        });
      }
      return false;
    }
  }

  /**
   * Everything one chunk writes after its slice of the file has been claimed: households, electoral
   * areas, companies, persons, tags, automation triggers, list memberships, and last the chunk's
   * counters and skip reasons. Must run inside the chunk's transaction. Reads the run and does not
   * change it: the caller adds the returned outcome to the run only after the commit.
   */
  private async writeChunkRows(
    trx: Transaction<Models>,
    ctx: PersonsImportContext,
    run: Readonly<PersonsImportRun>,
    validEntries: ValidEntry[],
  ): Promise<PersonsChunkOutcome> {
    const { tenant_id, user_id, import_id, campaign_id, tags, options, skippedBase } = ctx;
    const { results, skipReasons } = run;
    let localBlankHouseholdId = run.cachedBlankHouseholdId;
    let localAutoTagId = run.autoTagId;
    // Skips discovered inside the transaction are folded into the running totals only
    // once it commits. A chunk that rolls back has its rows counted as errors instead,
    // and counting them here as well made one failed row count twice.
    const tally: ChunkTally = { householdsCreatedDelta: 0, skippedDelta: 0, chunkSkipReasons: [] };
    const { chunkSkipReasons } = tally;

    // Decide what happens to each row before creating anything for it, so a skipped row leaves no
    // empty household, company or tag behind.
    const { mergeEntries, insertEntries } = await splitByExistingEmail(trx, ctx, validEntries, skipReasons, tally);
    const { attemptEntries, mergedRows } = resolveWithinFileDuplicates(
      insertEntries,
      ctx.duplicateDecision,
      skipReasons,
      tally,
    );
    const keptEntries = [...attemptEntries, ...mergeEntries.map((m) => m.entry)];
    const moves = await findMergesThatAddAnAddress(trx, ctx, mergeEntries);

    localBlankHouseholdId = await resolveBlankHousehold(trx, ctx, attemptEntries, localBlankHouseholdId, tally);
    const householdIdByKey = await findExistingHouseholdsByAddress(trx, ctx, validEntries);
    const housedEntries = [...attemptEntries, ...[...moves.values()].map((m) => m.entry)];
    await createMissingHouseholds(trx, ctx, housedEntries, householdIdByKey, tally);
    // Every row, skipped ones included: an area is a fact about an address already on file.
    await writeElectoralAreas(trx, ctx, validEntries, householdIdByKey);

    const localCompanyIdByName = await resolveCompanies(
      trx,
      ctx,
      rowsThatUseTheirCompany(attemptEntries, mergeEntries),
      run.companyIdByName,
    );
    const companyIdFor = (entry: ValidEntry): string | null => {
      const name = entry.sanitized.company;
      return name ? (localCompanyIdByName.get(name.toLowerCase()) ?? null) : null;
    };

    const insertedPersons = await insertPersons(
      trx,
      ctx,
      attemptEntries,
      localBlankHouseholdId,
      householdIdByKey,
      companyIdFor,
    );
    const mergedPersonIds = await fillBlankFieldsOfMatchedPersons(
      trx,
      ctx,
      mergeEntries,
      companyIdFor,
      moves,
      householdIdByKey,
    );
    // A row merged into an earlier row of this chunk counts as merged into the person of that row.
    const insertedIdByEmail = new Map(insertedPersons.map((p) => [p.email?.toLowerCase(), String(p.id)]));
    for (const row of mergedRows) {
      const personId = insertedIdByEmail.get(row.sanitized.email?.toLowerCase());
      if (personId) mergedPersonIds.push(personId);
      else tally.skippedDelta += 1; // The earlier row was not inserted; `pairPersonsWithTags` says why.
    }

    const tagged = await this.upsertChunkTags(trx, ctx, keptEntries, localAutoTagId, run.tagIdByName);
    const { tagRecords, tagIdByName } = tagged;
    localAutoTagId = tagged.localAutoTagId;
    const personTags = pairPersonsWithTags({
      tags,
      tagRecords,
      insertedPersons,
      attemptEntries,
      mergeEntries,
      skipReasons,
      tally,
    });
    const newTagPairs = await insertPersonTagMaps(trx, ctx, personTags);

    // 6. Queue the automation triggers as background jobs — INSIDE this transaction, so a
    // rollback discards them with the rows (transactional outbox; same shipped pattern as
    // list creation's trigger_list_joined). Firing them inline, one awaited evaluation per
    // person, added minutes at 100k rows. Semantics preserved: contact_created only for
    // newly-inserted persons; tag_added only for `.returning()`-confirmed new person/tag
    // pairs (merged persons included); no list_joined firing on import (deliberate hold).
    const contactCreatedIds = insertedPersons.map((p) => String(p.id));
    await queueAutomationTriggers(trx, ctx, contactCreatedIds, personTags, newTagPairs);

    // 7. Static list membership for this chunk's imported + merged persons (spec §17) —
    // also inside the transaction, so a crash can never lose a committed chunk's
    // memberships and a resumed run never re-adds them (the insert skips conflicts).
    let localStaticListId = run.staticListId;
    const listMemberIds = [...contactCreatedIds, ...mergedPersonIds];
    if (options?.listName && listMemberIds.length > 0) {
      localStaticListId = await this.addImportedPersonsToStaticList(
        tenant_id,
        user_id,
        campaign_id,
        options.listName,
        listMemberIds,
        trx,
        localStaticListId,
      );
    }

    // The user confirmed that everyone in the file agreed to get email.
    if (options?.emailConsentAt) {
      await subscribeImportedPersons(trx, ctx, listMemberIds, options.emailConsentAt);
    }

    // 8. The chunk's counters and its skip reasons — in the SAME transaction as its rows
    // and as the cursor move at the top of this transaction. Committed-rows-without-offset
    // (re-import on resume) and offset-without-rows (row loss) are both impossible, and a
    // crash loses at most the in-flight chunk's skip reasons, never a committed chunk's.
    await this.importsRepo.update(
      {
        tenant_id,
        id: import_id,
        row: {
          tag_id: localAutoTagId,
          inserted_count: results.inserted + insertedPersons.length,
          error_count: results.errors,
          skipped_count: skippedBase + results.skipped + tally.skippedDelta,
          merged_count: results.merged + mergedPersonIds.length,
          households_created: results.households_created + tally.householdsCreatedDelta,
          skip_reasons: JSON.stringify([...skipReasons, ...chunkSkipReasons]),
          updatedby_id: user_id,
          updated_at: new Date(),
        },
      },
      trx,
    );

    return {
      insertedPersons,
      mergedPersonIds,
      skippedDelta: tally.skippedDelta,
      chunkSkipReasons,
      householdsCreatedDelta: tally.householdsCreatedDelta,
      blankHouseholdId: localBlankHouseholdId,
      companyIdByName: localCompanyIdByName,
      tagIdByName,
      autoTagId: localAutoTagId,
      staticListId: localStaticListId,
    };
  }

  /**
   * Chunk step 4. Finds or creates each tag the chunk uses, once per distinct name. Returns the tag
   * records and the import's own tag id. That id is read again for each chunk, because staff can
   * delete the tag between two chunks; `knownAutoTagId` is the answer only when the import has no tag
   * of its own. `remembered` holds the tags of the chunks before this one: after a rename they are not
   * found by the name in the file. Must run inside the chunk's transaction.
   */
  private async upsertChunkTags(
    trx: Transaction<Models>,
    ctx: PersonsImportContext,
    keptEntries: ValidEntry[],
    knownAutoTagId: string | null,
    remembered: ReadonlyMap<string, string>,
  ): Promise<{ tagRecords: TagRecord[]; tagIdByName: Map<string, string>; localAutoTagId: string | null }> {
    const { tenant_id, user_id, tags, autoTag } = ctx;
    // 4. Upsert each unique tag name exactly once (not once per row) —
    // the batch-level tags plus every name from a mapped Tags column,
    // deduplicated case-insensitively (first casing wins).
    const uniqueTagNames = new Map<string, string>(); // lower(name) -> original casing
    for (const name of [...tags, ...keptEntries.flatMap((e) => e.sanitized.tags)]) {
      if (!uniqueTagNames.has(name.toLowerCase())) uniqueTagNames.set(name.toLowerCase(), name);
    }
    const tagIdByName = await this.tagsRepo.findOrAddAll(trx, {
      tenant_id,
      user_id,
      names: uniqueTagNames.keys(),
      remembered,
    });
    const tagRecords = [...tagIdByName].map(([lowerName, id]) => ({
      name: uniqueTagNames.get(lowerName) ?? lowerName,
      id,
    }));
    const autoTagId = autoTag === undefined ? undefined : tagIdByName.get(autoTag.toLowerCase());
    return { tagRecords, tagIdByName, localAutoTagId: autoTagId ?? knownAutoTagId };
  }

  /**
   * Records a chunk that committed nothing (every row blank, or its transaction rolled back): the
   * run's counters, skip reasons and the moved resume cursor, in one compare-and-set update. Throws
   * `ConflictError` when another run of the same import has already moved the cursor.
   */
  private async recordUncommittedChunk(
    ctx: PersonsImportContext,
    run: Readonly<PersonsImportRun>,
    chunkStartRow: number,
  ): Promise<void> {
    const { tenant_id, user_id, import_id, skippedBase } = ctx;
    const { results, skipReasons } = run;
    const advanced = await this.importsRepo.db
      .updateTable('data_imports')
      .set({
        // Not tag_id: a committed chunk has stored it, and the tag may have been deleted since.
        inserted_count: results.inserted,
        error_count: results.errors,
        skipped_count: skippedBase + results.skipped,
        merged_count: results.merged,
        households_created: results.households_created,
        skip_reasons: JSON.stringify(skipReasons),
        processed_row_offset: run.rowsSeen,
        updatedby_id: user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', import_id)
      .where('processed_row_offset', '=', chunkStartRow)
      .executeTakeFirst();
    if (Number(advanced?.numUpdatedRows ?? 0) === 0) {
      throw new ConflictError(
        `Import ${import_id} advanced past row ${chunkStartRow} in another run; this run stopped rather than double-counting it`,
      );
    }
  }

  /** After the last chunk: gives bulk-inserted persons, households and companies their identifiers. A failure is logged, not thrown. */
  private async backfillRecordIdentifiers(tenant_id: string): Promise<void> {
    // Bulk-inserted rows get their identifiers in one set-based pass (spec §1):
    // persons get an opaque public_id + display slug, households a name slug.
    try {
      await backfillPersonPublicIds(this.personsRepo.db, tenant_id);
      await backfillMissingSlugs(this.personsRepo.db, 'households', tenant_id);
      await backfillMissingSlugs(this.personsRepo.db, 'companies', tenant_id);
    } catch (err) {
      logger.error({ err }, 'Failed to backfill record identifiers after import');
    }
  }

  /** After the last chunk: stores the tags applied, the skip reasons and the failure text on the import. A failure is logged, not thrown. */
  private async persistFinalImportFacts(ctx: PersonsImportContext, run: Readonly<PersonsImportRun>): Promise<void> {
    const { tenant_id, user_id, import_id, tags } = ctx;
    const { results, skipReasons, errorMessages } = run;
    // Final History-page facts: every tag actually applied, and the reason
    // each skipped row was skipped (spec §17 — "skipped rows stay
    // downloadable with the reason each was skipped").
    try {
      await this.importsRepo.update({
        tenant_id,
        id: import_id,
        row: {
          merged_count: results.merged,
          tags_applied: JSON.stringify(tags),
          skip_reasons: JSON.stringify(skipReasons),
          // What went wrong, if anything did. The job handler discards the returned
          // errorMessages, so an import that lost a batch used to read as a clean success.
          // Repeated chunk failures usually carry the same message, so store it once.
          error_message:
            errorMessages.length > 0 ? [...new Set(errorMessages)].join('; ').substring(0, ERROR_MESSAGE_MAX) : null,
          updatedby_id: user_id,
          updated_at: new Date(),
        },
      });
    } catch (err) {
      logger.error({ err }, 'Failed to persist final import stats');
    }
  }

  /** After the last chunk: writes the import to the user activity log. A failure is logged, not thrown. */
  private async logImportActivity(ctx: PersonsImportContext, run: Readonly<PersonsImportRun>): Promise<void> {
    const { tenant_id, user_id, import_id, tags, autoTag, skippedBase } = ctx;
    const { results } = run;
    // Log the user activity
    try {
      await this.userActivity.log({
        tenant_id,
        user_id,
        activity: 'import',
        entity: 'persons',
        quantity: results.inserted,
        metadata: {
          rows_received: run.rowsSeen,
          tags_applied: tags.slice(0, 10),
          auto_tag: autoTag,
          households_created: results.households_created,
          errors: results.errors,
          skipped: skippedBase + results.skipped,
          import_id,
          ...(ctx.options?.emailConsentAt ? { email_consent_confirmed_at: ctx.options.emailConsentAt } : {}),
        },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log import activity');
    }
  }

  /** After the last chunk: queues the plan usage check when the import added or merged anyone. A failure is logged, not thrown. */
  private async queueUsageLimitCheckIfAnyImported(
    ctx: PersonsImportContext,
    run: Readonly<PersonsImportRun>,
  ): Promise<void> {
    const { tenant_id } = ctx;
    const { results } = run;
    if (results.inserted + results.merged > 0) {
      try {
        const { queueUsageLimitCheck } = await import('../../billing/usage-limits');
        await queueUsageLimitCheck(tenant_id, this.personsRepo.db);
      } catch (err) {
        logger.error({ err }, 'Failed to queue duplicate maintenance job or usage check for imported persons');
      }
    }
  }

  /**
   * Find-or-create a static people list by exact, case-insensitive name and add the given person
   * ids to it (spec §17 "add everyone to a static list"). The list of the campaign a new one would
   * be created in is preferred over another campaign's. Called once per committed import chunk,
   * inside that chunk's transaction, so a crash can never lose a committed chunk's memberships
   * and a rolled-back chunk leaves no list behind. Returns the list id so the caller can cache it
   * across chunks (`knownListId` skips the find-or-create on every chunk after the first).
   */
  private async addImportedPersonsToStaticList(
    tenant_id: string,
    user_id: string,
    campaign_id: string,
    listName: string,
    personIds: string[],
    trx: Transaction<Models>,
    knownListId: string | null,
  ): Promise<string | null> {
    const trimmedName = listName.trim();
    if (!trimmedName) return null;

    // Staff can delete the list between two chunks. It is then found by name or made again.
    const listExists = knownListId && (await stillExisting(trx, 'lists', tenant_id, [knownListId])).has(knownListId);
    let listId = listExists ? knownListId : undefined;
    let listCampaignId = campaign_id;
    if (!listId) {
      // Campaigns §15 — this runs in the import job, where no campaign is bound to the context, so ask
      // for the importer's own limit. Without it an Editor could name another campaign's list and add
      // people to it. Admins and Owners may add to any campaign's list.
      const importer = await trx
        .selectFrom('authusers')
        .select(['role', 'campaign_id'])
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', user_id)
        .executeTakeFirst();
      const pin = importer
        ? await resolveCampaignPin(trx, { tenant_id, role: importer.role, campaign_id: importer.campaign_id })
        : campaign_id || null;
      listCampaignId = pin ?? campaign_id;
      const existingList = await trx
        .selectFrom('lists')
        .select(['id'])
        .where('tenant_id', '=', tenant_id)
        .where(sql`lower(name)`, '=', trimmedName.toLowerCase())
        .where('object', '=', 'people')
        .where('is_dynamic', '=', false)
        .$if(pin !== null, (qb) => qb.where('campaign_id', '=', pin))
        .$if(!!listCampaignId, (qb) => qb.orderBy(sql`campaign_id = ${listCampaignId}`, 'desc'))
        .orderBy('id')
        .limit(1)
        .executeTakeFirst();
      if (existingList?.id != null) listId = String(existingList.id);
    }

    if (!listId) {
      // `lists.campaign_id` is NOT NULL (Campaigns §15 — every segment belongs to a context), so
      // a new list can only be created when the import runs under a campaign. Without one the
      // members can still join an existing list found by name above.
      if (!listCampaignId) return null;
      // The request refuses a name that a smart list or a household list has, but one may have
      // taken it since. The unique (tenant, campaign, name) index would then fail every chunk, so
      // use the next free name, or the static list an earlier run already made under it.
      let name = trimmedName;
      for (let attempt = 1; ; attempt++) {
        const sameName = await this.listsRepo.findByNameInCampaign(
          { tenant_id, campaign_id: listCampaignId, name },
          trx,
        );
        const usable = sameName.find((list) => list.object === 'people' && !list.is_dynamic);
        if (usable) listId = String(usable.id);
        if (usable || sameName.length === 0) break;
        name = attempt === 1 ? `${trimmedName} (import)` : `${trimmedName} (import ${attempt})`;
      }
      if (!listId) {
        const created = await this.listsRepo.add(
          {
            row: {
              tenant_id,
              campaign_id: listCampaignId,
              name,
              description: `Created by the CSV import wizard on ${new Date().toLocaleDateString()}.`,
              object: 'people',
              is_dynamic: false,
              definition: null,
              status: 'idle',
              createdby_id: user_id,
              updatedby_id: user_id,
            } as OperationDataType<'lists', 'insert'>,
          },
          trx,
        );
        if (created?.id != null) listId = String(created.id);
      }
    }
    if (!listId) return null;

    const resolvedListId = listId;
    const uniqueIds = [...new Set(personIds)];
    const rows = uniqueIds.map((person_id) => ({
      tenant_id,
      list_id: resolvedListId,
      person_id,
      createdby_id: user_id,
      updatedby_id: user_id,
    })) as OperationDataType<'map_lists_persons', 'insert'>[];

    // A person may already belong to this list (a resumed run's overlap with a committed chunk,
    // or re-running an import into the same list) — the primary key is (tenant_id, list_id,
    // person_id), so skip rows that would collide instead of failing the batch.
    await trx
      .insertInto('map_lists_persons')
      .values(rows)
      .onConflict((oc) => oc.columns(['tenant_id', 'list_id', 'person_id']).doNothing())
      .execute();

    return resolvedListId;
  }
}
