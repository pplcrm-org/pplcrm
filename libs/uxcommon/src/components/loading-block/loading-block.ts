import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type LoadingBlockShape = 'rows' | 'form' | 'page';

/**
 * Stands where content will appear while it is read for the first time: grey shapes in the layout
 * that is coming, and one word for a screen reader.
 *
 * - `rows`: a list, a table or a short card (the default)
 * - `form`: labelled fields
 * - `page`: a heading panel, a large area and a side panel
 *
 * It becomes visible 300 ms after it is placed, so a fast answer never shows it. Show it with
 * "not loaded yet". Where only a loading gate's `visible` is at hand, set `gated`: the gate has
 * already waited. For a button that is busy use a small spinner in the button, and for work with a
 * known total `pc-progress-bar`.
 */
@Component({
  selector: 'pc-loading-block',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block', '[class.pc-appear-late]': '!gated()', role: 'status' },
  template: `
    <span class="sr-only">{{ label() }}</span>
    <div aria-hidden="true">
      @switch (shape()) {
        @case ('rows') {
          <div class="flex flex-col gap-3">
            @for (line of lines(); track line) {
              <div class="skeleton h-6 w-full"></div>
            }
          </div>
        }
        @case ('form') {
          <div class="pc-panel grid grid-cols-1 gap-5 p-5 sm:grid-cols-2">
            @for (line of lines(); track line) {
              <div class="flex flex-col gap-2">
                <div class="skeleton h-3 w-24"></div>
                <div class="skeleton h-9 w-full"></div>
              </div>
            }
          </div>
        }
        @case ('page') {
          <div class="flex flex-col gap-4">
            <div class="skeleton h-28 w-full rounded-xl"></div>
            <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div class="skeleton h-72 w-full rounded-xl lg:col-span-2"></div>
              <div class="skeleton h-72 w-full rounded-xl"></div>
            </div>
          </div>
        }
      }
    </div>
  `,
})
export class LoadingBlock {
  public readonly shape = input<LoadingBlockShape>('rows');
  /** What is being read, for a screen reader: "Loading the turf". */
  public readonly label = input('Loading');
  /** Shown by a loading gate, which has already waited, so it must not wait again. */
  public readonly gated = input(false);
  /** Rows, or fields of a form. */
  public readonly count = input(4);

  protected readonly lines = computed(() => Array.from({ length: this.count() }, (_, i) => i));
}
