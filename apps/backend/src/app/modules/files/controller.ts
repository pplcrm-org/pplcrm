import { BaseController } from '../../lib/base.controller';
import { FilesRepo } from './repositories/files.repo';
import { StorageService } from '../../lib/storage.service';
import type { IAuthKeyPayload } from '../../../../../../libs/common/src/lib/auth';
import type { getAllOptionsType } from '../../../../../../libs/common/src';
import { logger } from '../../logger';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../errors/app-errors';
import { describeFileReferences, findFileReferences, isReceiptSignatureFile } from '../../lib/file-references';
import { OUTSIDE_CAMPAIGN_MESSAGE } from '../../lib/base.repo';
import { currentFileReader } from '../../lib/file-access';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { getPlanLimits } from '../billing/usage-limits';
import { verifyUploadHandle } from '../../lib/signed-download';
import { sanitizeFilename } from '../../lib/storage-key';
import { assertUploadAllowed, safeMimeType } from '../../lib/upload-content-types';
import { uploadedFileSize } from '../../lib/uploaded-file-size';

const LARGEST_FILES_LIMIT = 5;

export class FilesController extends BaseController<'files', FilesRepo> {
  private storageService = new StorageService();

  constructor() {
    super(new FilesRepo());
  }

  public async getAllFiles(
    auth: IAuthKeyPayload,
    options?: NonNullable<getAllOptionsType> & { entityType?: string; entityId?: string },
  ) {
    return this.getRepo().getAllWithCounts({ tenant_id: auth.tenant_id, options, reader: currentFileReader(auth) });
  }

  public async getUsageSummary(auth: IAuthKeyPayload) {
    const tenant = await this.getRepo().findTenantStoragePlan(auth.tenant_id);

    const planLimits = getPlanLimits(
      tenant?.subscription_plan as string | null | undefined,
      tenant?.subscription_quantity ?? 1,
    );
    const [usedBytes, largestFiles] = await Promise.all([
      this.getRepo().getTotalBytes(auth.tenant_id),
      this.getRepo().getLargestFiles(auth.tenant_id, LARGEST_FILES_LIMIT, currentFileReader(auth)),
    ]);

    return {
      usedBytes,
      quotaBytes: planLimits.storageBytes,
      planLabel: (tenant?.subscription_plan as string | null | undefined) || 'Free trial',
      largestFiles,
    };
  }

  public async registerFile(
    input: {
      filename: string;
      mimeType?: string | null;
      uploadHandle: string;
      sha256Hex?: string | null;
      entityType?: string | null;
      entityId?: string | null;
    },
    auth: IAuthKeyPayload,
  ) {
    // The storage key is re-derived from the signed handle minted by getUploadUrl, never
    // taken from the client. A client-chosen key would let any tenant register a row
    // pointing at another tenant's blob and then download or delete it — the row lookup
    // downstream is tenant-scoped, but the blob it dereferences would not be.
    const storageKey = verifyUploadHandle(input.uploadHandle, auth.tenant_id);

    // A newsletter's files are attached to it when it is sent, so this is a change to that newsletter.
    const pin = pinnedCampaignId();
    if (pin !== null && input.entityType === 'newsletter' && input.entityId) {
      const allowed = await this.getRepo().newsletterInCampaign({
        tenant_id: auth.tenant_id,
        newsletter_id: input.entityId,
        campaign_id: pin,
      });
      if (!allowed) throw new NotFoundError(OUTSIDE_CAMPAIGN_MESSAGE);
    }

    // Re-checked here as well as at getUploadUrl (finding M11): registerFile is a separate
    // call, so the filename recorded on the row is not necessarily the one that was vetted.
    assertUploadAllowed(input.filename, input.mimeType);

    if (input.sha256Hex) {
      // A record finds its files by the entity on the row, so a file uploaded for one record reuses only
      // that record's own row. Another record's copy is stored separately, and can be deleted separately.
      const existing = await this.getRepo().findBySha256({
        tenant_id: auth.tenant_id,
        sha256_hex: input.sha256Hex,
        entity: input.entityType ? { type: input.entityType, id: input.entityId || null } : undefined,
        reader: currentFileReader(auth),
      });
      if (existing) {
        // Clean up the newly uploaded duplicate file from storage since we won't be using it
        try {
          await this.storageService.delete(storageKey);
        } catch (err) {
          logger.error({ err }, `Failed to clean up duplicate file ${storageKey}`);
        }
        return existing;
      }
    }

    // Size is read back from storage, never declared by the client: the browser PUTs
    // straight to Azure via the write SAS, so a self-reported byte count is unverifiable
    // and declaring 0 would skip the quota check entirely. A file that is not there yet is
    // refused: its row would say 0 bytes, and what is uploaded afterwards would never count.
    const sizeBytes = await uploadedFileSize(this.storageService, storageKey);
    if (sizeBytes === null) throw new BadRequestError('We couldn’t find the uploaded file. Upload it again.');

    // Storage quota: enforce the plan's storage cap before recording the file, otherwise the limit
    // is only ever measured after the fact by the async usage job (and by then the bytes are
    // already stored). Dedup hits above add no bytes, so they're exempt. The blob has already been
    // uploaded to storage by the client SAS flow, so a rejected upload is cleaned up here.
    if (sizeBytes > 0) {
      const tenant = await this.getRepo().findTenantStoragePlan(auth.tenant_id);
      const quotaBytes = getPlanLimits(
        tenant?.subscription_plan ?? null,
        tenant?.subscription_quantity ?? 1,
      ).storageBytes;
      if (Number.isFinite(quotaBytes)) {
        const usedBytes = await this.getRepo().getTotalBytes(auth.tenant_id);
        if (usedBytes + sizeBytes > quotaBytes) {
          try {
            await this.storageService.delete(storageKey);
          } catch (err) {
            logger.error({ err }, `Failed to clean up over-quota upload ${storageKey}`);
          }
          throw new ForbiddenError(
            'This upload would go over your plan’s storage limit. Free up space or upgrade your plan to add more files.',
          );
        }
      }
    }

    return this.add({
      tenant_id: auth.tenant_id,
      filename: sanitizeFilename(input.filename),
      // Never store a client-declared type verbatim — the download route echoes it back as
      // the response Content-Type. Unrecognised types become application/octet-stream.
      mime_type: safeMimeType(input.mimeType),
      size_bytes: sizeBytes,
      storage_key: storageKey,
      sha256_hex: input.sha256Hex || null,
      uploaded_by: auth.user_id,
      entity_type: input.entityType || null,
      entity_id: input.entityId || null,
    });
  }

  public async generateUploadSasUrl(key: string, expiryMinutes = 15): Promise<string> {
    return this.storageService.generateWriteSasUrl(key, expiryMinutes);
  }

  public override async delete(tenant_id: string, id: string, userId?: string): Promise<boolean> {
    // A caller with no campaign limit is an admin (or a job): the reference check below decides for them.
    const reader = currentFileReader({
      tenant_id,
      user_id: userId ?? '0',
      role: pinnedCampaignId() === null ? 'admin' : null,
    });
    const file = await this.getRepo().findStorageKeyById({ tenant_id, id, reader });
    if (!file) return false;

    // Uploads are sha256-deduped, so one files row can serve several features at once. Deleting
    // it here used to take the blob with it and leave an email attachment, an avatar or a person
    // photo pointing at nothing — and five of the seven columns that hold a files.id have no
    // foreign key, so Postgres said nothing. Refuse, and name what is holding it.
    //
    // The entity_type ownership tag is deliberately excluded: this endpoint IS how an owning
    // feature deletes its own file (the newsletter editor calls files.delete to remove an image),
    // so counting the tag would make those files undeletable.
    const referrers = await findFileReferences(this.getRepo().db, tenant_id, id, {
      includeEntityOwnership: false,
    });
    // The receipt signature image has no self-service replace-then-delete flow through this
    // endpoint and no reference column anywhere — `receipts.signature_file_id` is its only
    // liveness pointer, so it stays checked here even with entity ownership otherwise off.
    if (await isReceiptSignatureFile(this.getRepo().db, tenant_id, id)) {
      referrers.push({ table: 'settings', column: 'receipts.signature_file_id', label: 'the receipt signature' });
    }
    if (referrers.length > 0) {
      throw new ConflictError(`This file can't be deleted because ${describeFileReferences(referrers)} still uses it.`);
    }

    const deleted = await super.delete(tenant_id, id, userId);

    // Blob last: a failure here leaks bytes, whereas deleting the blob first would leave a row
    // whose download is permanently broken if the row delete then failed.
    if (deleted && file.storage_key) {
      try {
        await this.storageService.delete(String(file.storage_key));
      } catch (err) {
        logger.error({ err }, `Failed to delete blob for storage key ${String(file.storage_key)}`);
      }
    }
    return deleted;
  }

  public override async deleteMany(tenant_id: string, ids: string[], userId?: string): Promise<boolean> {
    let anyDeleted = false;
    const kept: string[] = [];

    for (const id of ids) {
      try {
        if (await this.delete(tenant_id, id, userId)) anyDeleted = true;
      } catch (err) {
        // One in-use file must not abandon the rest of the selection. Delete what can be
        // deleted, then report the ones that were kept.
        if (err instanceof ConflictError) {
          kept.push(id);
          continue;
        }
        throw err;
      }
    }

    if (kept.length > 0) {
      throw new ConflictError(
        `${kept.length} of ${ids.length} selected files are still used by another record and were kept.`,
      );
    }
    return anyDeleted;
  }
}
