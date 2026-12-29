import { Component, computed, input } from '@angular/core';

import { chipClass } from './chip-class';
import type { DeviceArt } from './feature-types';
import { PageArtView } from './page-art';

/** A phone or a tablet with one screen drawn on it. */
@Component({
  selector: 'pc-device-art',
  imports: [PageArtView],
  host: { class: 'block' },
  template: `
    @let shown = art();
    <figure>
      <div
        class="mx-auto max-w-full bg-navy p-2.5 shadow-[0_24px_70px_rgba(15,23,42,.28)]"
        [class]="tablet() ? 'w-[440px] rounded-[30px]' : 'w-[284px] rounded-[42px]'"
      >
        <div
          class="relative flex flex-col overflow-hidden bg-base-200"
          [class]="tablet() ? 'min-h-[420px] rounded-[22px]' : 'min-h-[520px] rounded-[34px]'"
        >
          @if (!tablet()) {
            <span class="absolute left-1/2 top-2.5 h-5 w-20 -translate-x-1/2 rounded-full bg-navy"></span>
          }
          @switch (shown.kind) {
            @case ('page') {
              <div class="flex-1 bg-base-100 px-5 pb-6 pt-11">
                <pc-page-art [page]="shown.page" />
              </div>
            }
            @case ('list') {
              <div class="bg-base-100 px-5 pb-3 pt-10">
                <div class="text-[10px] font-semibold uppercase tracking-[0.08em] text-primary">
                  {{ shown.context }}
                </div>
                <div class="mt-0.5 text-[19px] font-bold leading-tight tracking-[-0.01em]">{{ shown.place }}</div>
                <div class="mt-1 text-[11.5px] text-base-content/70">{{ shown.meta }}</div>
                @if (shown.search; as search) {
                  <div class="mt-3 rounded-md border border-line px-2.5 py-2 text-[12px] text-base-content/70">
                    {{ search }}
                  </div>
                }
              </div>
              <div class="flex flex-1 flex-col gap-1.5 px-3 py-3">
                @for (row of shown.rows; track row.title) {
                  <div
                    class="flex items-center justify-between gap-2 rounded-[10px] border border-line bg-base-100 px-3 py-2.5"
                  >
                    <div class="min-w-0">
                      <div class="text-[12.5px] font-semibold">{{ row.title }}</div>
                      <div class="text-[10.5px] text-base-content/70">{{ row.sub }}</div>
                    </div>
                    <span class="flex-none" [class]="chip(row.tone)">{{ row.chip }}</span>
                  </div>
                }
                @if (shown.action; as action) {
                  <div
                    class="mt-auto rounded-md bg-primary px-3 py-2.5 text-center text-[12.5px] font-semibold text-primary-content"
                  >
                    {{ action }}
                  </div>
                }
              </div>
            }
            @case ('message') {
              <div class="border-b border-line bg-base-100 px-5 pb-3 pt-11">
                <div class="text-[11.5px] text-base-content/70">{{ shown.from }}</div>
                <div class="mt-0.5 text-[16px] font-bold leading-tight tracking-[-0.01em]">{{ shown.subject }}</div>
              </div>
              <div class="flex-1 bg-base-100 px-5 py-4">
                @for (paragraph of shown.paragraphs; track $index) {
                  <p class="mb-3 text-[12.5px] leading-relaxed">{{ paragraph }}</p>
                }
                <span
                  class="mt-1 inline-block rounded-md bg-primary px-4 py-2 text-[12.5px] font-semibold text-primary-content"
                  >{{ shown.button }}</span
                >
              </div>
            }
          }
        </div>
      </div>
      <figcaption class="mt-4 text-center text-[12.5px] text-base-content/70">
        Illustration with made-up people and dates.
      </figcaption>
    </figure>
  `,
})
export class DeviceArtView {
  public readonly art = input.required<DeviceArt>();

  protected readonly tablet = computed(() => this.art().device === 'tablet');
  protected readonly chip = chipClass;
}
