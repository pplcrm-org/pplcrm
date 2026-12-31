import { Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import type { RecordStory as Story } from './story-types';

/** Height of the drawing's viewBox. Its width is 100, so an x value is also a percentage. */
const DRAWING_HEIGHT = 92;
/** Where the six labels stand, clockwise from the top left. */
const PLACES = [
  { x: 26, y: 13 },
  { x: 74, y: 13 },
  { x: 84, y: 46 },
  { x: 74, y: 79 },
  { x: 26, y: 79 },
  { x: 16, y: 46 },
] as const;

/** One person's year: each time she takes part, the organization knows a little more about her. */
@Component({
  selector: 'pc-record-story',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    @let record = story();
    <section class="story story-wrap px-6 py-20 md:py-28">
      <h2 class="story-display max-w-[960px]">{{ record.heading }}</h2>
      <p class="mt-6 max-w-[640px] text-xl leading-relaxed text-base-content/80">{{ record.intro }}</p>
      <div class="mt-12 grid items-start gap-x-[72px] gap-y-10 md:grid-cols-[1fr_1.25fr]">
        <!-- The list beside it says the same in words. -->
        <div class="drawing md:sticky md:top-24" aria-hidden="true">
          <svg viewBox="0 0 100 92" class="absolute inset-0 h-full w-full">
            <path
              d="M26 13 8 25 18 46 6 66 26 79 49 88 74 79 94 64 82 46 95 22 74 13 51 4Z"
              fill="none"
              stroke="#b9d3e6"
              stroke-width=".35"
            />
            @for (label of labels(); track label.text) {
              <line x1="50" y1="46" [attr.x2]="label.x" [attr.y2]="label.y" stroke-width=".8" stroke="#18b892" />
            }
            <circle cx="50" cy="46" r="13.5" class="fill-night" />
            <circle cx="50" cy="46" r="15.4" fill="none" stroke-width=".8" class="stroke-mint" />
          </svg>
          <div
            class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center text-[clamp(14px,1.5vw,19px)] font-bold leading-[1.1] text-white"
          >
            {{ record.firstName }}<br />{{ record.lastName }}
          </div>
          @for (label of labels(); track label.text) {
            <span class="tie" [style.left.%]="label.x" [style.top.%]="label.top">{{ label.text }}</span>
          }
        </div>
        <ol class="border-t border-[#b9d3e6]">
          @for (step of record.steps; track step.when) {
            <li class="grid gap-x-6 gap-y-1 border-b border-[#b9d3e6] py-5 sm:grid-cols-[104px_1fr]">
              <span class="pt-0.5 font-semibold text-base-content/75">{{ step.when }}</span>
              <div>
                <h3 class="text-xl font-bold leading-snug tracking-[-0.02em]">{{ step.event }}</h3>
                <p class="mt-1 text-[17px] leading-normal">
                  {{ step.result }}
                  <a [routerLink]="step.link.path" class="font-semibold text-primary hover:underline">{{
                    step.link.label
                  }}</a>
                </p>
              </div>
            </li>
          }
        </ol>
        <a routerLink="/features" class="story-more text-[17px] text-primary md:col-start-2">Browse all features →</a>
      </div>
    </section>
  `,
  styles: `
    /* The labels sit on top of the drawing, at the ends of its lines. */
    .drawing {
      position: relative;
      aspect-ratio: 100 / 92;
    }
    @media (min-width: 768px) {
      .drawing {
        position: sticky;
      }
    }
    .tie {
      position: absolute;
      transform: translate(-50%, -50%);
      padding: 9px clamp(11px, 1.2vw, 17px);
      border-radius: 999px;
      background: var(--color-mint);
      font-size: clamp(0.875rem, 1.1vw, 1rem);
      font-weight: 600;
      white-space: nowrap;
    }
  `,
})
export class RecordStory {
  public readonly story = input.required<Story>();

  protected readonly labels = computed(() =>
    PLACES.map((place, index) => ({
      ...place,
      top: (place.y / DRAWING_HEIGHT) * 100,
      text: this.story().steps[index]?.label ?? '',
    })),
  );
}
