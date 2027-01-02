import { Component, OnInit, inject, signal } from '@angular/core';
import { SITE_PREVIEW_PARAM, isSiteTemplate, normSiteContent, siteAccent, type PublicSite } from '@common';

import { PublicMessage } from '../../../shared/components/public-page/public-message';
import { PublicPage } from '../../../shared/components/public-page/public-page';
import { PublicPageMeta } from '../../../shared/public-page-meta';
import { apiBase, tenantQuery } from '../../../shared/public-pages';
import { SiteView } from './site-view';

type PageState = 'loading' | 'open' | 'notfound' | 'error';

const slugOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** What the server sent, as a site. Null when it is not one. */
export function readPublicSite(data: unknown): PublicSite | null {
  if (typeof data !== 'object' || data === null) return null;
  const raw: Record<string, unknown> = { ...data };
  const { template, tenantSlug } = raw;
  if (!isSiteTemplate(template) || typeof tenantSlug !== 'string' || tenantSlug === '') return null;
  return {
    orgName: typeof raw['orgName'] === 'string' ? raw['orgName'] : '',
    tenantSlug,
    template,
    accent: siteAccent(template, raw['accent']),
    content: normSiteContent(raw['content']),
    mainFormSlug: slugOrNull(raw['mainFormSlug']),
    updatesFormSlug: slugOrNull(raw['updatesFormSlug']),
    donationSlug: slugOrNull(raw['donationSlug']),
    showEvents: raw['showEvents'] === true,
    showShifts: raw['showShifts'] === true,
    canonicalUrl: typeof raw['canonicalUrl'] === 'string' ? raw['canonicalUrl'] : '',
  };
}

/**
 * The front page of an organization's public address: its one-page website, when it has published
 * one. Without one the address has no front page, as before.
 */
@Component({
  selector: 'pc-public-site',
  imports: [PublicMessage, PublicPage, SiteView],
  template: `
    @let currentState = state();
    @switch (currentState) {
      @case ('open') {
        @if (previewing()) {
          <!-- Opened from the private preview link: the saved page, which may not be public. -->
          <p class="bg-neutral px-4 py-2 text-center text-sm text-neutral-content" data-testid="preview-bar">
            <span class="font-semibold">Private preview.</span>
            Only people with this link can see this page. Forms here send nothing.
          </p>
        }
        <pc-site-view [site]="site()!" [inert]="previewing()" />
      }
      @case ('loading') {
        <pc-public-page [loading]="true" />
      }
      @case ('notfound') {
        <pc-public-page>
          <pc-public-message heading="Page not found">
            <p>Check the address, or ask the organization that sent you here for a new link.</p>
          </pc-public-message>
        </pc-public-page>
      }
      @case ('error') {
        <pc-public-page>
          <pc-public-message outcome="failed" heading="We couldn’t load this page" [canRetry]="true" (retry)="load()" />
        </pc-public-page>
      }
      @default never;
    }
  `,
})
export class PublicSiteComponent implements OnInit {
  private readonly pageMeta = inject(PublicPageMeta);

  protected readonly state = signal<PageState>('loading');
  protected readonly site = signal<PublicSite | null>(null);
  /** The word of a private preview link in the address, or null for an ordinary visit. */
  private readonly previewToken = new URLSearchParams(window.location.search).get(SITE_PREVIEW_PARAM) || null;
  protected readonly previewing = signal(this.previewToken !== null);

  public ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    try {
      const res = await fetch(`${apiBase()}/api/site${this.query()}`);
      if (res.status === 404) {
        this.showNotFound();
        return;
      }
      // Anything but a 404 says nothing about the site itself (rate limit, outage, bad gateway).
      if (!res.ok) {
        this.state.set('error');
        return;
      }
      const site = readPublicSite(await res.json());
      if (!site) {
        this.state.set('error');
        return;
      }
      this.site.set(site);
      this.state.set('open');
      const name = site.content.name || site.orgName;
      this.pageMeta.set(
        name,
        site.orgName,
        site.content.intro || site.content.headline || site.content.tagline || undefined,
      );
      // A published website is the one public page meant to be found. The pplforms Worker serves it
      // with the same head (infra/pplforms-edge/src/site-page.ts); this keeps the two in step.
      // A private preview is never listed.
      if (this.previewing()) this.pageMeta.markPrivate();
      else this.pageMeta.allowSearch(site.canonicalUrl);
    } catch {
      this.state.set('error');
    }
  }

  /** The organization, and the word of the preview link when the address carries one. */
  private query(): string {
    const tenant = tenantQuery();
    if (this.previewToken === null) return tenant;
    const word = `${SITE_PREVIEW_PARAM}=${encodeURIComponent(this.previewToken)}`;
    return tenant ? `${tenant}&${word}` : `?${word}`;
  }

  private showNotFound(): void {
    this.state.set('notfound');
    this.pageMeta.setNotFound('page');
  }
}
