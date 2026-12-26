import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** From this share of a limit the bar turns amber; at the limit itself it turns red. */
const NEAR_LIMIT = 0.9;

/**
 * How much of a known total is done: doors tried of the doors in a turf, rows read of the rows in
 * a file, storage used of the storage allowed.
 *
 * Always write the figures beside it ("12 of 40 doors"): the bar alone is only an estimate by eye.
 * Do not use it without a total. For content that is being read use `pc-loading-block`, for a busy
 * button a small spinner in the button.
 */
@Component({
  selector: 'pc-progress-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block w-full' },
  template: `
    <progress
      class="progress block h-2 w-full"
      [class]="toneClass()"
      [value]="shown()"
      [max]="total()"
      [attr.aria-label]="label()"
      [attr.aria-valuetext]="valueText() ?? null"
    ></progress>
  `,
})
export class ProgressBar {
  public readonly value = input.required<number>();
  public readonly max = input.required<number>();
  /** What is counted, for a screen reader: "Doors attempted". */
  public readonly label = input.required<string>();
  /** The figures in words, for a screen reader: "12 of 40 doors". Without it a percentage is read out. */
  public readonly valueText = input<string>();
  /** The total is a limit that should not be reached, so the bar warns as it gets close. */
  public readonly limit = input(false);

  /** A total of nothing has nothing done; the browser would otherwise read a total of 0 as 1. */
  protected readonly total = computed(() => Math.max(1, this.max()));
  protected readonly shown = computed(() => (this.max() > 0 ? Math.min(Math.max(0, this.value()), this.max()) : 0));

  protected readonly toneClass = computed(() => {
    const share = this.max() > 0 ? this.value() / this.max() : 0;
    if (!this.limit() || share < NEAR_LIMIT) return 'progress-primary';
    return share >= 1 ? 'progress-error' : 'progress-warning';
  });
}
