import { Component, DestroyRef, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { isOrgMode } from '@common';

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
  private readonly mode: unknown = inject(ActivatedRoute).snapshot.data['audience'];
  protected readonly aud = isOrgMode(this.mode) ? this.mode : null;
  protected readonly copy = this.aud ? AUDIENCE_CONTENT[this.aud] : null;
  protected readonly hero = this.copy?.hero ?? GENERAL_HERO;
  protected readonly story = this.aud ? AUDIENCE_STORIES[this.aud] : HOME_STORY;
  protected readonly caption = this.aud
    ? {
        church: 'A sample household directory. Everyone on this page is made up.',
        campaign: 'Canvassing progress for a sample campaign. Everyone on this page is made up.',
        office: 'A message in the sample inbox. Everyone on this page is made up.',
        nonprofit: 'A sample donor’s monthly gifts. Everyone on this page is made up.',
      }[this.aud]
    : 'A sample workspace. Everyone on this page is made up.';
  protected readonly signup = this.aud ? signupUrlFor(this.aud) : SIGNUP_URL;

  constructor() {
    inject(SeoService).setJsonLd(
      'software',
      {
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: 'pplCRM',
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web',
        url: environment.siteUrl + (this.aud ? audiencePath(this.aud) : '/'),
        description: this.copy?.jsonLdDescription ?? SITE_DESCRIPTION,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD', description: 'Free plan' },
      },
      inject(DestroyRef),
    );
  }
}
