import { Service, inject } from '@angular/core';
import type {
  AddEventType,
  UpdateEventType,
  ExportCsvInputType,
  ExportCsvResponseType,
  getAllOptionsType,
} from '../../../../../../../libs/common/src';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';

@Service()
export class EventsFrontendService extends AbstractAPIService<'events', UpdateEventType> {
  protected override readonly endpointName = 'events';

  private readonly campaignContext = inject(CampaignContextService);

  public async add(row: AddEventType) {
    // Created in the context the user is working in (§15); backend defaults to the office.
    const campaignId = await selectedCampaignId(this.campaignContext);
    return this.api.events.add.mutate(campaignId ? { ...row, campaign_id: campaignId } : row);
  }

  public addMany(_rows: AddEventType[]) {
    return Promise.resolve([]);
  }

  public attachTag(_id: string, _tag_name: string) {
    return Promise.resolve();
  }

  public count(): Promise<number> {
    return this.api.events.getAll.query({ startRow: 0, endRow: 1 }).then((res: { count: number }) => res.count ?? 0);
  }

  public detachTag(_id: string, _tag_name: string) {
    return Promise.resolve(false);
  }

  /**
   * `allCampaigns`, here and below: for a page about the whole workspace. The server still answers someone
   * limited to one campaign with that campaign's events only.
   */
  public async getAll(options?: getAllOptionsType, read?: { allCampaigns?: boolean }) {
    const signal = this.ac.signal;
    return this.api.events.getAll.query(read?.allCampaigns ? options : await this.scoped(options), { signal });
  }

  public async getAllArchived(options?: getAllOptionsType, read?: { allCampaigns?: boolean }) {
    const signal = this.ac.signal;
    const scoped = read?.allCampaigns ? options : await this.scoped(options);
    return this.api.events.getAll.query({ ...scoped, includeArchived: true }, { signal });
  }

  /** Campaigns §15 — the events pages show the active context's events. */
  private async scoped(options?: getAllOptionsType): Promise<getAllOptionsType> {
    const campaignId = await selectedCampaignId(this.campaignContext);
    return campaignId ? { ...(options ?? {}), campaignId } : options;
  }

  public getById(id: string, context?: { skipErrorHandler: boolean }) {
    return context ? this.api.events.getById.query(id, { context }) : this.api.events.getById.query(id);
  }

  public getTags(_id: string) {
    return Promise.resolve([]);
  }

  /** Makes (or returns) the private preview link of an unpublished event. */
  public sharePreview(id: string): Promise<{ preview_token: string }> {
    return this.api.events.sharePreview.mutate(id);
  }

  /** Turns the private preview link off. */
  public stopPreview(id: string): Promise<{ preview_token: null }> {
    return this.api.events.stopPreview.mutate(id);
  }

  public update(id: string, data: UpdateEventType) {
    return this.api.events.update.mutate({ id, data });
  }

  public checkSlugUnique(slug: string, excludeId?: string | null) {
    return this.api.events.checkSlugUnique.query({ slug, excludeId });
  }

  public exportCsv(_input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return Promise.reject(new Error('Event export is not available'));
  }
}
