import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CAMPAIGN_ADDON } from '@common';

import { CurrencyService } from '../ui/currency.service';
import type { FieldStory } from './story-types';

/** Canvassing without a connection, drawn as a street map with a walking route. */
@Component({
  selector: 'pc-field-band',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    <section class="story bg-night text-white">
      <div class="story-wrap grid items-center gap-14 px-6 py-20 md:grid-cols-[1fr_1.5fr] md:py-[120px]">
        <div>
          <h2 class="story-display">{{ story().heading }}</h2>
          <p class="mt-7 max-w-[400px] text-xl leading-normal text-white/85">{{ story().body }}</p>
          <p class="mt-4 max-w-[400px] leading-normal text-white/85">
            Canvassing is part of the {{ addonName }}: {{ addonPrice() }} a month on top of a paid plan.
          </p>
          <a routerLink="/canvassing" class="story-more mt-5 text-[17px] text-mint">See canvassing →</a>
        </div>
        <div class="map relative pb-24 lg:pb-12">
          <svg
            viewBox="0 0 720 520"
            role="img"
            aria-label="Street map with a canvassing route going up one side of the street and back down the other"
            class="block w-full rounded-[28px] bg-[#173a5b]"
          >
            <g stroke="#2a5478" stroke-width="26" stroke-dasharray="28 12" fill="none">
              <path d="M20 72H720M20 164H720M20 406H720M20 498H720" />
              <path d="M20 240H720M700 340H0" />
            </g>
            <g class="stroke-mint" stroke-width="26" stroke-dasharray="28 12" fill="none">
              <path d="M20 240H648M660 340H420" />
            </g>
            <path
              d="M0 118H720M0 290H720M0 452H720M200 0V520M560 0V520"
              stroke="#0e2942"
              stroke-width="48"
              fill="none"
            />
            <path
              class="route"
              d="M20 279H672Q690 279 690 290T672 301H400"
              pathLength="1"
              stroke="#fff"
              stroke-width="5"
              stroke-linecap="round"
              fill="none"
            />
            <circle cx="400" cy="301" r="22" class="fill-mint" opacity=".3" />
            <circle cx="400" cy="301" r="11" class="fill-mint" stroke="#fff" stroke-width="4" />
          </svg>
          <div
            class="absolute bottom-0 left-[6%] flex w-[min(290px,80%)] flex-col gap-3 rounded-3xl bg-white p-5 text-night shadow-[0_20px_50px_rgba(0,0,0,.35)]"
          >
            <span class="text-sm font-semibold text-base-content/75">No signal · 14 visits saved</span>
            <strong class="text-[21px] tracking-tight">174 Cooper Street</strong>
            <div class="flex gap-2 text-sm font-semibold">
              <span class="rounded-[10px] bg-mint px-3 py-2.5">{{ story().answer }}</span>
              <span class="rounded-[10px] bg-[#e3eef6] px-3 py-2.5">Not home</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  `,
  styles: `
    /* The route draws itself as the map scrolls into view. Without support for that, or with
       reduced motion, the finished route is shown. */
    .map {
      view-timeline-name: --map;
    }
    @media (prefers-reduced-motion: no-preference) {
      @supports (animation-timeline: view()) {
        .route {
          stroke-dasharray: 1;
          animation: walk linear both;
          animation-timeline: --map;
          animation-range: entry 50% cover 60%;
        }
      }
    }
    @keyframes walk {
      from {
        stroke-dashoffset: 1;
      }
      to {
        stroke-dashoffset: 0;
      }
    }
  `,
})
export class FieldBand {
  public readonly story = input.required<FieldStory>();

  private readonly currency = inject(CurrencyService);
  protected readonly addonName = CAMPAIGN_ADDON.name;
  protected readonly addonPrice = computed(() => this.currency.format(CAMPAIGN_ADDON.monthlyPrice));
}
