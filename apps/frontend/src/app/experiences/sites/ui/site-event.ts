import { Component, computed } from '@angular/core';

import { SiteForm } from './site-form';
import { SiteTemplateView } from './site-template';

/** The Event template: the date of the next published event with an RSVP form, the schedule and how to get there. */
@Component({
  selector: 'pc-site-event',
  imports: [SiteForm],
  templateUrl: './site-event.html',
})
export class SiteEvent extends SiteTemplateView {
  /** The event the page is about: the organization's next published one. */
  protected readonly nextEvent = computed(() => (this.site().showEvents ? (this.events()[0] ?? null) : null));
  protected readonly laterEvents = computed(() => this.events().slice(1));
}
