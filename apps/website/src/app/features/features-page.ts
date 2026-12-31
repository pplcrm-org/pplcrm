import { Component } from '@angular/core';

import { AudienceBar } from '../story/audience-bar';
import { ChatBand } from '../story/chat-band';
import { ClosingBand } from '../story/closing-band';
import { FeatureIndex } from '../story/feature-index';
import { FeatureTiles } from '../story/feature-tiles';
import { FieldBand } from '../story/field-band';
import { NetworkHero } from '../story/network-hero';
import { HOME_STORY } from '../story/stories';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { FEATURE_TILES } from './feature-tiles-content';

/** All features: the main ones drawn large, then a link to the page of each. */
@Component({
  selector: 'pc-features-page',
  imports: [
    SiteHeader,
    SiteFooter,
    FeatureIndex,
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
      <pc-feature-index />
      <pc-feature-tiles [story]="tiles" [showAllLink]="false" />
      <pc-chat-band [story]="story.chat" />
      <pc-field-band [story]="story.field" />
      <pc-closing-band [story]="story.closing" [showWalkthrough]="true" />
    </main>
    <pc-site-footer />
  `,
})
export class FeaturesPage {
  protected readonly story = HOME_STORY;
  protected readonly tiles = FEATURE_TILES;
}
