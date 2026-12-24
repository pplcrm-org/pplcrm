import { Service, inject } from '@angular/core';
import {
  AddListType,
  ChangeListMembersType,
  ExportCsvInputType,
  ExportCsvResponseType,
  QueueExportInputType,
  UpdateListType,
  getAllOptionsType,
} from '../../../../../../../libs/common/src';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';

@Service()
export class ListsService extends AbstractAPIService<'lists', UpdateListType> {
  protected override readonly endpointName = 'lists';

  private readonly campaignContext = inject(CampaignContextService);
  /** Campaigns §15 — scope reads with the campaign that the options name, else the user's active context. */
  private async withContext<T extends { campaignId?: string } | undefined>(options: T, silent?: boolean): Promise<T> {
    if (options?.campaignId) return options;
    const campaignId = await selectedCampaignId(this.campaignContext, { silent });
    return (campaignId ? { ...(options ?? {}), campaignId } : options) as T;
  }

  public async add(row: AddListType) {
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
    const stamped = campaignId ? { ...row, campaign_id: campaignId } : row;
    return (this.api.lists.add.mutate as unknown as (input: any, opts: any) => Promise<any>)(stamped, {
      context: { skipErrorHandler: true },
    });
  }

  public addMany(rows: AddListType[]) {
    return Promise.resolve(rows);
  }

  public attachTag(_id: string, _tag_name: string) {
    return Promise.resolve();
  }

  public count(): Promise<number> {
    return this.api.lists.count.query();
  }

  public detachTag(_id: string, _tag_name: string) {
    return Promise.resolve(false);
  }

  /**
   * `skipErrorHandler`: for a page that shows a failure itself. `allCampaigns`: for a page about the whole
   * workspace; the server still answers someone limited to one campaign with that campaign's lists only.
   */
  public getAll(options?: getAllOptionsType, read?: { skipErrorHandler?: boolean; allCampaigns?: boolean }) {
    return this.getAllWithCounts(options, read);
  }

  // We don't support archives
  public getAllArchived(_options?: getAllOptionsType) {
    return Promise.resolve({ rows: [], count: 0 });
  }

  public async getAllWithCounts(
    options?: getAllOptionsType,
    read?: { skipErrorHandler?: boolean; allCampaigns?: boolean },
  ) {
    const signal = this.ac.signal;
    const skipErrorHandler = read?.skipErrorHandler;
    const scoped = read?.allCampaigns ? options : await this.withContext(options, skipErrorHandler);
    return this.api.lists.getAllWithCounts.query(
      scoped,
      skipErrorHandler ? { signal, context: { skipErrorHandler } } : { signal },
    );
  }

  /** The list pages show a failure themselves. */
  public override async delete(id: string): Promise<boolean> {
    return (await this.api.lists.delete.mutate(id, { context: { skipErrorHandler: true } })) !== null;
  }

  // `context`, here and below: `{ skipErrorHandler: true }` for a page that shows a failure itself.

  public getById(id: string, context?: { skipErrorHandler: boolean }) {
    return context ? this.api.lists.getById.query(id, { context }) : this.api.lists.getById.query(id);
  }

  /** Put people or households on a static list. The caller shows a failure itself. */
  public addMembers(input: ChangeListMembersType) {
    return this.api.lists.addMembers.mutate(input, { context: { skipErrorHandler: true } });
  }

  /** Take people or households off a static list; the records stay. The caller shows a failure itself. */
  public removeMembers(input: ChangeListMembersType) {
    return this.api.lists.removeMembers.mutate(input, { context: { skipErrorHandler: true } });
  }

  public getMembersHouseholds(list_id: string) {
    return this.api.lists.getMembersHouseholds.query(list_id);
  }

  public getMembersPersons(list_id: string) {
    return this.api.lists.getMembersPersons.query(list_id);
  }

  public async getTags(_id: string) {
    return [];
  }

  public update(id: string, data: UpdateListType, context?: { skipErrorHandler: boolean }) {
    return context
      ? this.api.lists.update.mutate({ id, data }, { context })
      : this.api.lists.update.mutate({ id, data });
  }

  public refreshList(id: string, context?: { skipErrorHandler: boolean }) {
    return context ? this.api.lists.refresh.mutate(id, { context }) : this.api.lists.refresh.mutate(id);
  }

  public getListStats(id: string, context?: { skipErrorHandler: boolean }) {
    return context ? this.api.lists.getListStats.query(id, { context }) : this.api.lists.getListStats.query(id);
  }

  public getMemberCount(id: string, context?: { skipErrorHandler: boolean }): Promise<number> {
    return context ? this.api.lists.getMemberCount.query(id, { context }) : this.api.lists.getMemberCount.query(id);
  }

  // getCurrentMembers was removed with its tRPC procedure: it returned the full membership id
  // array, nothing in the frontend ever called it, and the backend consumers use the controller.

  /** Newsletters / forms / turfs that reference this list. Read before a deletion, which goes on without it. */
  public getConsumers(id: string) {
    return this.api.lists.getConsumers.query(id, { context: { skipErrorHandler: true } });
  }

  /** Same scope as the page: only the active campaign's lists. */
  public override async queueExport(input: QueueExportInputType) {
    return super.queueExport({ ...input, options: await this.withContext(input.options) });
  }

  public exportCsv(input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return this.api.lists.exportCsv.mutate(input);
  }
}
