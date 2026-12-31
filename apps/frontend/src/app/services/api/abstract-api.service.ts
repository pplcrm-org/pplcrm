import { signal, Service } from '@angular/core';
import {
  DataExportRecordType,
  ExportCsvInputType,
  ExportCsvResponseType,
  getAllOptionsType,
  LogInstantExportInputType,
  MAX_BULK_IDS,
  QueueExportInputType,
} from '../../../../../../libs/common/src';
import { PartialBulkError } from './api-error';
import { TRPCService } from './trpc-service';
import { TRPCClient } from '@trpc/client';
import type { TRPCRouter } from '../../../../../backend/src/app/modules/trpc';

import { Models } from '../../../../../../libs/common/src/lib/kysely.models';

@Service()
export abstract class AbstractAPIService<T extends keyof Models, U> extends TRPCService {
  protected abstract readonly endpointName: keyof TRPCClient<TRPCRouter>;

  /**
   * Whether these records can carry tags. False unless the entity says otherwise, because most
   * services answer `attachTag` without saving anything. The grid offers "Add tag" only when true.
   */
  public readonly supportsTags: boolean = false;

  public readonly refreshCount = signal(0);

  public triggerRefresh() {
    this.refreshCount.update((n) => n + 1);
  }
  public abstract add(row: U, options?: unknown): Promise<Partial<T> | unknown>;

  public abstract addMany(rows: U[]): Promise<Partial<T>[] | unknown>;

  public abstract attachTag(id: string, tag_name: string, type?: 'tag' | 'issue'): Promise<unknown>;

  public abstract count(): Promise<number>;

  public async delete(id: string): Promise<boolean> {
    const endpoint = this.api[this.endpointName] as {
      delete: { mutate: (id: string) => Promise<unknown> };
    };
    if (!endpoint) {
      throw new Error(`Endpoint for "${String(this.endpointName)}" not found on tRPC client.`);
    }
    return (await endpoint.delete.mutate(id)) !== null;
  }

  public async deleteMany(ids: string[]): Promise<boolean> {
    const endpoint = this.api[this.endpointName] as {
      delete: { mutate: (id: string) => Promise<unknown> };
      deleteMany?: { mutate: (ids: string[]) => Promise<unknown> };
    };
    if (!endpoint) {
      throw new Error(`Endpoint for "${String(this.endpointName)}" not found on tRPC client.`);
    }
    if ('deleteMany' in endpoint && endpoint.deleteMany) {
      const { deleteMany } = endpoint;
      const results = await this.sendInChunks(ids, (chunk) => deleteMany.mutate(chunk));
      return results.every((result) => result !== null);
    }
    // Fallback for entities without a deleteMany endpoint: bounded parallelism, not one
    // unbounded Promise.all that fires a request per id all at once.
    let allOk = true;
    const FALLBACK_DELETE_CHUNK = 25;
    for (let i = 0; i < ids.length; i += FALLBACK_DELETE_CHUNK) {
      // All of them are awaited, also after a refusal: the caller reads the list again when this
      // ends, and a deletion still on its way would remove a row that the list has just shown.
      const results = await Promise.allSettled(ids.slice(i, i + FALLBACK_DELETE_CHUNK).map((id) => this.delete(id)));
      const refused = results.find((result) => result.status === 'rejected');
      if (refused) throw refused.reason;
      allOk = results.every((result) => result.status === 'fulfilled' && result.value) && allOk;
    }
    return allOk;
  }

  /**
   * Send a bulk mutation as sequential calls of at most MAX_BULK_IDS ids, and return each call's
   * answer. The backend caps one call at that many ids while "select all matching" can hold far
   * more; an oversized array is refused whole by input validation, so the action simply fails.
   * Every bulk method, including a subclass's override, must send its ids through this.
   *
   * Each call commits on its own. If a later one fails, the earlier ones stay done and the
   * failure is thrown as a `PartialBulkError` that says how many ids were already handled.
   */
  protected async sendInChunks<R>(ids: string[], send: (chunk: string[]) => Promise<R>): Promise<R[]> {
    const results: R[] = [];
    for (let i = 0; i < ids.length; i += MAX_BULK_IDS) {
      try {
        results.push(await send(ids.slice(i, i + MAX_BULK_IDS)));
      } catch (err) {
        throw i === 0 ? err : new PartialBulkError(err, i);
      }
    }
    return results;
  }

  /**
   * Attach one tag to many records. The default falls back to one mutation per id for entities
   * without a bulk endpoint; entities that have `attachTagToMany` (persons, households) override
   * this with chunked single-round-trip calls. Refuses entities without tags, so that a caller
   * never reports a tag that was not saved.
   */
  public async attachTagToMany(ids: string[], tag_name: string, type: 'tag' | 'issue' = 'tag'): Promise<void> {
    if (!this.supportsTags) throw new Error(`"${String(this.endpointName)}" records cannot be tagged.`);
    for (const id of ids) {
      await this.attachTag(id, tag_name, type);
    }
  }

  /**
   * Remove one tag from many records. Answers how many of them had it. Only entities with a bulk
   * endpoint (persons, households) support this; the grid offers it when `supportsTags` is true.
   */
  public detachTagFromMany(_ids: string[], _tag_name: string, _type: 'tag' | 'issue' = 'tag'): Promise<number> {
    return Promise.reject(new Error(`"${String(this.endpointName)}" records cannot be untagged in bulk.`));
  }

  /**
   * Ids of every row matching `options` (same filters and sort as getAll), fetched ids-only so a
   * 100k-row match costs ~1MB, not hundreds of full rows per page. `capped` is true when the
   * server stopped at its MAX_SELECT_ALL_IDS ceiling — the caller must then say "first N of M
   * selected", never "all M". Returns null for entities without the endpoint; the datagrid then
   * falls back to one full-row page and reports the cap honestly from the response's count.
   */
  public getMatchingIds(
    _options?: getAllOptionsType,
  ): Promise<{ ids: string[]; count: number; capped: boolean } | null> {
    return Promise.resolve(null);
  }

  public abstract detachTag(id: string, tag_name: string, type?: 'tag' | 'issue'): Promise<unknown>;

  public abstract getAll(options?: getAllOptionsType): Promise<{ rows: Record<string, unknown>[]; count: number }>;

  public abstract getAllArchived(
    options?: getAllOptionsType,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }>;

  public abstract getById(id: string): Promise<unknown>;

  public abstract getTags(id: string, type?: 'tag' | 'issue'): Promise<string[]>;

  public abstract update(id: string, data: U, options?: unknown): Promise<Partial<T>[] | unknown>;

  public abstract exportCsv(input: ExportCsvInputType): Promise<ExportCsvResponseType>;

  public queueExport(input: QueueExportInputType): Promise<DataExportRecordType> {
    const exportsEndpoint = this.api.exports as {
      queue: { mutate: (input: QueueExportInputType) => Promise<DataExportRecordType> };
    };
    return exportsEndpoint.queue.mutate(input);
  }

  public logInstantExport(input: LogInstantExportInputType): Promise<DataExportRecordType> {
    const exportsEndpoint = this.api.exports as {
      logInstant: { mutate: (input: LogInstantExportInputType) => Promise<DataExportRecordType> };
    };
    return exportsEndpoint.logInstant.mutate(input);
  }
}
