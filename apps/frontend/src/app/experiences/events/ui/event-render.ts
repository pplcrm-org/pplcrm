import { Component, computed, input } from '@angular/core';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';

import { PublicField } from '../../../shared/components/public-page/public-field';
import { PublicOrgHeader } from '../../../shared/components/public-org-header/public-org-header';
import { type PublicEventKind, publicSignupQuestions } from './public-event-fields';

/** What the preview shows of an event or shift, with the edits that are not saved yet. */
export interface PublicEventPreview {
  name: string;
  description: string;
  /** The start and end as the public page words them. Empty until both are entered. */
  when: string;
  location: string;
  capacity: number | null;
  /** The places not taken. Null on a saved record: the editors do not load how many people are coming. */
  remaining: number | null;
  contactEmail: string;
  contactPhone: string;
  isPast: boolean;
  /** A private shift has no link to the list of all shifts. */
  isPrivate: boolean;
  /** Events only. */
  tickets: readonly { name: string; description: string; price: string }[];
  /** The collected field keys, as stored ("mobile:required"). */
  fields: readonly string[];
}

/**
 * A picture of the open /e/:slug and /v/:slug pages for the event and shift editors. It has to look
 * like `public-event.ts`, so nothing in it is `disabled` (that greys out the fields and the button).
 * It takes no clicks and no keyboard focus instead.
 */
@Component({
  selector: 'pc-event-render',
  imports: [PcNumberPipe, PublicField, PublicOrgHeader],
  host: { class: 'block' },
  template: `
    @let event = preview();
    <div class="pointer-events-none mx-auto w-full max-w-[760px]">
      <pc-public-org-header class="mb-5 block" [name]="orgName()" />

      @if (kind() === 'volunteer' && !event.isPrivate) {
        <span class="link link-primary link-hover mb-4 inline-flex min-h-11 items-center text-sm">
          ← All volunteer shifts
        </span>
      }

      <div class="pc-panel p-6">
        <p class="pc-eyebrow mb-1">{{ kind() === 'volunteer' ? 'Volunteer shift' : 'Event' }}</p>
        <h2 class="mb-1 text-xl font-bold break-words">{{ event.name }}</h2>
        @if (event.description) {
          <p class="mb-4 text-sm leading-relaxed break-words text-base-content/75">{{ event.description }}</p>
        }

        <div class="mb-6 flex flex-col gap-2 text-sm">
          <div class="flex items-baseline gap-2">
            <span class="pc-eyebrow w-24 shrink-0">When</span>
            <span>{{ event.when || 'Enter the start and end' }}</span>
          </div>
          @if (event.location) {
            <div class="flex items-baseline gap-2">
              <span class="pc-eyebrow w-24 shrink-0">Where</span>
              <span>{{ event.location }}</span>
            </div>
          }
          @if (event.capacity !== null) {
            <div class="flex items-baseline gap-2">
              <span class="pc-eyebrow w-24 shrink-0">Spots</span>
              <span class="tabular-nums">
                @if (event.remaining !== null) {
                  {{ event.remaining | pcNumber }} of {{ event.capacity | pcNumber }} left
                } @else {
                  {{ event.capacity | pcNumber }} in total
                }
              </span>
            </div>
          }
          @if (event.contactEmail || event.contactPhone) {
            <div class="flex items-baseline gap-2">
              <span class="pc-eyebrow w-24 shrink-0">Questions</span>
              <span class="min-w-0 break-words">
                @if (event.contactEmail) {
                  <span class="link-hover link text-primary">{{ event.contactEmail }}</span>
                }
                @if (event.contactEmail && event.contactPhone) {
                  ·
                }
                {{ event.contactPhone }}
              </span>
            </div>
          }
        </div>

        @if (kind() === 'event' && event.tickets.length > 0) {
          <div class="mb-6">
            <h3 class="mb-2 text-sm font-semibold">Tickets</h3>
            <div class="flex flex-col gap-2">
              @for (ticket of event.tickets; track $index) {
                <div class="flex items-center justify-between pc-panel px-4 py-3">
                  <div>
                    <p class="text-sm font-medium">{{ ticket.name }}</p>
                    @if (ticket.description) {
                      <p class="text-xs text-base-content/75">{{ ticket.description }}</p>
                    }
                  </div>
                  <span class="text-sm font-semibold tabular-nums text-primary">{{ ticket.price }}</span>
                </div>
              }
            </div>
          </div>
        }

        <div class="divider my-2"></div>

        <h3 class="mb-3 text-sm font-semibold">
          {{ kind() === 'volunteer' ? 'Sign up to volunteer' : 'RSVP for this event' }}
        </h3>

        @if (event.isPast) {
          <p class="text-sm text-base-content/75">
            {{
              kind() === 'volunteer'
                ? 'This shift has passed and sign-up is closed.'
                : 'This event has passed and registration is closed.'
            }}
          </p>
        } @else {
          <div class="flex flex-col gap-5 md:max-w-[380px]" inert>
            @for (field of questions(); track field.key) {
              <pc-public-field [question]="field" />
            }
            <button class="btn btn-primary min-h-11 w-full" type="button" tabindex="-1">
              {{ kind() === 'volunteer' ? 'Sign up to volunteer' : 'Confirm RSVP' }}
            </button>
          </div>
        }
      </div>

      <p class="mt-6 text-center text-xs text-base-content/65">Powered by pplCRM</p>
    </div>
  `,
})
export class EventRenderComponent {
  public readonly kind = input.required<PublicEventKind>();
  public readonly orgName = input.required<string>();
  public readonly preview = input.required<PublicEventPreview>();

  protected readonly questions = computed(() => publicSignupQuestions(this.preview().fields));
}
