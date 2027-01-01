import { Service, signal } from '@angular/core';
import type { AddCustomFieldType, CustomField, UpdateCustomFieldType } from '@common';

import { TRPCService } from './api/trpc-service';

/** The page that asks reports a failure itself. */
const QUIET = { context: { skipErrorHandler: true } };

/**
 * The fields the organization added to its people. Shared by the people table, the person pages, list
 * rules, automation conditions, imports and the settings page.
 */
@Service()
export class CustomFieldsService extends TRPCService {
  private pending: Promise<readonly CustomField[]> | null = null;
  private readonly known = signal<readonly CustomField[]>([]);

  /** The fields as last read, in display order. Empty until `load` has answered. */
  public readonly fields = this.known.asReadonly();

  /** Read the fields. Calls made while a read is running share its answer. */
  public load(): Promise<readonly CustomField[]> {
    this.pending ??= this.read().finally(() => (this.pending = null));
    return this.pending;
  }

  public usesOf(id: string): Promise<{ lists: string[]; automations: string[]; people: number }> {
    return this.api.customFields.usesOf.query({ id }, QUIET);
  }

  public async add(field: AddCustomFieldType): Promise<void> {
    await this.api.customFields.add.mutate(field, QUIET);
  }

  public async update(field: UpdateCustomFieldType): Promise<void> {
    await this.api.customFields.update.mutate(field, QUIET);
  }

  public async reorder(ids: string[]): Promise<void> {
    await this.api.customFields.reorder.mutate({ ids }, QUIET);
  }

  public async delete(id: string): Promise<void> {
    await this.api.customFields.delete.mutate({ id }, QUIET);
  }

  private async read(): Promise<readonly CustomField[]> {
    const fields = await this.api.customFields.list.query(undefined, QUIET);
    this.known.set(fields);
    return fields;
  }
}
