import { Component, input } from '@angular/core';

import { Icon } from '@icons/icon';
import type { PcIconNameType } from '@icons/icons.index';

const TONES = {
  primary: 'bg-primary/10 text-primary',
  neutral: 'bg-base-200 text-base-content/70',
  success: 'bg-success/15 text-success',
  warning: 'bg-warning/15 text-warning',
} as const;

/** The frame of every full screen that stands before or after the work: joining, signing in, a link that does not open. */
@Component({
  selector: 'pc-gate-screen',
  imports: [Icon],
  host: { class: 'block' },
  template: `
    <div class="mx-auto flex min-h-screen max-w-md flex-col p-6">
      <div class="flex flex-1 flex-col justify-center gap-5">
        <header class="flex flex-col items-center gap-2 text-center">
          <span class="mb-1 flex h-16 w-16 items-center justify-center rounded-2xl" [class]="tones[tone()]">
            <pc-icon [name]="icon()" [size]="8" />
          </span>
          @if (eyebrow()) {
            <p class="pc-eyebrow">{{ eyebrow() }}</p>
          }
          <h1 class="text-xl font-semibold">{{ heading() }}</h1>
          <ng-content select="[pcGateText]" />
        </header>
        <ng-content />
      </div>
      <p class="pt-6 text-center text-xs text-base-content/60">Powered by pplCRM</p>
    </div>
  `,
})
export class GateScreen {
  public readonly icon = input.required<PcIconNameType>();
  public readonly heading = input.required<string>();
  /** Whose screen this is: the organization or the campaign. */
  public readonly eyebrow = input<string | null | undefined>(null);
  public readonly tone = input<keyof typeof TONES>('primary');

  protected readonly tones = TONES;
}
