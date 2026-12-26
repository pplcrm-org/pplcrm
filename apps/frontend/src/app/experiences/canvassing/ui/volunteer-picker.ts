import { Component, DestroyRef, ElementRef, computed, inject, input, output, signal, viewChild } from '@angular/core';

import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';

import { debounce } from '../../../../../../../libs/common/src';
import { loadFailureReason } from '../../../services/api/user-message';
import { CanvassingService, type AssignableVolunteer } from '../services/canvassing-service';

const SEARCH_DELAY_MS = 250;
/** The width from which the list stands beside the turfs (Tailwind's `lg`). */
const SIDE_BY_SIDE = '(min-width: 1024px)';

interface PickerRow {
  volunteer: AssignableVolunteer;
  /** Chosen for the open turf, but not sent yet. */
  chosen: boolean;
  /** Already on the open turf, with a link. */
  onTurf: boolean;
  note: string;
  warn: boolean;
}

/**
 * The volunteers beside the turf list on the "Assign turfs" page. People without a turf come first,
 * and everyone else shows the turfs they already have or were just chosen for.
 */
@Component({
  selector: 'pc-volunteer-picker',
  imports: [EmptyState, LoadFailed, PcNumberPipe],
  host: { class: 'block' },
  template: `
    <div class="flex flex-col gap-3 border-b border-base-300 p-4">
      <div>
        <h2 class="text-sm font-semibold">Add people to {{ turfName() }}</h2>
        <p class="text-xs text-base-content/60">
          @if (everyone()) {
            Showing everyone in People.
            <button type="button" class="link link-primary" (click)="searchEveryone(false)">Volunteers only</button>
          } @else {
            Volunteers without a turf are listed first.
          }
        </p>
      </div>
      <label class="flex flex-col gap-1 text-xs font-medium">
        {{ everyone() ? 'Find a person' : 'Find a volunteer' }}
        <input
          #searchBox
          type="search"
          class="input input-bordered input-sm w-full font-normal"
          placeholder="Type a name"
          autocomplete="off"
          [value]="query()"
          (input)="onQuery(searchBox.value)"
        />
      </label>
    </div>

    @if (gate.failed()) {
      <pc-load-failed
        message="We couldn’t load the volunteers."
        [compact]="true"
        [reason]="gate.failedReason()"
        [busy]="gate.active()"
        (retry)="load()"
      />
    } @else if (rows().length > 0) {
      <ul class="max-h-96 overflow-y-auto p-1.5" [class.opacity-60]="loading()" [attr.aria-busy]="loading()">
        @for (row of rows(); track row.volunteer.person_id) {
          <li>
            <label
              class="flex min-h-11 items-center gap-3 rounded-field px-2.5 py-1"
              [class]="row.onTurf ? 'opacity-60' : 'cursor-pointer hover:bg-base-200'"
              [class.bg-primary/10]="row.chosen"
            >
              <input
                type="checkbox"
                class="checkbox checkbox-sm"
                [checked]="row.chosen || row.onTurf"
                [disabled]="row.onTurf"
                (change)="toggled.emit(row.volunteer)"
              />
              <span class="min-w-0 text-xs">
                <span class="block truncate font-medium">{{ row.volunteer.name }}</span>
                <span class="block" [class]="row.warn ? 'text-warning' : 'text-base-content/60'">{{ row.note }}</span>
              </span>
            </label>
          </li>
        }
      </ul>
      @if (hidden() > 0) {
        <p class="border-t border-base-300 px-4 py-2 text-xs text-base-content/60">
          Showing {{ rows().length | pcNumber }} of {{ total() | pcNumber }}. Type a name to find the others.
        </p>
      }
    } @else if (loaded()) {
      <pc-empty-state icon="user-group" [compact]="true" [title]="emptyText()">
        @if (!everyone()) {
          <button type="button" class="btn btn-outline btn-primary btn-xs" (click)="searchEveryone(true)">
            Search everyone in People
          </button>
        }
      </pc-empty-state>
    } @else if (loading()) {
      <div class="flex flex-col gap-2 p-4" aria-hidden="true">
        @for (line of [1, 2, 3, 4]; track line) {
          <div class="skeleton h-8 w-full"></div>
        }
      </div>
    }
  `,
})
export class VolunteerPicker {
  public readonly turfId = input.required<string>();
  public readonly turfName = input.required<string>();
  /** The turfs each person was chosen for on this page, by person id. */
  public readonly choices = input.required<ReadonlyMap<string, readonly { id: string; name: string }[]>>();
  public readonly toggled = output<AssignableVolunteer>();

  protected readonly everyone = signal(false);
  protected readonly loaded = signal(false);
  protected readonly query = signal('');
  protected readonly total = signal(0);
  private readonly found = signal<AssignableVolunteer[]>([]);

  protected readonly gate = createLoadingGate();
  protected readonly loading = this.gate.visible;
  private readonly guard = createRequestGuard(inject(DestroyRef));
  private readonly svc = inject(CanvassingService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly searchBox = viewChild.required<ElementRef<HTMLInputElement>>('searchBox');

  protected readonly hidden = computed(() => this.total() - this.found().length);

  /** Ticking someone for the open turf does not move them, so the list stays still while choosing. */
  protected readonly rows = computed<PickerRow[]>(() => {
    const turfId = this.turfId();
    const rows = this.found().map((volunteer) => {
      const chosenFor = this.choices().get(volunteer.person_id) ?? [];
      const others = [...volunteer.turfs, ...chosenFor].filter((t) => t.id !== turfId).map((t) => t.name);
      const onTurf = volunteer.turfs.some((t) => t.id === turfId);
      const unreachable = !volunteer.can_email && !volunteer.can_text;
      const notes = [
        ...(onTurf ? ['Already on this turf'] : []),
        ...(others.length > 0 ? [`${onTurf ? 'Also' : 'Already'} on ${others.join(', ')}`] : []),
        ...(unreachable ? ['No email or mobile on file'] : []),
      ];
      return {
        volunteer,
        chosen: chosenFor.some((t) => t.id === turfId),
        onTurf,
        busy: others.length > 0 || onTurf,
        note: notes.join('. ') || 'No other turf',
        warn: unreachable,
      };
    });
    return rows.sort((a, b) => Number(a.busy) - Number(b.busy));
  });

  protected readonly emptyText = computed(() => {
    if (this.query().trim()) return this.everyone() ? 'Nobody has that name.' : 'No volunteer has that name.';
    return this.everyone() ? 'There is nobody in People yet.' : 'There are no volunteers yet.';
  });

  private readonly searchSoon = debounce((isCurrent: () => boolean) => void this.fetch(isCurrent), SEARCH_DELAY_MS);

  constructor() {
    void this.load();
  }

  /** Bring the list to the user after they picked a turf: the search box beside it, or the list itself below it. */
  public reveal(): void {
    if (window.matchMedia?.(SIDE_BY_SIDE).matches) this.searchBox().nativeElement.focus({ preventScroll: true });
    else this.host.nativeElement.scrollIntoView?.({ block: 'start' });
  }

  protected load(): Promise<void> {
    return this.fetch(this.guard.begin());
  }

  protected onQuery(value: string): void {
    this.query.set(value);
    this.searchSoon(this.guard.begin());
  }

  protected searchEveryone(on: boolean): void {
    this.everyone.set(on);
    void this.load();
  }

  private async fetch(isCurrent: () => boolean): Promise<void> {
    if (!isCurrent()) return;
    using _ = this.gate.begin();
    try {
      const answer = await this.svc.getAssignableVolunteers({
        everyone: this.everyone(),
        search: this.query().trim() || undefined,
      });
      if (!isCurrent()) return;
      this.found.set(answer.rows);
      this.total.set(answer.total);
      this.loaded.set(true);
    } catch (err) {
      if (isCurrent()) this.gate.fail(loadFailureReason(err));
    }
  }
}
