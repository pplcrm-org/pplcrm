import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { Icon } from '@icons/icon';

/** Shown when the server could not say whether a link works: no connection, or a fault on its side. */
@Component({
  selector: 'pc-link-unreachable',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <div class="flex flex-1 flex-col items-center justify-center gap-3 text-center">
      <pc-icon name="exclamation-triangle" [size]="8" class="text-warning"></pc-icon>
      <h1 class="text-lg font-semibold">We couldn’t open this page</h1>
      <p class="text-base-content/70">
        This is a connection or server problem. Your link may still work. Check your connection and try again.
        @if (retriesByItself()) {
          This page also tries again by itself.
        }
      </p>
      <button type="button" class="btn btn-primary min-h-11" [disabled]="busy()" (click)="retry.emit()">
        {{ busy() ? 'Trying…' : 'Try again' }}
      </button>
    </div>
  `,
})
export class LinkUnreachable {
  public readonly busy = input(false);
  /** Says that the reader does not have to press the button. */
  public readonly retriesByItself = input(false);
  public readonly retry = output<void>();
}
