import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  ADDRESS_COUNTRIES,
  DEFAULT_CURRENCY,
  formatMoney,
  toWorkspaceCurrency,
  workspaceTimeZone,
  type WorkspaceCurrency,
} from '@common';

import { PublicOrgHeader } from '../../../shared/components/public-org-header/public-org-header';
import { PublicField, type PublicQuestion } from '../../../shared/components/public-page/public-field';
import { PublicMessage } from '../../../shared/components/public-page/public-message';
import { PublicPage } from '../../../shared/components/public-page/public-page';
import { formatStart, formatStartAndEnd } from '../../../shared/format-in-zone';
import { answerErrors, focusFirstError } from '../../../shared/public-answers';
import { apiBase, submitRefusalMessage, tenantQuery } from '../../../shared/public-pages';
import { PublicPageMeta } from '../../../shared/public-page-meta';

/**
 * Which public surface this page instance serves. Event RSVPs (/e/:slug, events table) and
 * volunteer signups (/v/:slug, volunteer_events table) share one page — same layout, same states —
 * differing only in API paths, copy, and the tickets section. The route provides the kind via
 * `data.kind`.
 */
type PublicEventKind = 'event' | 'volunteer';

interface PublicEventInfo {
  name: string;
  description: string | null;
  location_address: string | null;
  start_time: string;
  end_time: string;
  capacity: number | null;
  contact_email: string | null;
  contact_phone: string | null;
  is_private?: boolean;
  fields: string[];
}

interface PublicTicket {
  name: string;
  description: string | null;
  price_cents: number | null;
  capacity: number | null;
}

type PageState = 'loading' | 'open' | 'closed' | 'notfound' | 'error' | 'thanks';

const FIELD_LABELS: Record<string, string> = {
  first_name: 'First name',
  last_name: 'Last name',
  mobile: 'Phone number',
  street1: 'Street address',
  city: 'City',
  state: 'State / province',
  zip: 'Zip / postal code',
  country: 'Country',
  notes: 'Message',
};

const COUNTRY_OPTIONS = ADDRESS_COUNTRIES.map(({ code, name }) => ({ value: code, label: name }));

/**
 * Unauthenticated public event page served at /e/:slug (event RSVP) and /v/:slug (volunteer
 * signup), outside the app shell — the event/volunteer sibling of the /f/:slug public form page.
 * The tenant comes from the page's own subdomain and is passed to the API as `?t=`.
 */
@Component({
  selector: 'pc-public-event',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PublicField, PublicMessage, PublicOrgHeader, PublicPage, RouterLink],
  template: `
    <pc-public-page [wide]="state() === 'open'" [loading]="state() === 'loading'">
      @switch (state()) {
        @case ('open') {
          @if (kind === 'volunteer' && !event()!.is_private) {
            <a
              class="link link-primary link-hover mb-4 inline-flex min-h-11 items-center text-sm"
              routerLink="/volunteer"
            >
              ← All volunteer shifts
            </a>
          }

          <div class="pc-panel p-8">
            <pc-public-org-header class="mb-4 block" [name]="orgName()" />

            <p class="pc-eyebrow mb-1">
              {{ kind === 'volunteer' ? 'Volunteer shift' : 'Event' }}
            </p>
            <h1 class="mb-1 text-xl font-bold">{{ event()!.name }}</h1>
            @if (event()!.description) {
              <p class="mb-4 text-sm leading-relaxed text-base-content/75">{{ event()!.description }}</p>
            }

            <div class="mb-6 flex flex-col gap-2 text-sm">
              <div class="flex items-baseline gap-2">
                <span class="pc-eyebrow w-24 shrink-0">When</span>
                <span>{{ when() }}</span>
              </div>
              @if (event()!.location_address) {
                <div class="flex items-baseline gap-2">
                  <span class="pc-eyebrow w-24 shrink-0">Where</span>
                  <span>{{ event()!.location_address }}</span>
                </div>
              }
              @if (event()!.capacity !== null) {
                <div class="flex items-baseline gap-2">
                  <span class="pc-eyebrow w-24 shrink-0">Spots</span>
                  <span class="tabular-nums">{{ remaining() }} of {{ event()!.capacity }} left</span>
                </div>
              }
              @if (event()!.contact_email || event()!.contact_phone) {
                <div class="flex items-baseline gap-2">
                  <span class="pc-eyebrow w-24 shrink-0">Questions</span>
                  <span>
                    @if (event()!.contact_email) {
                      <a class="link-hover link text-primary" [href]="'mailto:' + event()!.contact_email">{{
                        event()!.contact_email
                      }}</a>
                    }
                    @if (event()!.contact_email && event()!.contact_phone) {
                      ·
                    }
                    {{ event()!.contact_phone }}
                  </span>
                </div>
              }
            </div>

            @if (tickets().length > 0) {
              <div class="mb-6">
                <h2 class="mb-2 text-sm font-semibold">Tickets</h2>
                <div class="flex flex-col gap-2">
                  @for (ticket of tickets(); track ticket.name) {
                    <div class="flex items-center justify-between pc-panel px-4 py-3">
                      <div>
                        <p class="text-sm font-medium">{{ ticket.name }}</p>
                        @if (ticket.description) {
                          <p class="text-xs text-base-content/75">{{ ticket.description }}</p>
                        }
                      </div>
                      <span class="text-sm font-semibold tabular-nums text-primary">
                        {{ formatPrice(ticket.price_cents) }}
                      </span>
                    </div>
                  }
                </div>
              </div>
            }

            <div class="divider my-2"></div>

            <h2 class="mb-3 text-sm font-semibold">
              {{ kind === 'volunteer' ? 'Sign up to volunteer' : 'RSVP for this event' }}
            </h2>

            @if (isPast()) {
              <p class="text-sm text-base-content/75">This {{ thing }} has passed and {{ signUp }} is closed.</p>
            } @else if (isFull()) {
              <p class="text-sm text-base-content/75">This {{ thing }} is full. No spots are left.</p>
            } @else {
              <form
                class="flex flex-col gap-5 md:max-w-[380px]"
                (submit)="$event.preventDefault(); submit()"
                novalidate
              >
                @for (field of formFields(); track field.key) {
                  <pc-public-field
                    [question]="field"
                    [error]="errors()[field.key]"
                    (answered)="setValue(field.key, $event)"
                  />
                }

                @if (submitError()) {
                  <p class="text-sm text-error" role="alert">{{ submitError() }}</p>
                }

                <button class="btn btn-primary min-h-11 w-full" [disabled]="submitting()" type="submit">
                  @if (submitting()) {
                    <span class="loading loading-spinner loading-sm"></span>
                  }
                  {{ kind === 'volunteer' ? 'Sign up to volunteer' : 'Confirm RSVP' }}
                </button>
              </form>
            }
          </div>
        }
        @case ('thanks') {
          <pc-public-message
            outcome="done"
            [heading]="kind === 'volunteer' ? 'You’re signed up!' : 'You’re registered!'"
            [orgName]="orgName()"
          >
            @if (event(); as details) {
              <p class="font-medium text-base-content">{{ details.name }}</p>
              <p>{{ startsAt() }}</p>
              @if (details.location_address) {
                <p>{{ details.location_address }}</p>
              }
              @if (kind === 'volunteer' && !details.is_private) {
                <a class="btn btn-outline btn-primary mt-4 min-h-11" routerLink="/volunteer"
                  >See all volunteer shifts</a
                >
              }
            }
          </pc-public-message>
        }
        @case ('error') {
          <pc-public-message
            outcome="failed"
            [heading]="'We couldn’t load this ' + thing"
            [canRetry]="true"
            (retry)="load()"
          />
        }
        @case ('closed') {
          <pc-public-message
            [heading]="kind === 'volunteer' ? 'Sign-up is closed' : 'Registration is closed'"
            [orgName]="orgName()"
          >
            <p>
              {{ orgName() || 'The organization' }} isn’t taking
              {{ kind === 'volunteer' ? 'sign-ups' : 'registrations' }} for {{ closedName() }}.
            </p>
          </pc-public-message>
        }
        @case ('notfound') {
          <pc-public-message [heading]="kind === 'volunteer' ? 'Shift not found' : 'Event not found'">
            <p>
              This {{ thing }} doesn’t exist or hasn’t been published yet. Check the address, or ask the organization
              that sent you here.
            </p>
          </pc-public-message>
        }
      }
    </pc-public-page>
  `,
})
export class PublicEventComponent implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly route = inject(ActivatedRoute);

  protected readonly kind: PublicEventKind = this.route.snapshot.data['kind'] === 'volunteer' ? 'volunteer' : 'event';
  /** What this page calls itself, and what a visitor does on it, in the middle of a sentence. */
  protected readonly thing = this.kind === 'volunteer' ? 'shift' : 'event';
  protected readonly signUp = this.kind === 'volunteer' ? 'sign-up' : 'registration';

  protected readonly state = signal<PageState>('loading');
  private readonly pageMeta = inject(PublicPageMeta);
  protected readonly orgName = signal('');
  protected readonly event = signal<PublicEventInfo | null>(null);
  /** The name of an event that takes no registrations, which is all the server says about it. */
  protected readonly closedName = signal('');
  protected readonly tickets = signal<PublicTicket[]>([]);
  /** The workspace's currency, sent with the event: a visitor has no workspace settings to read. */
  private readonly currency = signal<WorkspaceCurrency>(DEFAULT_CURRENCY);
  /** The workspace's time zone, sent with the event for the same reason. */
  private readonly timeZone = signal(workspaceTimeZone(undefined));
  protected readonly when = computed(() => {
    const event = this.event();
    return event ? formatStartAndEnd(event.start_time, event.end_time, this.timeZone()) : '';
  });
  protected readonly startsAt = computed(() => {
    const event = this.event();
    return event ? formatStart(event.start_time, this.timeZone()) : '';
  });
  protected readonly isPast = signal(false);
  protected readonly isFull = signal(false);
  protected readonly remaining = signal<number | null>(null);
  protected readonly errors = signal<Record<string, string>>({});
  protected readonly submitError = signal<string | null>(null);
  protected readonly submitting = signal(false);

  private readonly values = new Map<string, string>();

  /**
   * The signup form's fields, from the event's legacy string[] config ("mobile:required").
   * Email is always present and required — it is the identity key server-side.
   */
  protected readonly formFields = computed<PublicQuestion[]>(() => {
    const raw = this.event()?.fields ?? [];
    const enabled = new Map<string, boolean>();
    for (const entry of raw) {
      if (typeof entry !== 'string') continue;
      const required = entry.endsWith(':required');
      const key = required ? entry.slice(0, -':required'.length) : entry;
      if (key && key !== 'email') enabled.set(key, required);
    }

    const fields: PublicQuestion[] = [];
    const push = (key: string): void => {
      if (!enabled.has(key)) return;
      const type = key === 'notes' ? 'area' : key === 'country' ? 'select' : 'text';
      const options = key === 'country' ? COUNTRY_OPTIONS : undefined;
      fields.push({ key, label: FIELD_LABELS[key] ?? key, required: enabled.get(key) === true, type, options });
    };

    push('first_name');
    push('last_name');
    fields.push({ key: 'email', label: 'Email address', required: true, type: 'text' });
    for (const key of ['mobile', 'street1', 'city', 'state', 'zip', 'country', 'notes']) {
      push(key);
    }
    return fields;
  });

  public ngOnInit(): void {
    void this.load();
  }

  protected setValue(key: string, value: string): void {
    this.values.set(key, value);
    if (this.errors()[key]) {
      this.errors.update((e) => {
        const next = { ...e };
        delete next[key];
        return next;
      });
    }
  }

  protected formatPrice(cents: number | null): string {
    return cents ? formatMoney(cents, this.currency()) : 'Free';
  }

  protected async submit(): Promise<void> {
    if (this.submitting()) return;

    const fields = this.formFields();
    const errors = answerErrors(fields, this.values);
    this.errors.set(errors);
    if (Object.keys(errors).length > 0) {
      afterNextRender(() => focusFirstError(this.host.nativeElement, fields, errors), { injector: this.injector });
      return;
    }

    this.submitting.set(true);
    this.submitError.set(null);
    try {
      const payload: Record<string, string> = {};
      for (const [key, value] of this.values.entries()) payload[key] = value;

      const res = await fetch(this.submitUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.submitError.set(
          submitRefusalMessage(res.status, data, {
            refused: `Your ${this.signUp} wasn’t submitted. Check your answers and try again.`,
            unconfirmed: `We couldn’t confirm your ${this.signUp}. Check with the organizer before trying again.`,
          }),
        );
        return;
      }
      this.state.set('thanks');
    } catch {
      this.submitError.set('We lost the connection. Check with the organizer before trying again.');
    } finally {
      this.submitting.set(false);
    }
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    const slug = this.route.snapshot.paramMap.get('slug');
    if (!slug) {
      this.state.set('notfound');
      this.pageMeta.setNotFound(this.thing);
      return;
    }
    try {
      const res = await fetch(this.configUrl(slug));
      if (res.status === 404) {
        this.state.set('notfound');
        this.pageMeta.setNotFound(this.thing);
        return;
      }
      // Anything else says nothing about the event itself (rate limit, outage, bad gateway).
      if (!res.ok) {
        this.state.set('error');
        return;
      }
      const data = await res.json();
      if (data?.orgName) this.orgName.set(String(data.orgName));
      if (data?.status === 'closed') {
        this.closedName.set(String(data.name ?? `this ${this.thing}`));
        this.state.set('closed');
        this.pageMeta.set(this.closedName(), this.orgName());
        return;
      }
      this.event.set(data.event as PublicEventInfo);
      this.tickets.set(Array.isArray(data.tickets) ? (data.tickets as PublicTicket[]) : []);
      this.currency.set(toWorkspaceCurrency(data.currency));
      this.timeZone.set(workspaceTimeZone(data.timeZone));
      this.isPast.set(!!data.isPast);
      this.isFull.set(!!data.isFull);
      this.remaining.set(typeof data.remaining === 'number' ? data.remaining : null);
      this.state.set('open');
      // Tab title and share card, now that the org and event names are known.
      this.pageMeta.set(this.event()?.name ?? '', this.orgName(), this.event()?.description ?? undefined);
    } catch {
      this.state.set('error');
    }
  }

  private configUrl(slug: string): string {
    const path = this.kind === 'volunteer' ? 'api/events/v' : 'api/event-pages/e';
    return `${apiBase()}/${path}/${encodeURIComponent(slug)}${tenantQuery()}`;
  }

  private submitUrl(): string {
    const slug = this.route.snapshot.paramMap.get('slug') ?? '';
    const path = this.kind === 'volunteer' ? 'api/events/signup' : 'api/event-pages/rsvp';
    return `${apiBase()}/${path}/${encodeURIComponent(slug)}${tenantQuery()}`;
  }
}
