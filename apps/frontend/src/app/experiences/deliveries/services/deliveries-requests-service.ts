import { Service, inject } from '@angular/core';

import type {
  AddDeliveryRequestType,
  AddDeliveryRequestsFromListType,
  DeliveryRequestStatus,
  ExportCsvInputType,
  ExportCsvResponseType,
  UpdateDeliveryRequestType,
  getAllOptionsType,
} from '../../../../../../../libs/common/src';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { RouterOutputs } from '../../../services/api/trpc-types';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';

export type DeliveryRequestRow = RouterOutputs['deliveries']['getAllRequests']['rows'][number];

/**
 * Delivery-requests service: the Requests tab's grid, counts, standing reads and bulk
 * intake. The old planning/routes half retired with the driving-route system
 * (turfs-absorb-deliveries Phase 4) — delivery work goes out as delivery-mode turfs.
 */
/** The pages that read these say it themselves when it fails, and a badge just stays empty. */
const CALLER_SHOWS_FAILURE = { context: { skipErrorHandler: true } };

@Service()
export class DeliveriesRequestsService extends AbstractAPIService<'delivery_requests', UpdateDeliveryRequestType> {
  protected override readonly endpointName = 'deliveries';

  private readonly campaignContext = inject(CampaignContextService);

  // Campaigns §15 — an outing is cut from one campaign's requests, so the list, its counts and the
  // number that is ready all describe the selected campaign.

  public async getAll(options?: getAllOptionsType): Promise<RouterOutputs['deliveries']['getAllRequests']> {
    const signal = this.ac.signal;
    const campaignId = await selectedCampaignId(this.campaignContext);
    return this.api.deliveries.getAllRequests.query(campaignId ? { ...(options ?? {}), campaignId } : options, {
      signal,
      ...CALLER_SHOWS_FAILURE,
    });
  }

  public async getStatusCounts(): Promise<RouterOutputs['deliveries']['getRequestCounts']> {
    const signal = this.ac.signal;
    const campaignId = await selectedCampaignId(this.campaignContext);
    return this.api.deliveries.getRequestCounts.query(campaignId ? { campaignId } : undefined, {
      signal,
      ...CALLER_SHOWS_FAILURE,
    });
  }

  public async getReadyCount(): Promise<number> {
    const signal = this.ac.signal;
    const campaignId = await selectedCampaignId(this.campaignContext);
    return this.api.deliveries.getReadyCount.query(campaignId ? { campaignId } : undefined, {
      signal,
      ...CALLER_SHOWS_FAILURE,
    });
  }

  /** Files the request under the selected campaign unless the caller names one. */
  public async add(row: AddDeliveryRequestType): Promise<{ id: string }> {
    const campaignId = row.campaign_id ?? (await selectedCampaignId(this.campaignContext));
    return this.api.deliveries.addRequest.mutate(campaignId ? { ...row, campaign_id: campaignId } : row);
  }

  /** Bulk targeting intake: one approved request per eligible household in a list. */
  public async addFromList(
    input: AddDeliveryRequestsFromListType,
  ): Promise<RouterOutputs['deliveries']['addRequestsFromList']> {
    const campaignId = input.campaign_id ?? (await selectedCampaignId(this.campaignContext));
    return this.api.deliveries.addRequestsFromList.mutate(campaignId ? { ...input, campaign_id: campaignId } : input);
  }

  public update(id: string, data: UpdateDeliveryRequestType): Promise<{ id: string }> {
    return this.api.deliveries.updateRequestNotes.mutate({ id, data });
  }

  public async setStatus(ids: string[], status: DeliveryRequestStatus): Promise<{ updated: number }> {
    const results = await this.sendInChunks(ids, (chunk) =>
      this.api.deliveries.setRequestStatus.mutate({ ids: chunk, status }),
    );
    return { updated: results.reduce((sum, result) => sum + result.updated, 0) };
  }

  /** Yard-sign standing for one household in one campaign (household/person "Yard sign" control). */
  public getSignStatus(householdId: string, campaignId: string): Promise<RouterOutputs['deliveries']['getSignStatus']> {
    return this.api.deliveries.getSignStatus.query(
      { household_id: householdId, campaign_id: campaignId },
      { signal: this.ac.signal },
    );
  }

  public count(): Promise<number> {
    return this.getAll({ startRow: 0, endRow: 1 }).then((res) => res.count ?? 0);
  }

  // --- Unused AbstractAPIService surface (grid toolbar disables these) ---
  public addMany(_rows: AddDeliveryRequestType[]) {
    return Promise.resolve([]);
  }
  public attachTag(_id: string, _tag_name: string) {
    return Promise.resolve();
  }
  public detachTag(_id: string, _tag_name: string) {
    return Promise.resolve(false);
  }
  public getAllArchived(_options?: getAllOptionsType) {
    return Promise.resolve({ rows: [], count: 0 });
  }
  public getById(_id: string): Promise<unknown> {
    return Promise.resolve(null);
  }
  public getTags(_id: string) {
    return Promise.resolve([]);
  }
  public exportCsv(_input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return Promise.reject(new Error('Delivery request export is not available'));
  }
}
