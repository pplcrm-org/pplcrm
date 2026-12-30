import { Component, DestroyRef, computed, effect, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { isOrgMode, type OrgMode } from '@common';

import { AUDIENCE_CONTENT, type Hero } from './audience-content';
import { AudienceBar } from '../story/audience-bar';
import { ChatBand } from '../story/chat-band';
import { ClosingBand } from '../story/closing-band';
import { DataBand } from '../story/data-band';
import { FeatureTiles } from '../story/feature-tiles';
import { FieldBand } from '../story/field-band';
import { NetworkHero } from '../story/network-hero';
import { PersonMap } from '../story/person-map';
import { PlansBand } from '../story/plans-band';
import { AUDIENCE_STORIES, HOME_STORY } from '../story/stories';
import { BrowserFrame } from '../ui/browser-frame';
import { SeoService, SITE_DESCRIPTION } from '../ui/seo';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SIGNUP_URL, audiencePath, signupUrlFor } from '../ui/site-nav';
import { environment } from '../../environments/environment';

const GENERAL_HERO: Hero = {
  h1: 'A CRM for community organizations',
  sub: 'When someone calls, see their emails, notes and open tasks on their contact record. You can also track donations, register guests and schedule volunteers.',
  url: 'app.pplcrm.com/households',
  img: 'assets/site-shots/04-shot.webp',
  alt: 'Households in a sample workspace, showing the members at each address, their ward and the date of last contact.',
};

const AUDIENCE_CAPTIONS: Readonly<Record<OrgMode, string>> = {
  church: 'A sample household directory. Everyone on this page is made up.',
  campaign: 'Canvassing progress for a sample campaign. Everyone on this page is made up.',
  office: 'A message in the sample inbox. Everyone on this page is made up.',
  nonprofit: 'A sample donor’s monthly gifts. Everyone on this page is made up.',
};

@Component({
  selector: 'pc-home-page',
  imports: [
    SiteHeader,
    SiteFooter,
    BrowserFrame,
    AudienceBar,
    NetworkHero,
    PersonMap,
    ChatBand,
    FieldBand,
    FeatureTiles,
    PlansBand,
    DataBand,
    ClosingBand,
  ],
  templateUrl: './home-page.html',
  host: { class: 'relative block' },
})
export class HomePage {
  private readonly route = inject(ActivatedRoute);
  /** The five routes share this component, so everything below follows the current route's data. */
  private readonly data = toSignal(this.route.data, { initialValue: this.route.snapshot.data });

  protected readonly aud = computed<OrgMode | null>(() => {
    const mode: unknown = this.data()['audience'];
    return isOrgMode(mode) ? mode : null;
  });
  private readonly copy = computed(() => {
    const aud = this.aud();
    return aud ? AUDIENCE_CONTENT[aud] : null;
  });
  protected readonly hero = computed(() => this.copy()?.hero ?? GENERAL_HERO);
  protected readonly story = computed(() => {
    const aud = this.aud();
    return aud ? AUDIENCE_STORIES[aud] : HOME_STORY;
  });
  protected readonly caption = computed(() => {
    const aud = this.aud();
    return aud ? AUDIENCE_CAPTIONS[aud] : 'A sample workspace. Everyone on this page is made up.';
  });
  protected readonly signup = computed(() => {
    const aud = this.aud();
    return aud ? signupUrlFor(aud) : SIGNUP_URL;
  });

  constructor() {
    const seo = inject(SeoService);
    const destroyRef = inject(DestroyRef);
    effect(() => {
      const aud = this.aud();
      seo.setJsonLd(
        'software',
        {
          '@context': 'https://schema.org',
          '@type': 'SoftwareApplication',
          name: 'pplCRM',
          applicationCategory: 'BusinessApplication',
          operatingSystem: 'Web',
          url: environment.siteUrl + (aud ? audiencePath(aud) : '/'),
          description: this.copy()?.jsonLdDescription ?? SITE_DESCRIPTION,
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD', description: 'Free plan' },
        },
        destroyRef,
      );
    });
  }
}
