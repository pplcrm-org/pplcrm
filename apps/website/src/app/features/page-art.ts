import { Component, input } from '@angular/core';

import type { PageArt } from './feature-types';

/** A drawing of a public page: a sign-up form, a registration page or a donation page. */
@Component({
  selector: 'pc-page-art',
  host: { class: 'block' },
  template: `
    @let shown = page();
    <div class="text-[10px] font-semibold uppercase tracking-[0.08em] text-primary">{{ shown.organization }}</div>
    <div class="mt-1 text-[17px] font-bold leading-tight tracking-[-0.01em]">{{ shown.heading }}</div>
    <p class="mt-1.5 text-[12px] leading-relaxed text-base-content/70">{{ shown.text }}</p>
    <div class="mt-3 flex flex-col gap-2.5">
      @for (field of shown.fields; track field.label) {
        <div>
          <div class="text-[10.5px] font-semibold text-base-content/75">{{ field.label }}</div>
          <div class="mt-1 min-h-8 rounded-md border border-line bg-base-100 px-2.5 py-1.5 text-[12px]">
            {{ field.value }}
          </div>
        </div>
      }
    </div>
    <div class="mt-3.5 rounded-md bg-primary px-3 py-2 text-center text-[12.5px] font-semibold text-primary-content">
      {{ shown.button }}
    </div>
  `,
})
export class PageArtView {
  public readonly page = input.required<PageArt>();
}
