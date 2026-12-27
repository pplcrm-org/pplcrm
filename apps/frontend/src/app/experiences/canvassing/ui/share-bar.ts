import { Component, computed, input } from '@angular/core';
import type { KnockResponse } from '@common';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';

/** One part of a whole: its name, its size and the class of its colour. */
export interface ShareSegment {
  key: string;
  label: string;
  value: number;
  color: string;
}

/** How many results had each answer, plus the doors where nobody answered. */
type AnswerMix = Record<KnockResponse | 'no_answer', number>;

/** The answers at the doors, in the order and the colours every bar on these pages uses. */
export function answerSegments(mix: AnswerMix): ShareSegment[] {
  return [
    { key: 'supporter', label: 'Supporters', value: mix.supporter, color: 'bg-success' },
    { key: 'undecided', label: 'Undecided', value: mix.undecided, color: 'bg-warning' },
    { key: 'non_supporter', label: 'Non-supporters', value: mix.non_supporter, color: 'bg-error' },
    { key: 'not_voting', label: 'Not voting', value: mix.not_voting, color: 'bg-base-content/30' },
    { key: 'already_voted', label: 'Already voted', value: mix.already_voted, color: 'bg-info' },
    { key: 'reminded', label: 'Reminded to vote', value: mix.reminded, color: 'bg-primary' },
    { key: 'no_answer', label: 'Nobody home', value: mix.no_answer, color: 'bg-base-300' },
  ];
}

/** The parts of a whole as one bar, with the name and the number of each part below it. */
@Component({
  selector: 'pc-share-bar',
  imports: [PcNumberPipe],
  host: { class: 'block' },
  template: `
    <!-- The words below say the same, so a screen reader does not read the bar. -->
    <div class="flex h-2.5 w-full overflow-hidden rounded-full bg-base-200" aria-hidden="true">
      @for (segment of segments(); track segment.key) {
        <div
          class="h-full"
          [class]="segment.color"
          [attr.data-mix]="segment.key"
          [style.width.%]="percent(segment.value)"
          [title]="segment.label"
        ></div>
      }
    </div>
    <div class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-base-content/70">
      @for (segment of segments(); track segment.key) {
        <span class="flex items-center gap-1">
          <span class="inline-block size-2 rounded-full" [class]="segment.color" aria-hidden="true"></span>
          {{ segment.label }} {{ segment.value | pcNumber }}
        </span>
      }
      <ng-content />
    </div>
  `,
})
export class ShareBar {
  public readonly segments = input.required<readonly ShareSegment[]>();
  /** The whole, when the parts do not add up to it. */
  public readonly total = input<number>();

  private readonly whole = computed(() => this.total() ?? this.segments().reduce((sum, part) => sum + part.value, 0));

  protected percent(value: number): number {
    return this.whole() > 0 ? Math.round((value / this.whole()) * 100) : 0;
  }
}
