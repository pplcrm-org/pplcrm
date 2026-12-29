import { Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { ClosingBand } from '../story/closing-band';
import { BrowserFrame } from '../ui/browser-frame';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SiteIcon } from '../ui/site-icon';
import { DONATIONS_GUIDE, EVENTS_GUIDE, VOLUNTEERS_GUIDE } from './content/events-giving';
import { AUTOMATIONS_GUIDE, FORMS_GUIDE, NEWSLETTER_GUIDE } from './content/outreach';
import { CONTACTS_GUIDE, INBOX_GUIDE } from './content/people';
import { DeviceArtView } from './device-art';
import { FeatureArtView } from './feature-art';
import { FeatureHero } from './feature-hero';
import { GUIDES, type GuideHref } from './feature-list';
import type { FeatureGuide } from './feature-types';

const CONTENT: Record<GuideHref, FeatureGuide> = {
  '/features/contacts': CONTACTS_GUIDE,
  '/features/casework': INBOX_GUIDE,
  '/features/email': NEWSLETTER_GUIDE,
  '/features/forms': FORMS_GUIDE,
  '/features/automations': AUTOMATIONS_GUIDE,
  '/features/events': EVENTS_GUIDE,
  '/features/volunteers': VOLUNTEERS_GUIDE,
  '/features/fundraising': DONATIONS_GUIDE,
};

function isGuide(href: string): href is GuideHref {
  return href in CONTENT;
}

/**
 * The page of one feature, in the order of the canvassing page: the steps with a drawing of each
 * screen, what people outside the team see, then the plan and requirements.
 */
@Component({
  selector: 'pc-feature-page',
  imports: [
    SiteHeader,
    SiteFooter,
    SiteIcon,
    RouterLink,
    BrowserFrame,
    FeatureHero,
    FeatureArtView,
    DeviceArtView,
    ClosingBand,
  ],
  templateUrl: './feature-page.html',
})
export class FeaturePage {
  private readonly href = '/' + (inject(ActivatedRoute).snapshot.routeConfig?.path ?? '');
  protected readonly heading = GUIDES.find((item) => item.href === this.href)?.title ?? 'Features';
  protected readonly guide = CONTENT[isGuide(this.href) ? this.href : '/features/contacts'];
  /** Neighbouring sections alternate between white and light blue. */
  protected readonly requirementsShaded = (this.guide.sections.length + (this.guide.outside ? 1 : 0)) % 2 === 1;
}
