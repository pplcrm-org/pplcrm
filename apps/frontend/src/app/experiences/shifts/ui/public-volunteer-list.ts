import { PublicOrgHeader } from '../../../shared/components/public-org-header/public-org-header';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { workspaceTimeZone } from '@common';

import { formatStartAndEnd } from '../../../shared/format-in-zone';
import { apiBase, tenantQuery } from '../../../shared/public-pages';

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
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PublicOrgHeader],
  template: `
    <div class="flex min-h-screen items-start justify-center bg-base-200 px-4 py-10">
      @switch (state()) {
        @case ('loading') {
          <span class="loading loading-spinner loading-lg mt-20 text-primary"></span>
        }
        @case ('open') {
          <div class="w-full max-w-[760px]">
            <pc-public-org-header class="mb-6 block" [name]="orgName()" />

            <h1 class="mb-1 text-xl font-bold text-base-content">Volunteer shifts</h1>
            <p class="mb-6 text-sm text-base-content/60">
              Join us and make a difference. Pick an upcoming shift below.
            </p>

            @if (events().length === 0) {
              <div class="rounded-2xl border border-dashed border-base-300 bg-base-100 p-10 text-center">
                <p class="text-sm text-base-content/70">No upcoming volunteer shifts are scheduled right now.</p>
                <p class="mt-1 text-xs text-base-content/50">Please check back later.</p>
              </div>
            } @else {
              <div class="flex flex-col gap-4">
                @for (ev of events(); track ev.slug) {
                  <div class="pc-panel p-6">
                    <div class="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                      <div class="min-w-0">
                        <h2 class="text-base font-semibold text-base-content">{{ ev.name }}</h2>
                        @if (ev.description) {
                          <p class="mt-1 line-clamp-2 text-sm text-base-content/60">{{ ev.description }}</p>
                        }
                        <p class="mt-2 text-sm text-base-content/70">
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
                          <span class="badge badge-outline text-xs text-base-content/60">Shift full</span>
                        } @else {
                          <span class="badge badge-outline badge-primary text-xs tabular-nums">
                            {{ ev.remaining }} {{ ev.remaining === 1 ? 'spot' : 'spots' }} left
                          </span>
                        }
                        @if (!ev.isFull) {
                          <button class="btn btn-primary btn-sm" type="button" (click)="open(ev.slug)">
                            View details and sign up
                          </button>
                        }
                      </div>
                    </div>
                  </div>
                }
              </div>
            }

            <p class="mt-8 text-center text-xs text-base-content/60">Powered by pplCRM</p>
          </div>
        }
        @case ('error') {
          <div class="mt-20 w-full max-w-[440px] pc-panel p-8 text-center" role="alert">
            <h1 class="mb-2 text-xl font-bold text-base-content">We couldn’t load volunteer opportunities</h1>
            <p class="text-sm text-base-content/60">Refresh the page to try again.</p>
          </div>
        }
        @case ('notfound') {
          <div class="mt-20 w-full max-w-[440px] pc-panel p-8 text-center">
            <h1 class="mb-2 text-xl font-bold text-base-content">Organization not found</h1>
            <p class="text-sm text-base-content/60">Check the address and try again.</p>
          </div>
        }
      }
    </div>
  `,
})
export class PublicVolunteerListComponent implements OnInit {
  private readonly router = inject(Router);

  protected readonly state = signal<PageState>('loading');
  protected readonly orgName = signal('Our organization');
  protected readonly events = signal<PublicVolunteerEvent[]>([]);

  public ngOnInit(): void {
    void this.load();
  }

  protected open(slug: string): void {
    void this.router.navigate(['/v', slug]);
  }

  private async load(): Promise<void> {
    try {
      const res = await fetch(`${apiBase()}/api/events/org${tenantQuery()}`);
      if (!res.ok) {
        this.state.set(res.status === 404 ? 'notfound' : 'error');
        return;
      }
      const data = await res.json();
      if (data?.orgName) this.orgName.set(String(data.orgName));
      const listed = Array.isArray(data.events) ? (data.events as ListedEvent[]) : [];
      const timeZone = workspaceTimeZone(data.timeZone);
      this.events.set(listed.map((ev) => ({ ...ev, when: formatStartAndEnd(ev.start_time, ev.end_time, timeZone) })));
      this.state.set('open');
    } catch {
      this.state.set('error');
    }
  }
}
