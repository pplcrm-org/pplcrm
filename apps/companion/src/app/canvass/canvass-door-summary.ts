import { Component, computed, inject, input } from '@angular/core';

import type { CompanionHousehold } from '@common/companion';
import { Icon } from '@icons/icon';

import { doorStreetAddress, hasVoted, householdStance, livingResidents, residentSummary } from './canvass-derive';
import { CanvassStore } from './canvass-store';
import {
  doorChipClass,
  doorChipLabel,
  doorIsUntouched,
  lastVisitLabel,
  stanceStyle,
  type StanceStyle,
} from './canvass-ui';

/**
 * What a door's row says: who lives there, where it is, and what has happened. Every list of doors on
 * the phone uses it. Names and addresses wrap instead of being cut off, because a volunteer reads the
 * row to find the right door. A door nobody has tried yet has no chip: that is the normal case, and a
 * screen reader still hears it.
 */
@Component({
  selector: 'pc-canvass-door-summary',
  imports: [Icon],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    @let h = household();
    <span class="flex items-start justify-between gap-2">
      <span class="min-w-0 font-medium [overflow-wrap:anywhere]">{{ title() }}</span>
      @if (untouched()) {
        <span class="sr-only">{{ chipLabel() }}</span>
      } @else {
        <span [class]="chipClass()" class="shrink-0">{{ chipLabel() }}</span>
      }
    </span>
    @if (detail() || hasMarks()) {
      <span class="mt-0.5 flex items-start justify-between gap-2">
        <span class="min-w-0 text-xs text-base-content/70 [overflow-wrap:anywhere]">{{ detail() }}</span>
        @if (hasMarks()) {
          <!-- They change what is asked at the door. -->
          <span class="flex shrink-0 items-center gap-1.5">
            @if (people(); as n) {
              <span class="flex items-center gap-1 text-xs tabular-nums text-base-content/60" [title]="peopleTitle()">
                <pc-icon name="user-group" [size]="4" [label]="peopleTitle()" /><span aria-hidden="true">{{ n }}</span>
              </span>
            }
            <!-- Only a sign that is still owed: a delivered one leaves nothing to do here. -->
            @if (h.yard_sign?.status === 'requested') {
              <pc-icon
                name="yard-sign"
                [size]="4"
                class="text-info"
                title="Owed a yard sign"
                label="Owed a yard sign"
              />
            }
            @if (voted()) {
              <pc-icon
                name="check-circle"
                [size]="4"
                class="text-success"
                title="Already voted"
                label="Already voted"
              />
            }
            @if (stance(); as s) {
              <pc-icon [name]="s.icon" [size]="4" [class]="s.tone" [title]="s.label" [label]="s.label" />
            }
          </span>
        }
      </span>
    }
    @if (lastVisit(); as note) {
      <span class="mt-0.5 block text-xs text-base-content/60">{{ note }}</span>
    }
  `,
})
export class CanvassDoorSummary {
  private readonly store = inject(CanvassStore);

  public readonly household = input.required<CompanionHousehold>();
  /** Leads the row in place of the names, which then stand below it: "Unit 302" in a building. */
  public readonly heading = input<string | null>(null);

  private readonly residents = computed(() => residentSummary(this.household()));
  private readonly address = computed(() => doorStreetAddress(this.household()));
  protected readonly title = computed(() => this.heading() ?? (this.residents() || this.address()));
  protected readonly detail = computed(() => {
    if (this.heading() != null) return this.residents();
    return this.residents() ? this.address() : '';
  });

  protected readonly chipClass = computed(() => doorChipClass(this.household(), this.store.mode()));
  protected readonly chipLabel = computed(() => doorChipLabel(this.household(), this.store.mode()));
  protected readonly untouched = computed(() => doorIsUntouched(this.household(), this.store.mode()));

  /** A delivery asks nobody anything, so its rows have no marks. */
  private readonly marked = computed(() => this.store.mode() !== 'delivery');
  protected readonly people = computed(() => (this.marked() ? livingResidents(this.household()).length : 0));
  protected readonly peopleTitle = computed(() =>
    this.people() === 1 ? '1 person on file here' : `${this.people()} people on file here`,
  );
  protected readonly voted = computed(() => this.marked() && hasVoted(this.household()));
  protected readonly stance = computed<StanceStyle | null>(() =>
    this.marked() ? stanceStyle(householdStance(this.household())) : null,
  );
  protected readonly hasMarks = computed(
    () =>
      this.people() > 0 ||
      this.voted() ||
      this.stance() != null ||
      (this.marked() && this.household().yard_sign?.status === 'requested'),
  );

  protected readonly lastVisit = computed(() =>
    lastVisitLabel(this.household().last_knock, {
      myName: this.store.payload()?.canvasser_name ?? null,
      now: Date.now(),
      delivery: this.store.mode() === 'delivery',
    }),
  );
}
