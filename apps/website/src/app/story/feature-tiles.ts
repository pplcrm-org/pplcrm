import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { StoryArt } from './story-art';
import type { TilesStory, Tone } from './story-types';

const TILE_COLORS: Readonly<Record<Tone, string>> = {
  night: 'bg-night text-white',
  mint: 'bg-mint',
  mist: 'bg-mist',
};
/** Labels and links on each color, dark or light enough to read on it. */
const LINK_COLORS: Readonly<Record<Tone, string>> = { night: 'text-mint', mint: 'text-night', mist: 'text-primary' };

/** Three tools as large colored tiles: one across the page and two below it. */
@Component({
  selector: 'pc-feature-tiles',
  imports: [RouterLink, StoryArt],
  host: { class: 'block' },
  template: `
    <section class="story story-wrap px-6 pb-20 pt-20 md:pb-[104px] md:pt-[120px]">
      <h2 class="story-display max-w-[980px]">{{ story().heading }}</h2>
      <div class="mt-12 grid gap-5 md:grid-cols-2">
        @for (tile of story().tiles; track tile.label) {
          <article
            class="story-tile"
            [class]="
              tileColors[tile.tone] +
              ($first
                ? ' grid items-center gap-x-16 gap-y-10 md:col-span-2 md:grid-cols-2'
                : ' flex flex-col justify-between gap-9')
            "
          >
            <div class="flex flex-col items-start gap-4.5">
              <strong class="text-lg" [class]="linkColors[tile.tone]">{{ tile.label }}</strong>
              <h3 class="story-tile-title">{{ tile.heading }}</h3>
              <p class="max-w-[440px] text-lg leading-normal">{{ tile.body }}</p>
              <a [routerLink]="tile.link.path" class="story-more text-[17px]" [class]="linkColors[tile.tone]"
                >{{ tile.link.label }} →</a
              >
            </div>
            <pc-story-art [art]="tile.art" />
          </article>
        }
      </div>
      <p class="mt-6 max-w-[900px] leading-normal text-base-content/75">
        {{ story().planNote }}
        @if (showAllLink()) {
          <a routerLink="/features" class="font-semibold text-primary hover:underline">Browse all features →</a>
        }
      </p>
    </section>
  `,
})
export class FeatureTiles {
  public readonly story = input.required<TilesStory>();
  public readonly showAllLink = input(true);

  protected readonly tileColors = TILE_COLORS;
  protected readonly linkColors = LINK_COLORS;
}
