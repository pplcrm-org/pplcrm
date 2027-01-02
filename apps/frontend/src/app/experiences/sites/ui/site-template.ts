import { Directive, computed, input } from '@angular/core';
import type { PublicSite, SiteFact, SitePoint } from '@common';

import { DRAFT_ADDRESS } from '../site-editor-model';

/** One upcoming event or volunteer shift, ready to show. */
export interface SiteListingRow {
  slug: string;
  name: string;
  description: string | null;
  location: string | null;
  /** "Oct 3" */
  day: string;
  /** "3" */
  dayNumber: string;
  /** "October" */
  month: string;
  /** "Saturday, October" */
  weekdayMonth: string;
  /** "Sat, Oct 3, 10:00 AM" */
  dayTime: string;
  /** "Saturday, October 3, 2026 · 10:00 AM – 12:00 PM EDT" */
  when: string;
  /** Its own page, where people register or sign up. */
  href: string;
}

/**
 * What the templates share: the site, its live lists, and the parts of its text that are filled
 * in. A template shows a line only when there is something to say, so a new site has no empty boxes.
 */
@Directive()
export abstract class SiteTemplateView {
  public readonly site = input.required<PublicSite>();
  public readonly events = input<readonly SiteListingRow[]>([]);
  public readonly shifts = input<readonly SiteListingRow[]>([]);
  /** The address of the donation page, or null when the site has none. */
  public readonly donationUrl = input<string | null>(null);
  /** Inside the editor: forms send nothing, and places that are still empty say what goes there. */
  public readonly preview = input(false);
  /** Shown to staff as a visitor would see it: nothing is added, but forms send nothing. */
  public readonly inert = input(false);

  protected readonly text = computed(() => this.site().content);
  protected readonly name = computed(() => this.text().name || this.site().orgName);
  protected readonly facts = computed<SiteFact[]>(() => this.text().facts.filter(({ value }) => value !== ''));
  protected readonly points = computed<SitePoint[]>(() =>
    this.text().points.filter(({ title, text }) => title !== '' || text !== ''),
  );
  protected readonly showsEvents = computed(
    () => this.site().showEvents && (this.events().length > 0 || this.preview()),
  );
  protected readonly showsShifts = computed(
    () => this.site().showShifts && (this.shifts().length > 0 || this.preview()),
  );
  protected readonly showsMainForm = computed(() => this.showsForm(this.site().mainFormSlug));
  protected readonly showsUpdatesForm = computed(() => this.showsForm(this.site().updatesFormSlug));
  protected readonly showsGiving = computed(() => this.donationUrl() !== null);
  /** A link out of the editor opens beside it, so that the editor is not lost. */
  protected readonly linkTarget = computed(() => (this.preview() || this.inert() ? '_blank' : null));
  /** Forms send nothing in the editor and in the full-page preview. */
  protected readonly formsInert = computed(() => this.preview() || this.inert());
  protected readonly phoneHref = computed(() => `tel:${this.text().phone.replace(/[^\d+]/g, '')}`);
  protected readonly emailHref = computed(() => `mailto:${this.text().email}`);

  /** A place without a form is left out, in the editor too: that is how a removed form looks. */
  private showsForm(slug: string | null): boolean {
    return slug !== null && (slug !== DRAFT_ADDRESS || this.preview());
  }
}
