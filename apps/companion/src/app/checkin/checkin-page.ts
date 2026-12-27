import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { CheckinWalkInObj, type CheckinWalkInType } from '@common/companion';

import { CompanionSessionService } from '../gate/companion-api';
import { CompanionGate } from '../gate/companion-gate';
import {
  type GuestRow,
  arrivedText,
  capacityText,
  capacityWarnings,
  countGuests,
  eventIsFull,
  guestName,
  openTicketTypes,
  searchGuests,
  timeLabel,
} from './checkin-derive';
import { type HeldCheckin, deleteCopy } from './checkin-storage';
import { CheckinStore } from './checkin-store';

/**
 * - `gate`: the volunteer proves who they are (the same gate as every volunteer link).
 * - `loading` / `unavailable`: reading the guest list for the first time needs a connection.
 * - `list`: the guest list. `walk_in`: the form for a guest who is not on it.
 * - `closed`: the link no longer works.
 */
type Mode = 'gate' | 'loading' | 'unavailable' | 'list' | 'walk_in' | 'closed';

const NOT_STORED = 'We couldn’t save this on the phone. Free some storage space, then try again.';

function waitingText(waiting: number): string {
  return waiting === 1 ? '1 change is saved on this phone' : `${waiting} changes are saved on this phone`;
}

/** What a refused change was, in the volunteer's words. */
function heldTitle(held: HeldCheckin): string {
  const type = held.entry.op.type;
  if (type === 'walk_in') return `Walk-in: ${held.entry.label}`;
  return type === 'check_in' ? `Check-in: ${held.entry.label}` : `Undo: ${held.entry.label}`;
}

/**
 * `/c/:code` — event check-in at the door. One event's guest list on a volunteer's phone: search by
 * name, mark a guest as arrived with one tap, add a walk-in.
 *
 * The page works with no connection once the list has been read: every tap is stored on the phone
 * first and sent when there is a connection. The list shows names, ticket types and who has
 * arrived, and nothing else about a guest.
 */
@Component({
  selector: 'pc-checkin-page',
  imports: [CompanionGate, FormsModule, Icon],
  providers: [CheckinStore],
  template: `
    @switch (mode()) {
      @case ('gate') {
        <pc-companion-gate
          kind="join"
          [token]="code()"
          [waiting]="store.waiting()"
          [openOffline]="openOffline"
          (ready)="onGateReady()"
          (refused)="onGateRefused()"
        >
          <div class="flex min-h-screen items-center justify-center">
            <span class="loading loading-spinner loading-md opacity-40" aria-label="Opening the guest list"></span>
          </div>
        </pc-companion-gate>
      }
      @case ('loading') {
        <div class="flex min-h-screen items-center justify-center">
          <span class="loading loading-spinner loading-md opacity-40" aria-label="Opening the guest list"></span>
        </div>
      }
      @case ('unavailable') {
        <div class="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
          <pc-icon name="exclamation-triangle" [size]="8" class="text-warning"></pc-icon>
          <h1 class="text-lg font-semibold">We couldn’t load the guest list</h1>
          <p class="text-base-content/70">
            Reading the list for the first time needs a connection. After that, check-in works without one.
          </p>
          <button type="button" class="btn btn-primary" [disabled]="retrying()" (click)="retryLoad()">
            @if (retrying()) {
              <span class="loading loading-spinner loading-xs"></span>
            }
            Try again
          </button>
        </div>
      }
      @case ('closed') {
        <div class="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
          <pc-icon name="exclamation-triangle" [size]="8" class="text-warning"></pc-icon>
          <h1 class="text-lg font-semibold">This check-in link no longer works</h1>
          <p class="text-base-content/70">
            A check-in link stops 12 hours after its event ends, and staff can turn it off sooner. The guest list has
            been removed from this phone.
          </p>
          @if (store.waiting() > 0) {
            <p class="alert alert-warning text-left" role="status">
              {{ waitingLine() }}. They are sent when there is a connection.
            </p>
          }
          @if (store.held().length > 0) {
            <p class="alert alert-warning text-left" role="status">
              {{ store.held().length === 1 ? '1 change was' : store.held().length + ' changes were' }} not saved. Tell
              the event’s organizer which guests they were for.
            </p>
            <ul class="w-full text-left">
              @for (held of store.held(); track held.entry.op.op_id) {
                <li class="border-t border-base-300 py-2">
                  <p class="font-medium">{{ titleOf(held) }}</p>
                  <p class="text-xs text-base-content/70">{{ held.reason }}</p>
                </li>
              }
            </ul>
          }
        </div>
      }
      @case ('walk_in') {
        <div class="mx-auto min-h-screen max-w-md p-4">
          <button type="button" class="btn btn-ghost btn-sm -ml-2 mb-2" (click)="closeWalkIn()">
            <pc-icon name="arrow-left" [size]="4"></pc-icon>
            Guest list
          </button>
          <h1 class="text-lg font-semibold">Add a walk-in</h1>
          <p class="mb-4 text-base-content/70">
            For a guest who is not on the list. They are added to the event and marked as arrived.
          </p>
          @if (full()) {
            <p class="alert alert-warning mb-4" role="status">
              The event is full, so a walk-in cannot be added. Ask the event’s organizer to raise the limit.
            </p>
          }
          <form class="flex flex-col gap-3" (ngSubmit)="saveWalkIn()">
            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium">First name</span>
              <input
                class="input input-bordered min-h-11 w-full"
                name="first_name"
                autocomplete="off"
                autocapitalize="words"
                [(ngModel)]="walkIn.first_name"
              />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium">Last name</span>
              <input
                class="input input-bordered min-h-11 w-full"
                name="last_name"
                autocomplete="off"
                autocapitalize="words"
                [(ngModel)]="walkIn.last_name"
              />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium">Email (optional)</span>
              <input
                class="input input-bordered min-h-11 w-full"
                name="email"
                type="email"
                inputmode="email"
                autocomplete="off"
                autocapitalize="none"
                [(ngModel)]="walkIn.email"
              />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium">Mobile (optional)</span>
              <input
                class="input input-bordered min-h-11 w-full"
                name="mobile"
                type="tel"
                inputmode="tel"
                autocomplete="off"
                [(ngModel)]="walkIn.mobile"
              />
            </label>
            <p class="text-xs text-base-content/70">
              With an email or a mobile number, pplCRM finds this person if they are already known, instead of adding
              them a second time.
            </p>
            @if (ticketChoices().length > 0) {
              <label class="flex flex-col gap-1">
                <span class="text-xs font-medium">Ticket type</span>
                <select
                  class="select select-bordered min-h-11 w-full"
                  name="ticket"
                  [(ngModel)]="walkIn.ticket_type_id"
                >
                  <option value="">No ticket type</option>
                  @for (ticket of ticketChoices(); track ticket.id) {
                    <option [value]="ticket.id">{{ ticket.name }}</option>
                  }
                </select>
              </label>
            }
            @if (walkInError(); as message) {
              <p class="text-sm text-error" role="alert">{{ message }}</p>
            }
            <div class="mt-2 flex justify-end gap-2">
              <button type="button" class="btn btn-outline btn-accent" (click)="closeWalkIn()">Cancel</button>
              <button type="submit" class="btn btn-primary" [disabled]="full()">Add and check in</button>
            </div>
          </form>
        </div>
      }
      @case ('list') {
        @if (store.payload(); as payload) {
          <div class="mx-auto flex min-h-screen max-w-md flex-col pb-24">
            <header class="sticky top-0 z-20 border-b border-base-300 bg-base-100 px-4 pb-3 pt-3">
              <p class="text-xs font-medium text-base-content/60">Event check-in</p>
              <h1 class="text-lg font-semibold leading-tight">{{ payload.event.name }}</h1>
              <p class="text-xs text-base-content/60">{{ whenText() }}</p>
              <p class="mt-2" aria-live="polite">
                <span class="text-2xl font-semibold tabular-nums">{{ counts().arrived }}</span>
                <span class="tabular-nums"> of {{ counts().expected }} arrived</span>
              </p>
              <label class="input input-bordered mt-2 flex min-h-11 w-full items-center gap-2">
                <pc-icon name="magnifying-glass" [size]="4" class="opacity-60"></pc-icon>
                <input
                  class="grow"
                  type="search"
                  name="search"
                  placeholder="Search by name"
                  aria-label="Search guests by name"
                  autocomplete="off"
                  autocapitalize="none"
                  [ngModel]="term()"
                  (ngModelChange)="term.set($event)"
                />
              </label>
            </header>

            <p class="bg-base-200 px-4 py-2 text-xs" role="status" [class.text-warning]="!store.online()">
              {{ statusLine() }}
            </p>

            @for (warning of warnings(); track warning.ticket) {
              <p class="alert alert-warning mx-4 mt-3" role="status">{{ capacityLine(warning) }}</p>
            }

            @if (store.held().length > 0) {
              <section class="mx-4 mt-3 pc-panel p-3" aria-label="Changes that were not saved">
                <h2 class="font-semibold">
                  {{
                    store.held().length === 1
                      ? '1 change was not saved'
                      : store.held().length + ' changes were not saved'
                  }}
                </h2>
                <ul>
                  @for (held of store.held(); track held.entry.op.op_id) {
                    <li class="mt-2 border-t border-base-300 pt-2">
                      <p class="font-medium">{{ titleOf(held) }}</p>
                      <p class="text-xs text-base-content/70">{{ held.reason }}</p>
                      <div class="mt-2 flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          class="btn btn-outline btn-error btn-sm"
                          (click)="store.discardHeld(held.entry.op.op_id)"
                        >
                          Remove
                        </button>
                        @if (held.refusal && held.entry.op.type === 'check_in') {
                          <button
                            type="button"
                            class="btn btn-primary btn-sm"
                            (click)="store.retryHeld(held.entry.op.op_id, true)"
                          >
                            Check in anyway
                          </button>
                        } @else {
                          <button
                            type="button"
                            class="btn btn-outline btn-primary btn-sm"
                            (click)="store.retryHeld(held.entry.op.op_id)"
                          >
                            Try again
                          </button>
                        }
                      </div>
                    </li>
                  }
                </ul>
              </section>
            }

            <ul class="px-4">
              @for (row of shown(); track row.registration_id) {
                <li class="flex items-center gap-3 border-b border-base-300 py-3">
                  <div class="min-w-0 grow">
                    <p class="truncate font-medium">{{ nameOf(row) }}</p>
                    <p class="text-xs text-base-content/70">
                      {{ detailOf(row) }}
                    </p>
                    @if (asking() === row.registration_id) {
                      <p class="mt-2 text-xs text-warning" role="alert">
                        {{ nameOf(row) }} cancelled, and the event is full. Check in anyway?
                      </p>
                      <div class="mt-2 flex gap-2">
                        <button type="button" class="btn btn-outline btn-accent btn-sm" (click)="asking.set(null)">
                          Cancel
                        </button>
                        <button type="button" class="btn btn-primary btn-sm" (click)="checkIn(row, true)">
                          Check in anyway
                        </button>
                      </div>
                    }
                  </div>
                  @if (row.status === 'attended') {
                    <pc-icon name="check-circle" [size]="6" class="shrink-0 text-success"></pc-icon>
                    @if (row.by_you) {
                      <button
                        type="button"
                        class="btn btn-outline btn-primary btn-sm shrink-0"
                        [attr.aria-label]="'Undo check-in of ' + nameOf(row)"
                        (click)="undo(row)"
                      >
                        Undo
                      </button>
                    }
                  } @else if (asking() !== row.registration_id) {
                    <button
                      type="button"
                      class="btn btn-sm shrink-0"
                      [class.btn-primary]="row.status !== 'cancelled'"
                      [class.btn-outline]="row.status === 'cancelled'"
                      [class.btn-warning]="row.status === 'cancelled'"
                      [attr.aria-label]="'Check in ' + nameOf(row)"
                      (click)="checkIn(row)"
                    >
                      Check in
                    </button>
                  }
                </li>
              } @empty {
                <li class="flex flex-col items-center gap-3 py-10 text-center">
                  @if (term().trim()) {
                    <p>No guest matches “{{ term().trim() }}”.</p>
                    <button type="button" class="btn btn-outline btn-primary" (click)="openWalkIn(term())">
                      Add “{{ term().trim() }}” as a walk-in
                    </button>
                  } @else {
                    <p>Nobody has registered for this event yet. Add guests as they arrive.</p>
                  }
                </li>
              }
            </ul>

            <div class="mt-6 px-4 text-center">
              <p class="text-xs text-base-content/60">Signed in as {{ payload.volunteer_name }}</p>
              <button type="button" class="btn btn-ghost btn-sm mt-1" [disabled]="finishing()" (click)="finish()">
                @if (finishing()) {
                  <span class="loading loading-spinner loading-xs"></span>
                }
                End check-in on this phone
              </button>
            </div>
          </div>

          <div class="pc-bottom-bar fixed inset-x-0 bottom-0 z-30 border-t border-base-300 bg-base-100">
            <div class="mx-auto flex h-14 max-w-md items-center px-4">
              <button type="button" class="btn btn-primary w-full" (click)="openWalkIn('')">
                <pc-icon name="user-plus" [size]="5"></pc-icon>
                Add a walk-in
              </button>
            </div>
          </div>
        }
      }
    }
  `,
})
export class CheckinPage {
  /** Route param: the event's check-in code from /c/:code. */
  public readonly code = input.required<string>();

  protected readonly store = inject(CheckinStore);
  private readonly alerts = inject(AlertService);
  private readonly router = inject(Router);
  private readonly session = inject(CompanionSessionService);

  protected readonly mode = signal<Mode>('gate');
  protected readonly term = signal('');
  /** The cancelled guest the page is asking "Check in anyway?" about. */
  protected readonly asking = signal<string | null>(null);
  protected readonly retrying = signal(false);
  protected readonly finishing = signal(false);
  protected readonly walkInError = signal<string | null>(null);
  protected walkIn = { first_name: '', last_name: '', email: '', mobile: '', ticket_type_id: '' };

  protected readonly shown = computed(() => searchGuests(this.store.rows(), this.term()));
  protected readonly counts = computed(() => countGuests(this.store.rows()));
  protected readonly warnings = computed(() => {
    const payload = this.store.payload();
    return payload ? capacityWarnings(payload, this.store.rows()) : [];
  });
  protected readonly full = computed(() => {
    const payload = this.store.payload();
    return payload != null && eventIsFull(payload, this.store.rows());
  });
  protected readonly ticketChoices = computed(() => {
    const payload = this.store.payload();
    return payload ? openTicketTypes(payload, this.store.rows()) : [];
  });
  private readonly ticketNames = computed(
    () => new Map((this.store.payload()?.ticket_types ?? []).map((ticket) => [ticket.id, ticket.name])),
  );

  protected readonly whenText = computed(() => {
    const event = this.store.payload()?.event;
    if (!event) return '';
    const start = new Date(event.start_time);
    const day = start.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    const when = `${day}, ${timeLabel(event.start_time)}`;
    return event.location ? `${when} · ${event.location}` : when;
  });

  protected readonly waitingLine = computed(() => waitingText(this.store.waiting()));

  /** One line that says whether this phone is connected and what it still holds. */
  protected readonly statusLine = computed(() => {
    const waiting = this.store.waiting();
    const updated = timeLabel(this.store.loadedAt()?.toISOString() ?? null);
    if (!this.store.online()) {
      const kept = waiting === 0 ? 'Check-ins are saved on this phone' : `${waitingText(waiting)}`;
      return `No connection. ${kept} and sent when the connection returns. List read at ${updated}.`;
    }
    if (waiting > 0) return `Sending. ${waitingText(waiting)}.`;
    return updated ? `Everything is sent. List updated at ${updated}.` : 'Everything is sent.';
  });

  /** Bound for the gate: may the page open with the list this phone holds? */
  protected readonly openOffline = (): boolean => this.store.canOpenOffline(this.code());

  constructor() {
    // What the server said about changes sent earlier: someone else was first, or a warning.
    effect(() => {
      const notices = this.store.notices();
      if (notices.length === 0) return;
      untracked(() => {
        for (const notice of notices) {
          if (notice.tone === 'warning') this.alerts.showWarn(notice.text);
          else this.alerts.showInfo(notice.text);
        }
        this.store.clearNotices();
      });
    });
    effect(() => {
      const access = this.store.access();
      untracked(() => {
        if (access === 'gone') this.mode.set('closed');
        // The gate asks the volunteer to prove who they are again. Unsent changes stay on the phone.
        if (access === 'ended') {
          this.session.clearSession();
          this.mode.set('gate');
        }
      });
    });
  }

  protected onGateReady(): void {
    this.store.begin(this.code());
    void this.open();
  }

  /** The server says this link does not work, so its guest list must not stay on the phone. */
  protected onGateRefused(): void {
    deleteCopy();
  }

  protected retryLoad(): void {
    void this.open();
  }

  protected nameOf(row: GuestRow): string {
    return guestName(row);
  }

  protected titleOf(held: HeldCheckin): string {
    return heldTitle(held);
  }

  protected capacityLine(warning: Parameters<typeof capacityText>[0]): string {
    return capacityText(warning);
  }

  /** The line under a guest's name: the ticket type, then where they stand. */
  protected detailOf(row: GuestRow): string {
    const parts: string[] = [];
    const ticket = row.ticket_type_id ? this.ticketNames().get(row.ticket_type_id) : undefined;
    if (ticket) parts.push(ticket);
    if (row.status === 'attended') parts.push(arrivedText(row));
    else if (row.status === 'cancelled') parts.push('Cancelled');
    else parts.push('Not arrived');
    if (row.waiting) parts.push('saved on this phone');
    return parts.join(' · ');
  }

  protected checkIn(row: GuestRow, anyway = false): void {
    // A guest who cancelled gave their place up. At a full event the volunteer decides.
    if (row.status === 'cancelled' && this.full() && !anyway) {
      this.asking.set(row.registration_id);
      return;
    }
    this.asking.set(null);
    if (!this.store.checkIn(row.registration_id, anyway)) {
      this.alerts.showError(NOT_STORED);
      return;
    }
    this.alerts.showSuccess(`${guestName(row)} checked in.`, {
      label: 'Undo',
      run: () => this.undo(row),
    });
  }

  protected undo(row: GuestRow): void {
    const outcome = this.store.undo(row.registration_id);
    if (outcome === 'busy') this.alerts.showInfo('This check-in is being sent. Try again in a moment.');
    else if (outcome === 'not_saved') this.alerts.showError(NOT_STORED);
    else this.alerts.showSuccess(`Check-in of ${guestName(row)} undone.`);
  }

  protected openWalkIn(typed: string): void {
    const [first = '', ...rest] = typed.trim().split(/\s+/);
    this.walkIn = { first_name: first, last_name: rest.join(' '), email: '', mobile: '', ticket_type_id: '' };
    this.walkInError.set(null);
    this.mode.set('walk_in');
  }

  protected closeWalkIn(): void {
    this.mode.set('list');
  }

  protected saveWalkIn(): void {
    if (this.full()) return;
    const typed = this.walkIn;
    const parsed = CheckinWalkInObj.safeParse({
      first_name: typed.first_name,
      last_name: typed.last_name.trim() || null,
      email: typed.email.trim().toLowerCase() || null,
      mobile: typed.mobile.trim() || null,
      ticket_type_id: typed.ticket_type_id || null,
    });
    if (!parsed.success) {
      this.walkInError.set(walkInProblem(parsed.error.issues[0]?.path[0]));
      return;
    }
    const input: CheckinWalkInType = parsed.data;
    const rowId = this.store.addWalkIn(input);
    if (rowId == null) {
      this.walkInError.set(NOT_STORED);
      return;
    }
    const name = guestName({ first_name: input.first_name, last_name: input.last_name ?? '' });
    this.term.set('');
    this.mode.set('list');
    this.alerts.showSuccess(`${name} added and checked in.`, {
      label: 'Undo',
      run: () => {
        const outcome = this.store.undo(rowId);
        if (outcome !== 'done') {
          this.alerts.showInfo('The walk-in has been sent. Find them in the list and tap Undo there.');
        }
      },
    });
  }

  /** Sends what is waiting, removes the guest list from this phone and signs the volunteer out. */
  protected async finish(): Promise<void> {
    if (this.finishing()) return;
    this.finishing.set(true);
    try {
      await this.store.sync();
      if (this.store.waiting() > 0) {
        this.alerts.showError(
          `${waitingText(this.store.waiting())} and not sent yet. Connect to the internet and try again, so that they are not left behind.`,
        );
        return;
      }
      this.store.leave();
      await this.session.endSession();
      await this.router.navigate(['/'], { replaceUrl: true });
    } finally {
      this.finishing.set(false);
    }
  }

  /** Shows the list this phone holds at once, then reads it again from the server. */
  private async open(): Promise<void> {
    const held = this.store.payload() != null;
    this.mode.set(held ? 'list' : 'loading');
    this.retrying.set(true);
    const outcome = await this.store.load();
    this.retrying.set(false);
    if (outcome === 'open') {
      this.mode.set('list');
      this.store.watch();
      return;
    }
    // `ended` and `gone` are handled where the store's access changes.
    if (outcome === 'unreachable') {
      if (held) this.store.watch();
      else this.mode.set('unavailable');
    }
  }
}

function walkInProblem(field: PropertyKey | undefined): string {
  if (field === 'first_name') return 'Enter a first name.';
  if (field === 'email') return 'Enter a complete email address, or leave it empty.';
  if (field === 'mobile') return 'Enter a shorter mobile number.';
  return 'Enter a shorter name.';
}
