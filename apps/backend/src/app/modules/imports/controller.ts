import type { IAuthKeyPayload, ImportListItem } from '../../../../../../libs/common/src';

import { isPrivilegedRole } from '../../../../../../libs/common/src';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../errors/app-errors';
import { BaseController } from '../../lib/base.controller';
import { IMPORT_FAILED_MESSAGE, IMPORT_ROWS_FAILED_MESSAGE, importFailureText } from '../../lib/failure-text';
import { queueUnusedUploadCleanup } from '../../lib/jobs/unused-upload-queue';
import { signUploadHandle } from '../../lib/signed-download';
import { LONG_STATEMENT_TIMEOUT_MS, extendStatementTimeout } from '../../lib/statement-timeout';
import { StorageService } from '../../lib/storage.service';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { assertUploadAllowed } from '../../lib/upload-content-types';
import { logger } from '../../logger';
import crypto from 'crypto';
import { endVolunteerAccess } from '../companion-access/end-volunteer-access';
import { HouseholdRepo } from '../households/repositories/households.repo';
import { PersonsRepo } from '../persons/repositories/persons.repo';
import { CompaniesRepo } from '../companies/repositories/companies.repo';
import { TasksRepo } from '../tasks/repositories/tasks.repo';
import type { DataImportWithStats } from './repositories/imports.repo';
import { ImportedRecordsRepo } from './repositories/imported-records.repo';
import { ImportsRepo } from './repositories/imports.repo';

/** The subset of an import row this module's access rule needs. */
export interface ImportOwnershipRow {
  createdby_id: string | null;
}

/** The subset of a caller this module's access rule needs — satisfied by both the tRPC
 *  `IAuthKeyPayload` and the REST `RestAuthContext`. */
export interface ImportActor {
  user_id: string;
  role?: string | null;
}

/**
 * May `actor` download the file behind `row`?
 *
 * The retained upload is the member's own raw contact list, kept under their name in a file that
 * outlives the request. `data_imports.id` comes from a sequence and is therefore guessable inside
 * a tenant, so tenant scoping alone is not a boundary — any member could walk the ids and pull
 * every list the workspace has ever uploaded. Same rule and same reasoning as `canAccessExport`
 * in the exports module. A row with no recorded uploader predates attribution and stays readable
 * tenant-wide.
 */
export function canAccessImport(row: ImportOwnershipRow, actor: ImportActor): boolean {
  if (row.createdby_id == null || row.createdby_id === '') return true;
  if (String(row.createdby_id) === String(actor.user_id)) return true;
  return isPrivilegedRole(actor.role);
}

/**
 * What an import's people are attached to elsewhere in the workspace, counted per import id.
 *
 * "Also delete people" cascades far beyond the people themselves, and the dialog used to say only
 * how many people it had found. These are the record types a member would want to know about
 * before ticking it.
 */
interface PeopleDependentCounts {
  donationCount: number;
  issuedReceiptCount: number;
  eventRegistrationCount: number;
  campaignSubscriptionCount: number;
  /** A member limited to one campaign is told that other campaigns hold such records, not how many. */
  hasOtherCampaignRecords: boolean;
}

const EMPTY_DEPENDENT_COUNTS: PeopleDependentCounts = {
  donationCount: 0,
  issuedReceiptCount: 0,
  eventRegistrationCount: 0,
  campaignSubscriptionCount: 0,
  hasOtherCampaignRecords: false,
};

type CountKey = Exclude<keyof PeopleDependentCounts, 'hasOtherCampaignRecords'>;

export class ImportsController extends BaseController<'data_imports', ImportsRepo> {
  private readonly personsRepo = new PersonsRepo();
  private readonly householdsRepo = new HouseholdRepo();
  private readonly companiesRepo = new CompaniesRepo();
  private readonly tasksRepo = new TasksRepo();
  private readonly importedRecords = new ImportedRecordsRepo();

  constructor() {
    super(new ImportsRepo());
  }

  /**
   * Mint a short-lived write-only SAS URL so the wizard can PUT the raw CSV straight to
   * blob storage instead of sending it inside a tRPC mutation body (which the 1 MiB
   * Fastify body limit caps). Mirrors `files.getUploadUrl`.
   *
   * The key lives under `imports/source/<tenantId>/` — the same namespace the import
   * mutations already write their retained source CSV to. Once an import names the file in
   * `data_imports.source_file_key`, the 90-day retention sweep, the delete-import blob
   * cleanup and the workspace wipe find it there. Until then only the job queued here knows
   * it: when no import has named the file a day later, the job deletes it. Deliberately NO
   * `files` table row is created: import source files must not appear in the Files UI or
   * count against the storage quota.
   */
  public async getUploadUrl(
    auth: IAuthKeyPayload,
    input: { filename: string; mimeType?: string | null },
  ): Promise<{ uploadUrl: string; uploadHandle: string }> {
    // Reject the upload before minting a SAS, so a refused type never reaches storage.
    assertUploadAllowed(input.filename, input.mimeType);
    // The filename is deliberately not part of the key — a server-generated uuid is,
    // so the client cannot influence the key at all.
    const storageKey = `imports/source/${auth.tenant_id}/${crypto.randomUUID()}.csv`;
    await queueUnusedUploadCleanup(auth.tenant_id, storageKey);
    const uploadUrl = await new StorageService().generateWriteSasUrl(storageKey);
    // The key itself is deliberately NOT returned — the client hands back the signed
    // handle instead, so it can never choose which blob the import reads.
    return { uploadUrl, uploadHandle: signUploadHandle(storageKey, auth.tenant_id) };
  }

  public async list(auth: IAuthKeyPayload): Promise<ImportListItem[]> {
    const rows = await this.getRepo().getAllWithStats({ tenant_id: auth.tenant_id });
    const dependents = await this.countPeopleDependents(auth.tenant_id);
    return rows.map((row) => this.mapToListItem(row, dependents.get(row.id) ?? EMPTY_DEPENDENT_COUNTS, auth));
  }

  /**
   * Count, per import, the records attached to the people that import created.
   *
   * Read-only and tenant-scoped on both sides of every join. Four grouped queries for the whole
   * page rather than four per row: the History page lists every import a workspace has ever run.
   */
  private async countPeopleDependents(tenantId: string): Promise<Map<string, PeopleDependentCounts>> {
    const counts = new Map<string, PeopleDependentCounts>();

    // Campaigns §15 — these records belong to a campaign, so a member limited to one campaign gets the
    // numbers for that campaign only.
    const pin = pinnedCampaignId();

    const bump = (key: CountKey, row: { file_id: unknown; cnt: unknown; total: unknown }): void => {
      if (row.file_id == null) return;
      const id = String(row.file_id);
      const entry = counts.get(id) ?? { ...EMPTY_DEPENDENT_COUNTS };
      entry[key] = Number(row.cnt ?? 0);
      if (Number(row.total ?? 0) > entry[key]) entry.hasOtherCampaignRecords = true;
      counts.set(id, entry);
    };

    const donations = await this.importedRecords.countDonationsByImport(tenantId, pin);
    for (const row of donations) bump('donationCount', row);

    const receipts = await this.importedRecords.countIssuedReceiptsByImport(tenantId, pin);
    for (const row of receipts) bump('issuedReceiptCount', row);

    const registrations = await this.importedRecords.countEventRegistrationsByImport(tenantId, pin);
    for (const row of registrations) bump('eventRegistrationCount', row);

    const subscriptions = await this.importedRecords.countCampaignSubscriptionsByImport(tenantId, pin);
    for (const row of subscriptions) bump('campaignSubscriptionCount', row);

    return counts;
  }

  public async deleteImport(
    input: {
      id: string;
      deleteContacts?: boolean;
      deletePeople?: boolean;
      deleteHouseholds?: boolean;
      deleteCompanies?: boolean;
      deleteTasks?: boolean;
    },
    auth: IAuthKeyPayload,
  ): Promise<{ deleted: boolean; contactsRemoved: boolean }> {
    const stats = await this.getRepo().getOneWithStats({ tenant_id: auth.tenant_id, id: input.id });
    if (!stats) throw new NotFoundError('We couldn’t find that import. It may have been deleted.');
    // Deleting an import can delete shared people, so it follows the same rule as its downloads.
    if (!canAccessImport(stats, auth)) {
      throw new ForbiddenError('Only the person who ran this import, or an Admin or Owner, can delete it.');
    }

    if (stats.status === 'pending' || stats.status === 'processing') {
      throw new BadRequestError('This import is still running. Wait until it has finished, then delete it.');
    }

    const wantsPeopleDeletion = Boolean(input.deletePeople || input.deleteContacts);
    if (wantsPeopleDeletion) {
      await this.assertNoIssuedReceipts(auth.tenant_id, stats.id);
      if (await this.importedRecords.hasOngoingPledges(auth.tenant_id, stats.id)) {
        throw new BadRequestError(
          "Some people from this import have a monthly gift that is still running, so they can't be deleted. " +
            'Cancel those monthly gifts first. Otherwise their cards would still be charged.',
        );
      }
    }
    const wantsHouseholdDeletion = Boolean(input.deleteHouseholds);
    const wantsCompanyDeletion = Boolean(input.deleteCompanies);
    const wantsTaskDeletion = Boolean(input.deleteTasks);

    // The row holds the only copy of these storage keys, so it must be read BEFORE the delete
    // transaction — dropping the row first orphans the files permanently with nothing left to
    // find them by, which is exactly what this path used to do: every uploaded CSV a member
    // deleted from History stayed in storage forever. The blobs themselves are removed after the
    // transaction commits, so a transaction that rolls back leaves the import whole, files
    // included, instead of a surviving row whose download button now fails.
    const payloadKey = await this.getRepo().findPayloadKey(auth.tenant_id, stats.id);

    await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await extendStatementTimeout(trx, LONG_STATEMENT_TIMEOUT_MS);

        // Every id in this transaction is derivable from `file_id`, so dependent tables are
        // cleared with `IN (SELECT id … WHERE file_id = …)` semi-joins and the rows themselves
        // deleted by the file_id predicate — no id array ever leaves the database. The previous
        // shape materialized every imported id into JS and bound it into `IN (…)` lists: multi-
        // megabyte statements, and a hard failure past 65,535 rows (Postgres caps bind
        // parameters per statement at 65,535) — the paid-plan import cap is 100k, so "undo
        // import" failed on exactly the largest imports.

        // 1. Delete people
        if (wantsPeopleDeletion) {
          const importedPersonIds = this.importedRecords.importedPersonIdsQuery(trx, auth.tenant_id, stats.id);
          await endVolunteerAccess(trx, auth.tenant_id, importedPersonIds);
          await this.importedRecords.deleteTagLinksOfImportedPeople(trx, auth.tenant_id, stats.id);
          await this.importedRecords.deleteListLinksOfImportedPeople(trx, auth.tenant_id, stats.id);
          await this.importedRecords.deleteImportedPeople(trx, auth.tenant_id, stats.id);
        } else {
          await this.personsRepo.clearFileIdForImport(
            { tenant_id: auth.tenant_id, import_id: stats.id, user_id: auth.user_id },
            trx,
          );
        }

        // 2. Delete households
        if (wantsHouseholdDeletion) {
          await this.importedRecords.deleteEmptyImportedHouseholds(trx, auth.tenant_id, stats.id);
        }
        // Every household kept, whether by choice or because somebody lives there, is no longer
        // attributed to an import that is about to be gone.
        await this.householdsRepo.clearFileIdForImport(
          { tenant_id: auth.tenant_id, import_id: stats.id, user_id: auth.user_id },
          trx,
        );

        // 3. Delete companies
        if (wantsCompanyDeletion) {
          await this.importedRecords.clearCompanyOfPeopleInImportedCompanies(trx, {
            tenant_id: auth.tenant_id,
            import_id: stats.id,
            user_id: auth.user_id,
          });
          await this.importedRecords.deleteImportedCompanies(trx, auth.tenant_id, stats.id);
        } else {
          await this.companiesRepo.clearFileIdForImport(
            { tenant_id: auth.tenant_id, import_id: stats.id, user_id: auth.user_id },
            trx,
          );
        }

        // 4. Delete tasks
        if (wantsTaskDeletion) {
          await this.importedRecords.deleteSubtasksOfImportedTasks(trx, auth.tenant_id, stats.id);
          await this.importedRecords.deleteCommentsOfImportedTasks(trx, auth.tenant_id, stats.id);
          await this.importedRecords.deleteAttachmentsOfImportedTasks(trx, auth.tenant_id, stats.id);
          await this.importedRecords.deleteImportedTasks(trx, auth.tenant_id, stats.id);
        } else {
          await this.tasksRepo.clearFileIdForImport(
            { tenant_id: auth.tenant_id, import_id: stats.id, user_id: auth.user_id },
            trx,
          );
        }

        await this.getRepo().delete({ tenant_id: auth.tenant_id, id: stats.id }, trx);
      });

    await this.deleteImportBlobs(auth.tenant_id, stats.id, [stats.source_file_key, payloadKey]);

    return { deleted: true, contactsRemoved: wantsPeopleDeletion };
  }

  /**
   * Refuse a people-delete while any of those people holds an issued donation receipt.
   *
   * An issued receipt is a tax document that names a donor; deleting the person leaves it pointing
   * at a record that no longer exists. Receipts are immutable once issued, so the only correct
   * order is to cancel them first — hence a refusal rather than a cascade.
   */
  private async assertNoIssuedReceipts(tenantId: string, importId: string): Promise<void> {
    const count = await this.importedRecords.countIssuedReceiptsForImport(tenantId, importId);
    if (count > 0) {
      // Receipts belong to campaigns and only Admins and Owners cancel them, so a limited member
      // learns what to do without the number.
      if (pinnedCampaignId() !== null) {
        throw new BadRequestError(
          "Some people from this import have issued donation receipts, so they can't be deleted. " +
            'Ask an Admin or Owner to cancel those receipts first.',
        );
      }
      throw new BadRequestError(
        `${count} issued donation receipt${count === 1 ? '' : 's'} belong to people from this import. ` +
          'Cancel those receipts first. An issued receipt must keep pointing at a real donor record.',
      );
    }
  }

  /**
   * Remove the blobs an import owns: the retained original upload (`source_file_key`), and the
   * normalized row payload the import job reads. A successful import job already deletes the
   * payload; one that failed or never ran has not.
   *
   * Best-effort by design — `StorageService.delete` is `deleteIfExists`, so an already-gone blob
   * is a success, and a genuine storage failure only leaks bytes and must not block the delete the
   * member asked for.
   */
  private async deleteImportBlobs(
    tenantId: string,
    importId: string,
    keys: ReadonlyArray<string | null>,
  ): Promise<void> {
    const storageService = new StorageService();

    for (const key of keys) {
      if (!key) continue;
      try {
        await storageService.delete(key);
      } catch (err) {
        logger.error({ err, tenantId, importId, key }, 'Failed to delete an import blob while deleting the import');
      }
    }
  }

  private mapToListItem(
    row: DataImportWithStats,
    dependents: PeopleDependentCounts,
    actor: ImportActor,
  ): ImportListItem {
    const ownedByOther = !canAccessImport(row, actor);
    const tagMissing = !row.tag_exists || row.tag_assignment_count === 0;
    const canDeleteContacts = row.contact_count > 0 && !tagMissing;

    return {
      id: row.id,
      fileName: row.file_name,
      source: row.source,
      tagName: row.tag_name,
      tagMissing,
      createdAt: row.created_at,
      processedAt: row.processed_at,
      createdBy: row.createdby_id
        ? {
            id: row.createdby_id,
            name: row.created_by_name,
            email: row.created_by_email,
          }
        : null,
      insertedCount: row.inserted_count,
      errorCount: row.error_count,
      skippedCount: row.skipped_count,
      mergedCount: row.merged_count,
      tagsApplied: row.tags_applied,
      rowCount: row.row_count,
      householdsCreated: row.households_created,
      contactCount: row.contact_count,
      householdCount: row.household_count,
      companyCount: row.company_count,
      taskCount: row.task_count,
      donationCount: dependents.donationCount,
      issuedReceiptCount: dependents.issuedReceiptCount,
      eventRegistrationCount: dependents.eventRegistrationCount,
      campaignSubscriptionCount: dependents.campaignSubscriptionCount,
      hasOtherCampaignRecords: dependents.hasOtherCampaignRecords,
      status: row.status,
      errorMessage: row.error_message
        ? importFailureText(
            row.error_message,
            row.status === 'failed' ? IMPORT_FAILED_MESSAGE : IMPORT_ROWS_FAILED_MESSAGE,
          )
        : null,
      canDeleteContacts,
      sourceFileSize: row.source_file_size,
      canDownloadSource: !ownedByOther && !!row.source_file_key,
      canDownloadSkipped: !ownedByOther && row.skip_reasons.length > 0,
      ownedByOther,
    };
  }
}
