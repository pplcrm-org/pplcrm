import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { ClosingBand } from '../story/closing-band';
import { NetworkHero } from '../story/network-hero';
import { HOME_STORY } from '../story/stories';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { COMPARISONS, VERIFIED_ON } from './compare-content';
import { COMPARE_GROUPS } from './compare-features';
import { COMPARE_TOOLS } from './compare-tools';
import type { Support } from './compare-types';
import { SupportMark } from './support-mark';

const LEGEND: readonly Support[] = ['yes', 'partial', 'addon', 'integration', 'no', 'unlisted'];

/** Every product in one table of signs, and the way to the page that compares two of them in detail. */
@Component({
  selector: 'pc-compare-page',
  imports: [SiteHeader, SiteFooter, RouterLink, NetworkHero, ClosingBand, SupportMark],
  templateUrl: './compare-page.html',
})
export class ComparePage {
  protected readonly tools = COMPARE_TOOLS;
  protected readonly verifiedOn = VERIFIED_ON;
  protected readonly closing = HOME_STORY.closing;

  protected readonly groups = COMPARE_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    rows: group.features.map((feature) => ({
      key: feature.key,
      label: feature.label,
      own: feature.own.support,
      others: COMPARE_TOOLS.map((tool) => ({
        slug: tool.slug,
        support: COMPARISONS[tool.slug].answers[feature.key].support,
      })),
    })),
  }));

  protected readonly legend = LEGEND;
}
