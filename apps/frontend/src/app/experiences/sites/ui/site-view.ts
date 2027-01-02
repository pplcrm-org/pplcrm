import { Component, computed, effect, input, signal, untracked } from '@angular/core';
import { siteScheme, siteSchemeStyle, workspaceTimeZone, type PublicSite, type SiteListing } from '@common';

import { formatInZone, formatStartAndEnd } from '../../../shared/format-in-zone';
import { donationPageUrl, publicApiBase, publicPageUrl, tenantFromHost } from '../../../shared/public-pages';
import { SiteCampaign } from './site-campaign';
import { SiteChurch } from './site-church';
import { SiteCommunity } from './site-community';
import { SiteEvent } from './site-event';
import { SiteIssue } from './site-issue';
import { SiteOffice } from './site-office';
import type { SiteListingRow } from './site-template';

const DAY = 'MMM d';
const DAY_TIME = 'EEE, MMM d, h:mm a';
const DAY_NUMBER = 'd';
const MONTH = 'MMMM';
const WEEKDAY_MONTH = 'EEEE, MMMM';

/** Which of an organization's live lists a site shows, and where each row's own page is. */
const LISTS = {
  events: { api: 'api/event-pages/org', page: 'e' },
  shifts: { api: 'api/events/org', page: 'v' },
} as const;
type ListKind = keyof typeof LISTS;

function isListing(value: unknown): value is SiteListing {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'slug' in value &&
    typeof value.slug === 'string' &&
    'name' in value &&
    typeof value.name === 'string' &&
    'start_time' in value &&
    typeof value.start_time === 'string' &&
    'end_time' in value &&
    typeof value.end_time === 'string'
  );
}

/**
 * An organization's one-page website: the template it chose, in its colour, with its upcoming events
 * and volunteer shifts. The public page and the editor's preview both show this, so what staff see
 * while editing is what visitors get.
 */
@Component({
  selector: 'pc-site-view',
  imports: [SiteCampaign, SiteChurch, SiteCommunity, SiteEvent, SiteIssue, SiteOffice],
  template: `
    @let shown = site();
    <!-- A site keeps its own colours whatever theme the reader's browser asks for. -->
    <div
      class="pc-site"
      data-theme="light"
      [class.site-in-preview]="preview()"
      [attr.data-site]="shown.template"
      [style]="schemeStyle()"
    >
      @switch (shown.template) {
        @case ('church') {
          <pc-site-church
            [site]="shown"
            [events]="events()"
            [shifts]="shifts()"
            [donationUrl]="donationUrl()"
            [preview]="preview()"
            [inert]="inert()"
          />
        }
        @case ('campaign') {
          <pc-site-campaign
            [site]="shown"
            [events]="events()"
            [shifts]="shifts()"
            [donationUrl]="donationUrl()"
            [preview]="preview()"
            [inert]="inert()"
          />
        }
        @case ('office') {
          <pc-site-office
            [site]="shown"
            [events]="events()"
            [shifts]="shifts()"
            [donationUrl]="donationUrl()"
            [preview]="preview()"
            [inert]="inert()"
          />
        }
        @case ('community') {
          <pc-site-community
            [site]="shown"
            [events]="events()"
            [shifts]="shifts()"
            [donationUrl]="donationUrl()"
            [preview]="preview()"
            [inert]="inert()"
          />
        }
        @case ('issue') {
          <pc-site-issue
            [site]="shown"
            [events]="events()"
            [shifts]="shifts()"
            [donationUrl]="donationUrl()"
            [preview]="preview()"
            [inert]="inert()"
          />
        }
        @case ('event') {
          <pc-site-event
            [site]="shown"
            [events]="events()"
            [shifts]="shifts()"
            [donationUrl]="donationUrl()"
            [preview]="preview()"
            [inert]="inert()"
          />
        }
        @default never;
      }
      <div class="site-credit">Powered by <a href="https://pplcrm.com" target="_blank" rel="noopener">pplCRM</a></div>
    </div>
  `,
})
export class SiteView {
  public readonly site = input.required<PublicSite>();
  /** Inside the editor. */
  public readonly preview = input(false);
  /** The full-page preview: the page as a visitor sees it, at full size, with forms that send nothing. */
  public readonly inert = input(false);

  protected readonly events = signal<readonly SiteListingRow[]>([]);
  protected readonly shifts = signal<readonly SiteListingRow[]>([]);

  /** Every colour of the site's scheme, as the custom properties the style sheet reads. */
  protected readonly schemeStyle = computed(() => {
    const { template, accent } = this.site();
    return siteSchemeStyle(siteScheme(template, accent));
  });

  protected readonly donationUrl = computed(() => {
    const { donationSlug, tenantSlug } = this.site();
    return donationSlug === null ? null : donationPageUrl(tenantSlug, donationSlug);
  });

  private readonly tenantSlug = computed(() => this.site().tenantSlug);
  private readonly wantsEvents = computed(() => this.site().showEvents);
  private readonly wantsShifts = computed(() => this.site().showShifts);

  constructor() {
    // The lists are read again only when the organization changes or a list is switched on, not on
    // every letter typed in the editor.
    effect(() => {
      const [tenant, wanted] = [this.tenantSlug(), this.wantsEvents()];
      untracked(() => void this.load('events', tenant, wanted));
    });
    effect(() => {
      const [tenant, wanted] = [this.tenantSlug(), this.wantsShifts()];
      untracked(() => void this.load('shifts', tenant, wanted));
    });
  }

  /** A list that cannot be read is left out: the rest of the site does not depend on it. */
  private async load(kind: ListKind, tenant: string, wanted: boolean): Promise<void> {
    const rows = kind === 'events' ? this.events : this.shifts;
    if (!wanted) {
      rows.set([]);
      return;
    }
    try {
      const res = await fetch(`${publicApiBase()}/${LISTS[kind].api}?t=${encodeURIComponent(tenant)}`);
      if (!res.ok) {
        rows.set([]);
        return;
      }
      const data: unknown = await res.json();
      if (tenant !== this.tenantSlug()) return;
      const listed =
        typeof data === 'object' && data !== null && 'events' in data && Array.isArray(data.events) ? data.events : [];
      const timeZone = workspaceTimeZone(
        typeof data === 'object' && data !== null && 'timeZone' in data ? data.timeZone : null,
      );
      rows.set(listed.filter(isListing).map((row) => this.toRow(row, LISTS[kind].page, timeZone, tenant)));
    } catch {
      rows.set([]);
    }
  }

  private toRow(row: SiteListing, page: string, timeZone: string, tenant: string): SiteListingRow {
    const path = `${page}/${encodeURIComponent(row.slug)}`;
    return {
      slug: row.slug,
      name: row.name,
      description: row.description || null,
      location: row.location_address || null,
      day: formatInZone(row.start_time, DAY, timeZone),
      dayNumber: formatInZone(row.start_time, DAY_NUMBER, timeZone),
      month: formatInZone(row.start_time, MONTH, timeZone),
      weekdayMonth: formatInZone(row.start_time, WEEKDAY_MONTH, timeZone),
      dayTime: formatInZone(row.start_time, DAY_TIME, timeZone),
      when: formatStartAndEnd(row.start_time, row.end_time, timeZone),
      // On the organization's own address the page is right here. From the CRM it is on that address.
      href: tenantFromHost() === tenant ? `/${path}` : publicPageUrl(tenant, path),
    };
  }
}
