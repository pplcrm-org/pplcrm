import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { ClosingBand } from '../story/closing-band';
import { NetworkHero } from '../story/network-hero';
import { HOME_STORY } from '../story/stories';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { COMPARISONS, VERIFIED_ON, ownPlanLabel } from './compare-content';
import { COMPARE_GROUPS } from './compare-features';
import { TOOL_PRICES, ownPriceNotes, priceRows } from './compare-prices';
import { COMPARE_TOOLS, compareToolBySlug } from './compare-tools';
import type { OwnAnswer } from './compare-types';
import { SupportMark } from './support-mark';
import { PRICES_CHECKED_ON } from './vendor-prices';

/** pplCRM beside one other product, feature by feature. The route names the product in `data.tool`. */
@Component({
  selector: 'pc-compare-tool-page',
  imports: [SiteHeader, SiteFooter, RouterLink, NetworkHero, ClosingBand, SupportMark],
  templateUrl: './compare-tool-page.html',
})
export class CompareToolPage {
  protected readonly tool = compareToolBySlug(String(inject(ActivatedRoute).snapshot.data['tool'] ?? ''));
  protected readonly tools = COMPARE_TOOLS;
  protected readonly comparison = COMPARISONS[this.tool.slug];
  protected readonly verifiedOn = this.comparison.verifiedOn ?? VERIFIED_ON;
  protected readonly priceRows = priceRows(this.tool.slug);
  protected readonly priceNotes = [...TOOL_PRICES[this.tool.slug].notes, ...ownPriceNotes()];
  protected readonly priceSources = TOOL_PRICES[this.tool.slug].sources;
  protected readonly pricesCheckedOn = PRICES_CHECKED_ON[this.tool.slug];
  protected readonly closing = HOME_STORY.closing;

  protected readonly onlyDifferences = signal(false);

  private readonly allGroups = COMPARE_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    rows: group.features.map((feature) => {
      const own: OwnAnswer = feature.own;
      return {
        key: feature.key,
        label: feature.label,
        own,
        ownPlan: ownPlanLabel(own),
        other: this.comparison.answers[feature.key],
      };
    }),
  }));

  protected readonly differenceCount = this.allGroups
    .flatMap((group) => group.rows)
    .filter((row) => row.own.support !== row.other.support).length;

  protected readonly groups = computed(() =>
    this.onlyDifferences()
      ? this.allGroups
          .map((group) => ({ ...group, rows: group.rows.filter((row) => row.own.support !== row.other.support) }))
          .filter((group) => group.rows.length > 0)
      : this.allGroups,
  );
}
