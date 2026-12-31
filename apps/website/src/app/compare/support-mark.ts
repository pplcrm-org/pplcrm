import { Component, computed, input } from '@angular/core';

import type { Support } from './compare-types';

interface Mark {
  readonly word: string;
  /** The line drawn inside the circle, on a 24 by 24 grid. */
  readonly path: string;
  readonly color: string;
  /** Set for an answer that must stand out: the circle is filled, and the sign inside has its own color. */
  readonly filled?: { readonly circle: string; readonly sign: string };
}

/** The word, sign and color of each answer. */
export const SUPPORT_MARKS: Readonly<Record<Support, Mark>> = {
  yes: { word: 'Yes', path: 'M7.5 12.5l3 3 6-7', color: 'text-secondary' },
  partial: {
    word: 'Partly',
    path: 'M8 12h8',
    color: 'text-[var(--color-warning-text)]',
    filled: { circle: 'fill-warning stroke-warning', sign: 'stroke-warning-content' },
  },
  addon: { word: 'Sold separately', path: 'M8 12h8M12 8v8', color: 'text-primary' },
  integration: { word: 'Through another company', path: 'M9 15l6-6M10 9h5v5', color: 'text-primary' },
  no: {
    word: 'No',
    path: 'M9 9l6 6M15 9l-6 6',
    color: 'text-error',
    filled: { circle: 'fill-error stroke-error', sign: 'stroke-error-content' },
  },
  unlisted: {
    word: 'Not found',
    path: 'M9.6 9.6a2.4 2.4 0 1 1 3.4 2.2c-.7.3-1 .8-1 1.5M12 16.2v.1',
    color: 'text-base-content/70',
  },
};

/** One answer in a comparison table. `compact` hides the word from sight, for a table of signs. */
@Component({
  selector: 'pc-support-mark',
  host: { class: 'inline-flex' },
  template: `
    <span class="inline-flex items-center gap-2 font-bold" [class]="mark().color">
      <svg
        viewBox="0 0 24 24"
        width="22"
        height="22"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class="shrink-0"
      >
        <circle cx="12" cy="12" r="9.5" [class]="mark().filled?.circle" />
        <path [attr.d]="mark().path" [class]="mark().filled?.sign" />
      </svg>
      <span [class.sr-only]="compact()">{{ mark().word }}</span>
    </span>
  `,
})
export class SupportMark {
  public readonly support = input.required<Support>();
  public readonly compact = input(false);

  protected readonly mark = computed(() => SUPPORT_MARKS[this.support()]);
}
