import { Component } from '@angular/core';

import { SiteForm } from './site-form';
import { SiteTemplateView } from './site-template';

/** The Candidate template: the name as a poster, a supporter sign-up, the platform, shifts, events and donations. */
@Component({
  selector: 'pc-site-campaign',
  imports: [SiteForm],
  templateUrl: './site-campaign.html',
})
export class SiteCampaign extends SiteTemplateView {}
