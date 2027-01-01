import { Service } from '@angular/core';
import type { SaveSiteType, SiteDetail, SiteEditorData } from '@common';

import { TRPCService } from '../../../services/api/trpc-service';

/** The page that asks reports a failure itself. */
const QUIET = { context: { skipErrorHandler: true } };

/** The organization's one-page website, for the page where owners and Admins build it. */
@Service()
export class SitesService extends TRPCService {
  public editor(): Promise<SiteEditorData> {
    return this.api.sites.editor.query(undefined, QUIET);
  }

  public save(site: SaveSiteType): Promise<SiteDetail> {
    return this.api.sites.save.mutate(site, QUIET);
  }

  public publish(): Promise<SiteDetail> {
    return this.api.sites.publish.mutate(undefined, QUIET);
  }

  public unpublish(): Promise<SiteDetail> {
    return this.api.sites.unpublish.mutate(undefined, QUIET);
  }
}
