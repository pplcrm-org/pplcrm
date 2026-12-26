import type { RouterOutputs } from '../../../services/api/trpc-types';
import { Service } from '@angular/core';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { ExportCsvInputType, ExportCsvResponseType, getAllOptionsType } from '../../../../../../../libs/common/src';

/** Options for the upload calls and for delete(). */
export interface UploadCallOptions {
  /** Do not show the global error toast; the caller reports failures itself. */
  skipErrorHandler?: boolean;
}

const SKIP_ERROR_HANDLER = { context: { skipErrorHandler: true } };

@Service()
export class FilesService extends AbstractAPIService<'files', unknown> {
  protected override readonly endpointName = 'files';

  public add(_row: unknown) {
    return Promise.resolve({});
  }

  public addMany(rows: unknown[]) {
    return Promise.resolve(rows);
  }

  public attachTag(_id: string, _tag_name: string) {
    return Promise.resolve();
  }

  public count(): Promise<number> {
    return Promise.resolve(0);
  }

  public detachTag(_id: string, _tag_name: string) {
    return Promise.resolve(true);
  }

  /** `context`: `{ skipErrorHandler: true }` for a page that shows a failure itself. */
  public async getAll(
    options?: getAllOptionsType & { entityType?: string; entityId?: string },
    context?: { skipErrorHandler: boolean },
  ) {
    return this.api.files.getAll.query(options, {
      signal: this.ac.signal,
      ...(context ? { context } : {}),
    });
  }

  public getAllArchived(_options?: getAllOptionsType) {
    return Promise.resolve({ rows: [], count: 0 });
  }

  public getById(_id: string) {
    return Promise.resolve(undefined);
  }

  public getTags(_id: string) {
    return Promise.resolve([]);
  }

  public async update(_id: string, _data: unknown) {
    return Promise.resolve({});
  }

  public async getUploadUrl(
    filename: string,
    mimeType?: string | null,
    options?: UploadCallOptions,
  ): Promise<{ uploadUrl: string; uploadHandle: string }> {
    return (await (options?.skipErrorHandler
      ? this.api.files.getUploadUrl.query({ filename, mimeType }, SKIP_ERROR_HANDLER)
      : this.api.files.getUploadUrl.query({ filename, mimeType }))) as {
      uploadUrl: string;
      uploadHandle: string;
    };
  }

  /**
   * `uploadHandle` is the opaque token returned by getUploadUrl — the storage key is
   * derived from it server-side, so the client never names the blob it registers.
   * Size is likewise measured server-side and is not sent.
   */
  public async registerFile(
    data: {
      filename: string;
      mimeType?: string | null;
      uploadHandle: string;
      sha256Hex?: string | null;
      entityType?: string | null;
      entityId?: string | null;
    },
    options?: UploadCallOptions,
  ): Promise<RouterOutputs['files']['registerFile']> {
    return options?.skipErrorHandler
      ? await this.api.files.registerFile.mutate(data, SKIP_ERROR_HANDLER)
      : await this.api.files.registerFile.mutate(data);
  }

  /** `context`: `{ skipErrorHandler: true }` for a page that shows a failure itself. */
  public async getUsageSummary(context?: { skipErrorHandler: boolean }): Promise<{
    usedBytes: number;
    quotaBytes: number;
    planLabel: string;
    largestFiles: {
      id: string;
      filename: string;
      size_bytes: number | null;
      entity_type: string | null;
      entity_id: string | null;
      attachedToLabel: string | null;
    }[];
  }> {
    return this.api.files.getUsageSummary.query(undefined, context ? { context } : {});
  }

  private async computeSha256(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    const hashBuffer = await window.crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * Upload a file straight to storage and register it. `options.skipErrorHandler` stops the global
   * error toast, for a caller that shows its own message for every failure.
   */
  public async uploadFileDirectly(
    file: File,
    entity?: { entityType: string; entityId: string },
    options?: UploadCallOptions,
  ): Promise<RouterOutputs['files']['registerFile']> {
    const { uploadUrl, uploadHandle } = await this.getUploadUrl(file.name, file.type, options);

    const sha256Hex = await this.computeSha256(file);

    const res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'x-ms-blob-type': 'BlockBlob',
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });

    if (!res.ok) {
      throw new Error(`We couldn’t upload the file (error ${res.status}). Try again.`);
    }

    return await this.registerFile(
      {
        filename: file.name,
        mimeType: file.type || null,
        uploadHandle,
        sha256Hex,
        entityType: entity?.entityType || null,
        entityId: entity?.entityId || null,
      },
      options,
    );
  }

  public override async delete(id: string, options?: UploadCallOptions): Promise<boolean> {
    if (!options?.skipErrorHandler) return super.delete(id);
    return (await this.api.files.delete.mutate(id, SKIP_ERROR_HANDLER)) !== null;
  }

  public exportCsv(_input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return Promise.resolve({ csv: '', columns: [], fileName: '', rowCount: 0 });
  }
}
