import { Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { FEATURE_GROUPS } from '../features/feature-list';
import { SiteIcon } from '../ui/site-icon';
import type { FeaturesStory } from './story-types';

const BORDERS = ['border-mint', 'border-sky', 'border-primary', 'border-night'] as const;
/** Written out in full so that Tailwind finds them. */
const COLUMNS: Readonly<Record<number, string>> = {
  1: '',
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-2 lg:grid-cols-3',
  4: 'sm:grid-cols-2 lg:grid-cols-4',
};

/** Every feature page with the plan it needs. A page for one organization puts its own groups first. */
@Component({
  selector: 'pc-feature-index',
  imports: [RouterLink, SiteIcon],
  host: { class: 'block' },
  template: `
    <section class="story story-wrap px-6 py-20 md:py-28">
      @if (story(); as text) {
        <h2 class="story-display story-display-sm max-w-[960px]">{{ text.heading }}</h2>
        <p class="mb-12 mt-6 max-w-[680px] text-xl leading-relaxed text-base-content/80">{{ text.intro }}</p>
      } @else {
        <h2 class="sr-only">All features</h2>
      }
      <div class="grid gap-x-8 gap-y-12" [class]="columns()">
        @for (group of groups(); track group.label) {
          <div class="border-t-4 pt-6" [class]="borders[$index]">
            <h3 class="text-[26px] font-bold leading-[1.1] tracking-[-0.03em]">{{ group.label }}</h3>
            <ul class="mt-5 flex flex-col gap-6">
              @for (feature of group.features; track feature.href) {
                <li>
                  <a [routerLink]="feature.href" class="flex items-center gap-2 font-bold text-primary hover:underline">
                    <pc-site-icon class="flex-none" [name]="feature.icon" [size]="20" />{{ feature.title }}
                  </a>
                  <p class="mt-1.5 leading-normal">{{ feature.body }}</p>
                  <p class="mt-1.5 text-[15px] font-semibold text-base-content/75" data-plan>{{ feature.plan }}</p>
                </li>
              }
            </ul>
          </div>
        }
      </div>
      @if (story(); as text) {
        <p class="mt-10 max-w-[900px] text-[17px] leading-normal">
          {{ text.more }}
          <a routerLink="/features" class="story-more text-primary">Browse all features →</a>
        </p>
      }
    </section>
  `,
})
export class FeatureIndex {
  /** Without it, every feature is listed under a heading for screen readers only: the Features page. */
  public readonly story = input<FeaturesStory>();

  protected readonly borders = BORDERS;
  protected readonly groups = computed(() => {
    const story = this.story();
    if (!story) return FEATURE_GROUPS.map(({ label, features }) => ({ label, features: [...features] }));
    return story.groups.flatMap((label) => {
      const group = FEATURE_GROUPS.find((candidate) => candidate.label === label);
      const features = (group?.features ?? []).filter((feature) => !story.without.includes(feature.href));
      return features.length > 0 ? [{ label, features }] : [];
    });
  });
  protected readonly columns = computed(() => COLUMNS[this.groups().length] ?? '');
}
