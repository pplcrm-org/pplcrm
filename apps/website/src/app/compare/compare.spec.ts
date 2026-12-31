import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { isCampaignAddonFeature } from '@common';
import { HELP_ARTICLES } from '@common/help';

import { appRoutes } from '../app.routes';
import { COMPARISONS, ownPlanLabel } from './compare-content';
import { COMPARE_GROUPS } from './compare-features';
import { ComparePage } from './compare-page';
import { CompareToolPage } from './compare-tool-page';
import { TOOL_PRICES, priceRows } from './compare-prices';
import { COMPARE_TOOLS } from './compare-tools';
import type { CompareFeature } from './compare-types';

/** The companies whose own pages count as a source for each product. */
const MAKER_HOSTS: Record<string, RegExp> = {
  nationbuilder: /(^|\.)nationbuilder\.com$/,
  mailchimp: /(^|\.)(mailchimp|intuit)\.com$/,
  hubspot: /(^|\.)hubspot\.com$/,
  'planning-center': /(^|\.)(planningcenter|planningcenteronline)\.com$|^pcogiving\.zendesk\.com$/,
  breeze: /(^|\.)(breezechms\.com|tithe\.ly|tithely\.com)$/,
};

const features: readonly CompareFeature[] = COMPARE_GROUPS.flatMap(
  (group): readonly CompareFeature[] => group.features,
);

describe('what the comparison pages state', () => {
  it.each(COMPARE_TOOLS.map((tool) => tool.slug))('names a page of the maker for every answer about %s', (slug) => {
    const unsupported = Object.entries(COMPARISONS[slug].answers).filter(([, answer]) => {
      if (answer.support === 'unlisted') return answer.source !== undefined;
      return !answer.source || !MAKER_HOSTS[slug]?.test(new URL(answer.source).hostname);
    });
    expect(unsupported).toEqual([]);
  });

  it('links to pages that exist', () => {
    const pages = new Set([
      ...appRoutes.map((route) => `/${route.path ?? ''}`),
      ...HELP_ARTICLES.map((article) => `/docs/${article.id}`),
    ]);
    const links = [...features.map((feature) => feature.own.link), ...COMPARE_TOOLS.map((tool) => tool.moving)];
    expect(links.filter((link) => link !== undefined && !pages.has(link))).toEqual([]);
  });

  it('takes the pplCRM plan from the billing code', () => {
    const plan = (key: string): string => {
      const feature = features.find((candidate) => candidate.key === key);
      return feature ? ownPlanLabel(feature.own) : 'missing';
    };
    expect(plan('tags')).toBe('Every plan');
    expect(plan('web_forms')).toBe('Grassroots and above');
    expect(plan('shared_inbox')).toBe('Movement plan');
    expect(plan('turf_cutting')).toBe('Campaign add-on, with a paid plan');
    expect(plan('electoral_districts')).toBe('Movement or the Campaign add-on');
    expect(plan('custom_fields')).toBe('Every plan');
  });
});

it('says “Sold separately” for exactly the features of the Campaign add-on', () => {
  const soldSeparately = features.filter((feature) => feature.own.support === 'addon');
  const inAddon = features.filter((feature) => feature.own.gate && isCampaignAddonFeature(feature.own.gate));
  expect(soldSeparately).toEqual(inAddon);
  expect(inAddon.length).toBeGreaterThan(0);
});

describe('the prices on the page for one product', () => {
  it('charges pplCRM by subscribers and each other product by what it counts', () => {
    const prices = COMPARE_TOOLS.map((tool) => [
      tool.slug,
      ...priceRows(tool.slug).map((row) => `${row.own} / ${row.other}`),
    ]);
    expect(prices).toEqual([
      ['nationbuilder', '$29 / $55', '$49 / $165', '$89 / $575'],
      ['mailchimp', '$29 / $45', '$49 / $135', '$89 / $135'],
      ['hubspot', '$29 / $20', '$49 / $120', '$89 / $410'],
      ['planning-center', '$29 / $32', '$49 / $32', '$89 / $32'],
      ['breeze', '$29 / $72', '$49 / $72', '$89 / $72'],
    ]);
  });

  it.each(COMPARE_TOOLS.map((tool) => tool.slug))('names a page of the maker for the prices of %s', (slug) => {
    const hosts = TOOL_PRICES[slug].sources.map((source) => new URL(source.url).hostname);
    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts.filter((host) => !MAKER_HOSTS[slug]?.test(host))).toEqual([]);
  });
});

describe('the page for one product', () => {
  function open(tool: string): ComponentFixture<CompareToolPage> {
    TestBed.configureTestingModule({
      imports: [CompareToolPage],
      providers: [provideRouter([]), { provide: ActivatedRoute, useValue: { snapshot: { data: { tool } } } }],
    });
    const fixture = TestBed.createComponent(CompareToolPage);
    fixture.detectChanges();
    return fixture;
  }
  const rows = (fixture: ComponentFixture<CompareToolPage>): string[] =>
    [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll('section:not([aria-labelledby=prices]) th[scope=row]'),
    ].map((th) => th.textContent.trim());

  it('shows every feature, and only the ones that differ when asked', () => {
    const answers = COMPARISONS.mailchimp.answers;
    const differentFeatures = features.filter(
      (feature) => feature.own.support !== answers[feature.key as keyof typeof answers].support,
    );
    const fixture = open('mailchimp');
    expect(rows(fixture)).toEqual(features.map((feature) => feature.label));

    expect((fixture.nativeElement as HTMLElement).textContent).toContain(`the ${differentFeatures.length} differences`);

    const toggle = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      'input[type=checkbox].checkbox',
    );
    toggle?.click();
    fixture.detectChanges();
    expect(rows(fixture)).toEqual(differentFeatures.map((feature) => feature.label));
    expect(differentFeatures.length).toBeGreaterThan(0);
    expect(differentFeatures.length).toBeLessThan(features.length);
  });
});

describe('the page with every product', () => {
  it('has an answer in every cell and a link to each product’s own page', () => {
    TestBed.configureTestingModule({ imports: [ComparePage], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(ComparePage);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelectorAll('td pc-support-mark')).toHaveLength(features.length * (COMPARE_TOOLS.length + 1));
    for (const tool of COMPARE_TOOLS) expect(host.querySelector(`main a[href="${tool.href}"]`)).not.toBeNull();
  });

  it('shows the same prices as the page for one product, and links to them', () => {
    TestBed.configureTestingModule({ imports: [ComparePage], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(ComparePage);
    fixture.detectChanges();
    const table = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Monthly prices"] table');
    const shown = [...(table?.querySelectorAll('tr[data-list]') ?? [])].map((row) =>
      [...row.querySelectorAll('[data-price]')].map((price) => price.textContent.trim()),
    );
    expect(shown).toEqual([
      ['$29', '$55', '$45', '$20', '$32', '$72'],
      ['$49', '$165', '$135', '$120', '$32', '$72'],
      ['$89', '$575', '$135', '$410', '$32', '$72'],
    ]);
    for (const tool of COMPARE_TOOLS) expect(table?.querySelector(`a[href="${tool.href}#prices"]`)).not.toBeNull();
  });
});
