import { Component, input, output } from '@angular/core';
import { Icon } from '@icons/icon';

/**
 * The one "couldn't load" idiom: says what could not be loaded and offers Try again.
 * Show it instead of an empty state whenever a load failed and there is nothing on screen
 * to keep (`gate.failed() && rows().length === 0`). `compact` is for a panel, a tab or a
 * table cell; the default is for a whole page.
 */
@Component({
  selector: 'pc-load-failed',
  imports: [Icon],
  template: `
    <div
      role="alert"
      class="flex items-center text-center"
      [class]="compact() ? 'flex-wrap justify-center gap-x-3 gap-y-2 px-4 py-4' : 'flex-col gap-3 px-4 py-16'"
    >
      <pc-icon name="exclamation-triangle" [size]="compact() ? 4 : 8" class="shrink-0 text-warning" />
      <span [class]="compact() ? 'text-xs' : 'text-base font-medium'">{{ message() }}</span>
      @if (reason(); as why) {
        <span class="text-xs text-base-content/70">{{ why }}</span>
      }
      <button
        type="button"
        class="btn btn-outline btn-primary"
        [class]="compact() ? 'btn-xs' : 'btn-sm'"
        [disabled]="busy()"
        (click)="retry.emit()"
      >
        Try again
      </button>
    </div>
  `,
})
export class LoadFailed {
  /** A whole sentence: "We couldn’t load your tasks." */
  public readonly message = input.required<string>();
  /** Why, in the server's own words, when it refused: pass `gate.failedReason()`. */
  public readonly reason = input<string | null>(null);
  public readonly compact = input<boolean>(false);
  /** True while the retry is running. */
  public readonly busy = input<boolean>(false);
  public readonly retry = output<void>();
}
