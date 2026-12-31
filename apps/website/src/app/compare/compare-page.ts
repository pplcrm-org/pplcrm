import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { ClosingBand } from '../story/closing-band';
import { NetworkHero } from '../story/network-hero';
import { HOME_STORY } from '../story/stories';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { COMPARISONS, VERIFIED_ON } from './compare-content';
import { COMPARE_GROUPS } from './compare-features';
import { COMPARE_PRICES_CHECKED_ON, OWN_FREE, TOOL_PRICES, allPriceRows, ownPriceNotes } from './compare-prices';
import { COMPARE_TOOLS } from './compare-tools';
import type { Support } from './compare-types';
import { SupportMark } from './support-mark';

const LEGEND: readonly Support[] = ['yes', 'partial', 'addon', 'integration', 'no', 'unlisted'];

/** The prices of every product, their features in tables of signs, and the way to the page that compares two of them in detail. */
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

  protected readonly ownFree = OWN_FREE;
  protected readonly toolsFree = COMPARE_TOOLS.map((tool) => ({ slug: tool.slug, free: TOOL_PRICES[tool.slug].free }));
  protected readonly priceRows = allPriceRows(COMPARE_TOOLS.map((tool) => tool.slug));
  protected readonly priceNotes = ownPriceNotes();
  protected readonly pricesCheckedOn = COMPARE_PRICES_CHECKED_ON;
}
