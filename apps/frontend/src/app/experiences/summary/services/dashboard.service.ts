import { Service, inject } from '@angular/core';
import { TRPCService } from '../../../services/api/trpc-service';
import { RouterOutputs } from '../../../services/api/trpc-types';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';

/** The full `dashboard.getStats` response: live fields plus the background-job snapshot. */
export type DashboardStats = RouterOutputs['dashboard']['getStats'];
/** One row of the always-live per-user open counts + SLA breach counts. */
export type DashboardUserLiveRow = DashboardStats['userLive'][number];

@Service()
export class DashboardService extends TRPCService<any> {
  private readonly campaignContext = inject(CampaignContextService);

  /** The counts that open a page of the selected campaign (§15) count that campaign, as the page does. */
  public async getStats() {
    const campaignId = await selectedCampaignId(this.campaignContext);
    return this.api.dashboard.getStats.query({ campaignId });
  }

  /** Single-row poll target while a snapshot refresh is pending (REVIEW7 A8). */
  public getSnapshotStatus() {
    return this.api.dashboard.getSnapshotStatus.query();
  }

  /**
   * Queue a snapshot refresh (REVIEW6 T1-3). Coalesced and rate-limited server-side; the caller
   * shows its own error message (including the TOO_MANY_REQUESTS copy), so the generic handler is
   * skipped here.
   */
  public refreshStats() {
    return this.api.dashboard.refreshStats.mutate(undefined, { context: { skipErrorHandler: true } });
  }

  /** The dashboard reports a failure of this list, and of the tasks one, in the list's own place. */
  public async getBreachedEmails(page: number, limit: number) {
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
    return this.api.dashboard.getBreachedEmails.query(
      { page, limit, campaignId },
      { context: { skipErrorHandler: true } },
    );
  }

  public getBreachedTasks(page: number, limit: number) {
    return this.api.dashboard.getBreachedTasks.query({ page, limit }, { context: { skipErrorHandler: true } });
  }
}
