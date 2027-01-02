import { Service, inject } from '@angular/core';
import type { SaveSiteType, SiteDetail, SiteEditorData } from '@common';

import { TRPCService } from '../../../services/api/trpc-service';
import { CampaignContextService, selectedCampaignId } from '../../../services/campaign-context.service';

/** The page that asks reports a failure itself. */
const QUIET = { context: { skipErrorHandler: true } };

/** The organization's one-page website, for the page where owners and Admins build it. */
@Service()
export class SitesService extends TRPCService {
  private readonly campaignContext = inject(CampaignContextService);

  public editor(): Promise<SiteEditorData> {
    return this.api.sites.editor.query(undefined, QUIET);
  }

  /** A ready-made form that the save makes belongs to the campaign the person is working in, as one made in Forms does. */
  public async save(site: SaveSiteType): Promise<SiteEditorData> {
    const campaignId = await selectedCampaignId(this.campaignContext, { silent: true });
    return this.api.sites.save.mutate(campaignId ? { ...site, campaign_id: campaignId } : site, QUIET);
  }

  public publish(): Promise<SiteDetail> {
    return this.api.sites.publish.mutate(undefined, QUIET);
  }

  public unpublish(): Promise<SiteDetail> {
    return this.api.sites.unpublish.mutate(undefined, QUIET);
  }

  /** Turns the private preview link on. A link that is already on keeps its word. */
  public sharePreview(): Promise<{ previewToken: string }> {
    return this.api.sites.sharePreview.mutate(undefined, QUIET);
  }

  public stopPreview(): Promise<{ previewToken: null }> {
    return this.api.sites.stopPreview.mutate(undefined, QUIET);
  }
}
