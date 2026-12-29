import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { AudienceBar } from '../story/audience-bar';
import { ChatBand } from '../story/chat-band';
import { ClosingBand } from '../story/closing-band';
import { FeatureTiles } from '../story/feature-tiles';
import { FieldBand } from '../story/field-band';
import { NetworkHero } from '../story/network-hero';
import { HOME_STORY } from '../story/stories';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SiteIcon } from '../ui/site-icon';
import { FEATURE_GROUPS } from './feature-list';

/** All features: the main ones drawn large, then a link to the page of each. */
@Component({
  selector: 'pc-features-page',
  imports: [
    SiteHeader,
    SiteFooter,
    SiteIcon,
    RouterLink,
    AudienceBar,
    NetworkHero,
    FeatureTiles,
    ChatBand,
    FieldBand,
    ClosingBand,
  ],
  template: `
    <pc-site-header variant="solid" />
    <main>
      <pc-audience-bar />
      <pc-network-hero
        heading="What you can do with pplCRM"
        summary="Keep people, donations, volunteers, newsletters, casework and canvassing in one place."
      />
      <section class="story story-wrap px-6 py-20 md:py-28">
        <h2 class="sr-only">All features</h2>
        <div class="grid gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-4">
          @for (group of groups; track group.label) {
            <div class="border-t-4 pt-6" [class]="borders[$index]">
              <h3 class="text-[26px] font-bold leading-[1.1] tracking-[-0.03em]">{{ group.label }}</h3>
              <ul class="mt-5 flex flex-col gap-6">
                @for (feature of group.features; track feature.href) {
                  <li>
                    <a
                      [routerLink]="feature.href"
                      class="flex items-center gap-2 font-bold text-primary hover:underline"
                    >
                      <pc-site-icon class="flex-none" [name]="feature.icon" [size]="20" />{{ feature.title }}
                    </a>
                    <p class="mt-1.5 leading-normal">{{ feature.body }}</p>
                  </li>
                }
              </ul>
            </div>
          }
        </div>
      </section>
      <pc-feature-tiles [story]="tiles" [showAllLink]="false" />
      <pc-chat-band [story]="story.chat" />
      <pc-field-band [story]="story.field" />
      <pc-closing-band [story]="story.closing" />
    </main>
    <pc-site-footer />
  `,
})
export class FeaturesPage {
  protected readonly groups = FEATURE_GROUPS;
  protected readonly borders = ['border-mint', 'border-sky', 'border-primary', 'border-night'];
  protected readonly story = HOME_STORY;
  protected readonly tiles = { ...HOME_STORY.tiles, heading: 'Look after volunteers, donations and newsletters' };
}
