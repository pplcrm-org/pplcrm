import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { OrgMode } from '@common';

import { PriceChoices } from '../pricing/price-choices';
import { AudienceBar } from '../story/audience-bar';
import { ClosingBand } from '../story/closing-band';
import { ConnectedBand } from '../story/connected-band';
import { NetworkHero } from '../story/network-hero';
import { HOME_STORY } from '../story/stories';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SIGNUP_URL, signupUrlFor } from '../ui/site-nav';
import { COMPARE_VIEWS, GENERAL_VIEW } from './compare-audiences';
import { COMPARISONS, VERIFIED_ON, ownPlanLabel } from './compare-content';
import { COMPARE_GROUPS } from './compare-features';
import { OWN_FREE, TOOL_PRICES, allPriceRows, ownPriceNotes } from './compare-prices';
import { COMPARE_TOOLS } from './compare-tools';
import type { CompareSlug } from './compare-tools';
import type { OwnAnswer, Support, ToolAnswer } from './compare-types';
import { SupportMark } from './support-mark';

const LEGEND: readonly Support[] = ['yes', 'partial', 'addon', 'integration', 'no', 'unlisted'];
const ALL_TOOLS = COMPARE_TOOLS.map((tool) => tool.slug);

const FOR_WHOM: Readonly<Record<OrgMode, string>> = {
  office: 'constituency offices',
  campaign: 'campaigns',
  nonprofit: 'non-profits',
  church: 'churches',
};

/** One feature with the answer of pplCRM and of every other product. */
interface FeatureRow {
  readonly key: string;
  readonly label: string;
  readonly own: OwnAnswer;
  readonly ownPlan: string;
  readonly answer: (slug: CompareSlug) => ToolAnswer;
}

const GROUPS: readonly { readonly id: string; readonly label: string; readonly rows: readonly FeatureRow[] }[] =
  COMPARE_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    rows: group.features.map((feature): FeatureRow => {
      const own: OwnAnswer = feature.own;
      return {
        key: feature.key,
        label: feature.label,
        own,
        ownPlan: ownPlanLabel(own),
        answer: (slug) => COMPARISONS[slug].answers[feature.key],
      };
    }),
  }));

/** The products an organization is likely to consider: their prices, the features that matter to it, and the way to the page of each one. */
@Component({
  selector: 'pc-compare-page',
  imports: [SiteHeader, SiteFooter, RouterLink, AudienceBar, NetworkHero, ConnectedBand, ClosingBand, SupportMark],
  templateUrl: './compare-page.html',
  styleUrl: './compare-page.css',
})
export class ComparePage {
  protected readonly choices = inject(PriceChoices);
  protected readonly allTools = COMPARE_TOOLS;
  protected readonly verifiedOn = VERIFIED_ON;
  protected readonly closing = HOME_STORY.closing;
  protected readonly legend = LEGEND;
  protected readonly ownFree = OWN_FREE;
  protected readonly priceNotes = ownPriceNotes();

  protected readonly signupUrl = computed(() => {
    const audience = this.choices.audience();
    return audience ? signupUrlFor(audience) : SIGNUP_URL;
  });
  protected readonly view = computed(() => {
    const audience = this.choices.audience();
    return audience ? COMPARE_VIEWS[audience] : GENERAL_VIEW;
  });
  protected readonly featuresHeading = computed(() => {
    const audience = this.choices.audience();
    return audience ? `Features for ${FOR_WHOM[audience]}` : 'Features at a glance';
  });

  /** Starts again with the products of an organization when the visitor picks another one. */
  private readonly chosen = linkedSignal<readonly CompareSlug[]>(() => this.view().tools);
  protected readonly tools = computed(() => COMPARE_TOOLS.filter((tool) => this.chosen().includes(tool.slug)));
  protected readonly showsAll = computed(() => this.tools().length === ALL_TOOLS.length);

  protected readonly everyFeature = signal(false);
  protected readonly onlyDifferences = signal(false);
  /** The rows with their notes open. */
  private readonly open = signal<ReadonlySet<string>>(new Set());

  protected readonly groups = computed(() => {
    const slugs = this.tools().map((tool) => tool.slug);
    const wanted: readonly string[] = this.view().features;
    const groups = this.everyFeature()
      ? GROUPS
      : [
          {
            id: 'relevant',
            label: '',
            rows: wanted.flatMap((key) => GROUPS.flatMap((group) => group.rows.filter((row) => row.key === key))),
          },
        ];
    return groups
      .map((group) => ({
        id: group.id,
        label: group.label,
        rows: group.rows
          .map((row) => ({
            ...row,
            isOpen: this.open().has(row.key),
            others: this.tools().map((tool) => ({ tool, answer: row.answer(tool.slug) })),
          }))
          .filter(
            (row) => !this.onlyDifferences() || slugs.some((slug) => row.answer(slug).support !== row.own.support),
          ),
      }))
      .filter((group) => group.rows.length > 0);
  });

  protected readonly priceRows = computed(() => allPriceRows(this.tools().map((tool) => tool.slug)));
  protected readonly freePlans = computed(() => this.tools().map((tool) => TOOL_PRICES[tool.slug].free));

  protected toggleTool(slug: CompareSlug): void {
    this.chosen.update((slugs) =>
      slugs.includes(slug) ? slugs.filter((candidate) => candidate !== slug) : [...slugs, slug],
    );
  }

  protected toggleAll(): void {
    this.chosen.set(this.showsAll() ? this.view().tools : ALL_TOOLS);
  }

  protected toggleRow(key: string): void {
    this.open.update((keys) => {
      const next = new Set(keys);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
}
