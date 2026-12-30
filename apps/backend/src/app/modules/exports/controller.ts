import { TRPCError } from '@trpc/server';
import type { IAuthKeyPayload } from '../../../../../../libs/common/src/lib/auth';
import type { LogInstantExportInputType, QueueExportInputType } from '../../../../../../libs/common/src';
import { ExportsRepo } from './repositories/exports.repo';
import { StorageService } from '../../lib/storage.service';
import { BadRequestError, ForbiddenError } from '../../errors/app-errors';
import { exportFailureText } from '../../lib/failure-text';
import { logger } from '../../logger';
import { exportFilterProblem } from './export-filters';
import { EXPORT_ENTITY_TABLE, PRIVILEGED_EXPORT_TABLES, QUICKBOOKS_EXPORT_ENTITY } from './export-tables';
import { isPrivilegedRole } from '../../../../../../libs/common/src';
import { checkDurableRateLimit } from '../../lib/durable-rate-limiter';

/** The subset of an export row this module's access rule needs. */
export interface ExportOwnershipRow {
  user_id: string | null;
}

/** The subset of a caller this module's access rule needs — satisfied by both the tRPC
 *  `IAuthKeyPayload` and the REST `RestAuthContext`. */
export interface ExportActor {
  user_id: string;
  role?: string | null;
}

/**
 * May `actor` read or delete `row`?
 *
 * An export is the requester's: it holds the data they chose to extract, under their name, in a
 * file that outlives the request. Only they and a workspace admin/owner may touch it. Export ids
 * come from a sequence and are therefore guessable within a tenant, so tenant scoping alone is
 * not a boundary. A row with no `user_id` predates attribution and stays readable tenant-wide.
 *
 * Shared by `deleteExport` here and by the download route, which used to authenticate the caller
 * and then look the export up by tenant only — so any member could fetch a colleague's CSV.
 */
export function canAccessExport(row: ExportOwnershipRow, actor: ExportActor): boolean {
  if (row.user_id == null) return true;
  if (String(row.user_id) === String(actor.user_id)) return true;
  return isPrivilegedRole(actor.role);
}

/** Exports a tenant may have waiting at once. Matches the worker's per-tenant in-flight
 *  cap (job-claim.ts), so a deeper queue would only ever wait anyway. */
const MAX_PENDING_EXPORTS = 3;
/** Exports a tenant may queue per hour, however fast they drain. */
const EXPORTS_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;

export class ExportsController {
  private readonly repo = new ExportsRepo();

  /** Refuse a new export when the tenant already has a queue waiting, or has queued too
   *  many this hour. */
  private async assertExportCapacity(tenantId: string): Promise<void> {
    const pendingCount = await this.repo.countPendingOrProcessing(tenantId);

    if (pendingCount >= MAX_PENDING_EXPORTS) {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: `You already have ${MAX_PENDING_EXPORTS} exports in progress. Wait for one to finish before starting another.`,
      });
    }

    await checkDurableRateLimit(
      `queueExport:${tenantId}`,
      EXPORTS_PER_HOUR,
      HOUR_MS,
      'You have queued a lot of exports in the last hour. Try again shortly.',
    );
  }

  public async queueExport(input: QueueExportInputType, auth: IAuthKeyPayload) {
    const entityKey = input.entity?.trim();
    if (!entityKey) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'entity is required' });
    }

    // SECURITY: `queue` is a plain authProcedure, so it is open to every signed-in non-viewer
    // member. A few entities are workspace administration rather than campaign data — see
    // PRIVILEGED_EXPORT_TABLES — and must follow the same admin/owner rule as the rest of the
    // user-management surface. FORBIDDEN, not UNAUTHORIZED: the caller is signed in, just not
    // allowed, and the client force-signs-out on UNAUTHORIZED.
    const table = EXPORT_ENTITY_TABLE[entityKey] ?? entityKey;
    if (PRIVILEGED_EXPORT_TABLES.has(table) && !isPrivilegedRole(auth.role)) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message:
          table === 'authusers'
            ? 'Only admins or owners can export the workspace user list.'
            : 'Only admins or owners can export the workspace activity log.',
      });
    }

    const isQuickBooks = entityKey === QUICKBOOKS_EXPORT_ENTITY;
    const quickbooks = isQuickBooks ? (input.quickbooks ?? null) : null;
    if (isQuickBooks && !quickbooks) {
      throw new BadRequestError('Choose the dates and accounts for QuickBooks.');
    }
    // Payouts show the workspace's bank side, across all campaigns: the rule of the Stripe dashboard link.
    if (quickbooks?.stripe && !isPrivilegedRole(auth.role)) {
      throw new ForbiddenError(
        'Only admins and owners can export Stripe fees and payouts. Clear that option and try again.',
      );
    }

    // Refuse here as well as in the job: the Exports page shows a failed job without its reason.
    const filterProblem = await exportFilterProblem(this.repo.db, auth.tenant_id, table, input.options ?? {});
    if (filterProblem) throw new TRPCError({ code: 'BAD_REQUEST', message: filterProblem });

    // SECURITY (H6): each export streams a full table to blob storage and then sends an
    // email, and nothing capped how many could be queued. Looping this mutation gave
    // unbounded queue depth, unbounded storage (export blobs are not counted against the
    // files quota), and an email fan-out. Bound the queue and the rate.
    await this.assertExportCapacity(auth.tenant_id);

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const fileName = input.fileName?.trim() || `${entityKey}-export-${ts}.csv`;
    const columns = Array.isArray(input.columns) && input.columns.length ? input.columns : null;

    const owner = { tenant_id: auth.tenant_id, user_id: auth.user_id, entity: entityKey, file_name: fileName, columns };
    const exportRecord = await this.repo.db.transaction().execute(async (trx) => {
      const record = await this.repo.create(owner, trx);
      await this.repo.enqueueExportCsvJob(
        {
          ...owner,
          export_id: String(record.id),
          table,
          options: input.options ?? {},
          selected_ids: input.selectedIds ?? null,
          quickbooks,
        },
        trx,
      );
      return record;
    });
    const exportId = String(exportRecord.id);

    return {
      id: exportId,
      entity: entityKey,
      file_name: fileName,
      status: 'pending' as const,
      row_count: null,
      error: null,
      created_at: exportRecord.created_at?.toISOString?.() ?? new Date().toISOString(),
      updated_at: exportRecord.updated_at?.toISOString?.() ?? new Date().toISOString(),
      downloadable: false,
      ownedByOther: false,
      createdBy: {
        id: auth.user_id,
        name: auth.name || null,
        email: null,
      },
    };
  }

  /** Records an export that already downloaded straight to the browser (small/displayed-rows
   * path in the grid toolbar) so it still appears in Exports history — see pplcrm-datagrid.
   * No file is stored server-side, so the record can't be re-downloaded. */
  public async logInstantExport(input: LogInstantExportInputType, auth: IAuthKeyPayload) {
    const exportRecord = await this.repo.createCompleted({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      entity: input.entity,
      file_name: input.fileName,
      row_count: input.rowCount,
    });

    return {
      id: String(exportRecord.id),
      entity: input.entity,
      file_name: input.fileName,
      status: 'completed' as const,
      row_count: input.rowCount,
      error: null,
      created_at: exportRecord.created_at?.toISOString?.() ?? new Date().toISOString(),
      updated_at: exportRecord.updated_at?.toISOString?.() ?? new Date().toISOString(),
      downloadable: false,
      ownedByOther: false,
      createdBy: {
        id: auth.user_id,
        name: auth.name || null,
        email: null,
      },
    };
  }

  public async list(auth: IAuthKeyPayload) {
    const rows = await this.repo.list(auth.tenant_id);
    return rows.map((r) => {
      const name = [r.creator_first_name, r.creator_last_name].filter(Boolean).join(' ').trim();
      // The list is workspace-wide, but downloading and deleting are owner-or-admin only
      // (canAccessExport, shared with the download route). A row the caller may not fetch used
      // to come back with downloadable: true whenever the file existed, so the page offered a
      // button the route answers with 403. Report the restriction instead, so the page can
      // withhold the button *and* say why.
      const accessible = canAccessExport(r, auth);
      return {
        id: String(r.id),
        entity: String(r.entity),
        file_name: String(r.file_name),
        status: r.status as 'pending' | 'processing' | 'completed' | 'failed',
        row_count: r.row_count != null ? Number(r.row_count) : null,
        error: r.error ? exportFailureText(r.error) : null,
        created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        updated_at: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
        downloadable: accessible && r.storage_key != null,
        ownedByOther: !accessible,
        createdBy: r.user_id
          ? {
              id: r.user_id,
              name: name || null,
              email: r.creator_email || null,
            }
          : null,
      };
    });
  }

  public async getById(id: string, auth: IAuthKeyPayload) {
    const row = await this.repo.getById(id, auth.tenant_id);
    if (!row)
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that export. It may have been deleted.' });
    return { ...row, error: row.error ? exportFailureText(row.error) : null };
  }

  public async deleteExport(id: string, auth: IAuthKeyPayload) {
    const row = await this.repo.getById(id, auth.tenant_id);
    if (!row) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that export. It may have been deleted.' });
    }

    // SECURITY (M14): scoped by tenant but not by owner, so any editor could delete a
    // colleague's queued or finished export. See canAccessExport, which the download route
    // shares so the two paths cannot drift.
    if (!canAccessExport(row, auth)) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'You can only delete your own exports.' });
    }

    await this.repo.delete(id, auth.tenant_id);

    if (row.storage_key) {
      try {
        const storageService = new StorageService();
        await storageService.delete(row.storage_key);
      } catch (err) {
        logger.error({ err }, `Failed to delete storage file ${row.storage_key}`);
      }
    }

    return { success: true };
  }

  public getRepo() {
    return this.repo;
  }
}
