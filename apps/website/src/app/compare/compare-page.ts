import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { COMPARISONS, MOVING_FROM, VERIFIED_ON } from './compare-content';
import { AudienceBar } from '../story/audience-bar';
import { ClosingBand } from '../story/closing-band';
import { NetworkHero } from '../story/network-hero';
import { HOME_STORY } from '../story/stories';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';

@Component({
  selector: 'pc-compare-page',
  imports: [SiteHeader, SiteFooter, RouterLink, AudienceBar, NetworkHero, ClosingBand],
  templateUrl: './compare-page.html',
})
export class ComparePage {
  protected readonly rows = COMPARISONS;
  protected readonly verifiedOn = VERIFIED_ON;
  protected readonly movingFrom = MOVING_FROM;
  protected readonly closing = HOME_STORY.closing;
}
