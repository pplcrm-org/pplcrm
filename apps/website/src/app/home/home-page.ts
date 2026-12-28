import { Component, DestroyRef, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { PLANS_BY_KEY, isOrgMode, priceForQuantity, subscriberCapForQuantity, emailCapForQuantity } from '@common';

import { AUDIENCE_CONTENT, type Hero } from './audience-content';
import { CORE_FEATURES } from '../features/feature-list';
import { BrowserFrame } from '../ui/browser-frame';
import { SeoService, SITE_DESCRIPTION } from '../ui/seo';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SiteIcon } from '../ui/site-icon';
import { AUDIENCE_NAV, SIGNUP_URL, audiencePath, signupUrlFor } from '../ui/site-nav';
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
  imports: [RouterLink, SiteHeader, SiteFooter, BrowserFrame, SiteIcon],
  templateUrl: './home-page.html',
  styleUrl: './home-page.css',
  host: { class: 'relative block' },
})
export class HomePage {
  private readonly mode: unknown = inject(ActivatedRoute).snapshot.data['audience'];
  protected readonly aud = isOrgMode(this.mode) ? this.mode : null;
  protected readonly copy = this.aud ? AUDIENCE_CONTENT[this.aud] : null;
  protected readonly hero = this.copy?.hero ?? GENERAL_HERO;
  protected readonly features = this.copy?.features ?? CORE_FEATURES;
  protected readonly caption = this.aud
    ? {
        church: 'A sample household directory.',
        campaign: 'Canvassing progress for a sample campaign.',
        office: 'An assigned conversation in the sample inbox.',
        nonprofit: 'A sample donor’s monthly gifts.',
      }[this.aud]
    : 'Households in a sample workspace, grouped by address.';
  protected readonly signup = this.aud ? signupUrlFor(this.aud) : SIGNUP_URL;
  protected readonly audiences = AUDIENCE_NAV;
  protected readonly featureHeading = this.aud
    ? 'Tools for ' + this.audiences.find((item) => item.id === this.aud)?.label.toLowerCase()
    : 'What you can do in pplCRM';
  protected readonly seats = PLANS_BY_KEY.free.seats;
  protected readonly subscribers = subscriberCapForQuantity('free', 1).toLocaleString('en-CA');
  protected readonly sends = emailCapForQuantity('free', 1).toLocaleString('en-CA');
  protected readonly grassrootsTools =
    this.aud === 'office'
      ? 'Connect your office mailbox, publish registration forms and automate follow-up tasks.'
      : 'Adds the shared inbox, forms, automations, donations and volunteer scheduling.';
  protected readonly fieldTools =
    this.aud === 'church'
      ? 'visitation and drop-offs'
      : this.aud === 'office'
        ? 'field visits and deliveries'
        : 'canvassing and deliveries';
  protected readonly grassroots = priceForQuantity('grassroots', 1);
  protected readonly movement = priceForQuantity('movement', 1);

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
