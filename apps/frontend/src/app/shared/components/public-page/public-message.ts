import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Icon } from '@icons/icon';

import { PublicOrgHeader } from '../public-org-header/public-org-header';

/**
 * What happened, and what the reader can do now: after an answer was sent, for a wrong link, for a page
 * that is closed and for one that did not load. The explanation is projected.
 */
@Component({
  selector: 'pc-public-message',
  imports: [Icon, PublicOrgHeader],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="pc-panel p-8" [attr.role]="outcome() === 'failed' ? 'alert' : null">
      @if (orgName()) {
        <pc-public-org-header class="mb-6 block" [name]="orgName()" />
      }
      @if (outcome() === 'done') {
        <div class="mb-4 flex size-12 items-center justify-center rounded-full bg-success/10 text-success">
          <pc-icon name="check-circle" [size]="7" />
        </div>
      }
      <h1 class="text-xl font-bold">{{ heading() }}</h1>
      <div class="mt-2 flex flex-col gap-2 text-sm leading-relaxed text-base-content/75"><ng-content /></div>
      @if (canRetry()) {
        <button type="button" class="btn btn-primary mt-6 min-h-11 w-full" [disabled]="busy()" (click)="retry.emit()">
          Try again
        </button>
      }
    </section>
  `,
})
export class PublicMessage {
  public readonly heading = input.required<string>();
  /** Leave it out while the organization is not known. */
  public readonly orgName = input('');
  /** Leave it out for plain information, such as a page that is closed. */
  public readonly outcome = input<'done' | 'failed'>();
  /** Shows a "Try again" button, which emits `retry`. */
  public readonly canRetry = input(false);
  /** True while the retry is running. */
  public readonly busy = input(false);
  public readonly retry = output<void>();
}
