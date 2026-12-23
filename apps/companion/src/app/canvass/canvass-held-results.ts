import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { CanvassStore } from './canvass-store';

/**
 * The results that did not reach pplCRM, with the reason for each, to send again or discard. On the Me
 * tab, and on the screens a volunteer sees when no turf is open and there are no tabs.
 */
@Component({
  selector: 'pc-canvass-held-results',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="rounded-lg border border-error/40 bg-error/5 p-3 text-left">
      <p class="text-xs font-medium text-error">{{ heading() }}</p>
      <ul class="mt-2 flex flex-col gap-2">
        @for (held of store.blocked(); track held.entry.op.op_id) {
          <li class="flex flex-col gap-1 border-t border-base-300 pt-2 first:border-0 first:pt-0">
            <span class="text-xs font-medium">{{ held.entry.label }}</span>
            <span class="text-xs text-base-content/70">{{ held.reason }}</span>
            <button
              type="button"
              class="btn btn-ghost btn-xs self-start"
              (click)="store.discardBlocked(held.entry.op.op_id)"
            >
              Discard this one
            </button>
          </li>
        }
      </ul>
      @if (retryableCount() > 0) {
        <button type="button" class="btn btn-outline btn-error btn-sm mt-3 w-full" (click)="retryBlocked()">
          Try {{ retryableCount() === 1 ? 'it' : 'them' }} again ({{ retryableCount() }})
        </button>
      }
    </div>
  `,
})
export class CanvassHeldResults {
  public readonly heading = input.required<string>();

  protected readonly store = inject(CanvassStore);
  /** Held results that a re-send could still fix; the rest can only be read and discarded. */
  protected readonly retryableCount = computed(() => this.store.blocked().filter((b) => b.retryable).length);

  protected retryBlocked(): void {
    void this.store.retryBlocked();
  }
}
