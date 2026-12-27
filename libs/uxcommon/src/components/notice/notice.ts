import { Component, computed, input, signal } from '@angular/core';
import { Icon } from '@icons/icon';
import type { PcIconNameType } from '@icons/icons.index';

export type NoticeTone = 'info' | 'success' | 'warning' | 'error';

const LOOK: Record<NoticeTone, { box: string; icon: string; iconName: PcIconNameType }> = {
  info: { box: 'border-info/30 bg-info/10', icon: 'text-info', iconName: 'information-circle' },
  success: { box: 'border-success/30 bg-success/10', icon: 'text-success', iconName: 'check-circle' },
  warning: { box: 'border-warning/30 bg-warning/10', icon: 'text-warning', iconName: 'exclamation-triangle' },
  error: { box: 'border-error/30 bg-error/10', icon: 'text-error', iconName: 'exclamation-circle' },
};

/**
 * The one notice box: a short message that stays on the page beside the thing it is about.
 * A failed load is `pc-load-failed`, an empty list is `pc-empty-state`, and the result of an action is
 * a toast. Put at most one button or link in `[pcNoticeAction]`.
 */
@Component({
  selector: 'pc-notice',
  imports: [Icon],
  host: { class: 'block' },
  template: `
    <div
      class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3 text-xs leading-relaxed text-base-content"
      [class]="look().box"
      [attr.role]="tone() === 'error' ? 'alert' : null"
    >
      @if (foldOnPhone()) {
        <button
          type="button"
          class="-my-3 flex min-h-12 w-full cursor-pointer items-center gap-3 text-left font-medium md:hidden"
          [attr.aria-expanded]="unfolded()"
          (click)="unfolded.set(!unfolded())"
        >
          <span class="min-w-0 flex-1">{{ heading() }}</span>
          <pc-icon [name]="unfolded() ? 'chevron-up' : 'chevron-down'" [size]="4" class="text-base-content/60" />
        </button>
      }
      <div
        class="flex min-w-0 flex-1 basis-60 items-start gap-2.5"
        [class.max-md:hidden]="foldOnPhone() && !unfolded()"
      >
        <pc-icon
          [name]="icon() ?? look().iconName"
          [size]="4"
          class="mt-px shrink-0"
          [class]="look().icon"
          [class.max-md:hidden]="foldOnPhone()"
        />
        <div class="min-w-0">
          @if (heading(); as text) {
            <p class="font-semibold" [class.max-md:hidden]="foldOnPhone()">{{ text }}</p>
          }
          <ng-content />
        </div>
      </div>
      <div class="contents" [class.max-md:hidden]="foldOnPhone() && !unfolded()">
        <ng-content select="[pcNoticeAction]" />
      </div>
    </div>
  `,
})
export class Notice {
  public readonly tone = input<NoticeTone>('info');
  public readonly heading = input<string>();
  /** Only when another icon says more than the one of the tone. */
  public readonly icon = input<PcIconNameType>();

  /** On a phone, only the heading until it is tapped. For a long notice that is not urgent; needs a `heading`. */
  public readonly foldOnPhone = input(false);

  protected readonly unfolded = signal(false);
  protected readonly look = computed(() => LOOK[this.tone()]);
}
