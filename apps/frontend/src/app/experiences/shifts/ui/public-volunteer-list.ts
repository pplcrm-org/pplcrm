import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { workspaceTimeZone } from '@common';

import { PublicOrgHeader } from '../../../shared/components/public-org-header/public-org-header';
import { PublicMessage } from '../../../shared/components/public-page/public-message';
import { PublicPage } from '../../../shared/components/public-page/public-page';
import { formatStartAndEnd } from '../../../shared/format-in-zone';
import { apiBase, tenantQuery } from '../../../shared/public-pages';
import { PublicPageMeta } from '../../../shared/public-page-meta';

interface ListedEvent {
  slug: string;
  name: string;
  description: string | null;
  location_address: string | null;
  start_time: string;
  end_time: string;
  capacity: number | null;
  isFull: boolean;
  remaining: number | null;
}

interface PublicVolunteerEvent extends ListedEvent {
  /** The start and end on the workspace's clock, with its zone. */
  when: string;
}

type PageState = 'loading' | 'open' | 'notfound' | 'error';

/**
 * Unauthenticated volunteer-events listing served at /volunteer on a tenant subdomain, outside the
 * app shell — replaces the old server-rendered /api/events/org/<hmac> page. Each card links to the
 * /v/:slug signup page.
 */
@Component({
  selector: 'pc-public-volunteer-list',
  imports: [PublicMessage, PublicOrgHeader, PublicPage, RouterLink],
  template: `
    <pc-public-page [wide]="state() === 'open'" [loading]="state() === 'loading'">
      @let currentState = state();
      @switch (currentState) {
        @case ('loading') {}
        @case ('open') {
          <pc-public-org-header class="mb-6 block" [name]="orgName()" />

          <h1 class="mb-1 text-xl font-bold">Volunteer shifts</h1>
          <p class="mb-6 text-sm text-base-content/75">Join us and make a difference. Pick an upcoming shift below.</p>

          @if (events().length === 0) {
            <div class="pc-panel p-8 text-center">
              <p class="text-sm">No upcoming volunteer shifts are scheduled right now.</p>
              <p class="mt-1 text-sm text-base-content/75">Check back later for new ones.</p>
            </div>
          } @else {
            <div class="flex flex-col gap-4">
              @for (ev of events(); track ev.slug) {
                <div class="pc-panel p-6">
                  <div class="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                    <div class="min-w-0">
                      <h2 class="text-base font-semibold">{{ ev.name }}</h2>
                      @if (ev.description) {
                        <p class="mt-1 line-clamp-2 text-sm text-base-content/75">{{ ev.description }}</p>
                      }
                      <p class="mt-2 text-sm text-base-content/75">
                        {{ ev.when }}
                        @if (ev.location_address) {
                          · {{ ev.location_address }}
                        }
                      </p>
                    </div>
                    <div class="flex shrink-0 flex-col items-start gap-2 md:items-end">
                      @if (ev.capacity === null) {
                        <span class="badge badge-success badge-outline text-xs">Unlimited spots</span>
                      } @else if (ev.isFull) {
                        <span class="badge badge-outline text-xs text-base-content/75">Shift full</span>
                      } @else {
                        <span class="badge badge-outline badge-primary text-xs tabular-nums">
                          {{ ev.remaining }} {{ ev.remaining === 1 ? 'spot' : 'spots' }} left
                        </span>
                      }
                      @if (!ev.isFull) {
                        <a class="btn btn-primary min-h-11" [routerLink]="['/v', ev.slug]">View details and sign up</a>
                      }
                    </div>
                  </div>
                </div>
              }
            </div>
          }
        }
        @case ('error') {
          <pc-public-message
            outcome="failed"
            heading="We couldn’t load the volunteer shifts"
            [canRetry]="true"
            (retry)="load()"
          />
        }
        @case ('notfound') {
          <pc-public-message heading="Organization not found">
            <p>Check the address, or ask the organization that sent you here for a new link.</p>
          </pc-public-message>
        }
        @default never;
      }
    </pc-public-page>
  `,
})
export class PublicVolunteerListComponent implements OnInit {
  private readonly pageMeta = inject(PublicPageMeta);

  protected readonly state = signal<PageState>('loading');
  protected readonly orgName = signal('');
  protected readonly events = signal<PublicVolunteerEvent[]>([]);

  public ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    try {
      const res = await fetch(`${apiBase()}/api/events/org${tenantQuery()}`);
      if (!res.ok) {
        this.state.set(res.status === 404 ? 'notfound' : 'error');
        if (res.status === 404) this.pageMeta.setNotFound('page');
        return;
      }
      const data = await res.json();
      if (data?.orgName) this.orgName.set(String(data.orgName));
      const listed = Array.isArray(data.events) ? (data.events as ListedEvent[]) : [];
      const timeZone = workspaceTimeZone(data.timeZone);
      this.events.set(listed.map((ev) => ({ ...ev, when: formatStartAndEnd(ev.start_time, ev.end_time, timeZone) })));
      this.state.set('open');
      this.pageMeta.set('Volunteer shifts', this.orgName());
    } catch {
      this.state.set('error');
    }
  }
}
