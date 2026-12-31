import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';

import { isCampaignAddonFeature } from '@common';
import { HELP_ARTICLES } from '@common/help';

import { appRoutes } from '../app.routes';
import { PriceChoices } from '../pricing/price-choices';
import { COMPARE_VIEWS, GENERAL_VIEW } from './compare-audiences';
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
  ecanvasser: /(^|\.)ecanvasser\.com$/,
  'help-scout': /(^|\.)helpscout\.com$/,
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
      ['ecanvasser', '$29 / $99', '$49 / $199', '$89 / $199'],
      ['help-scout', '$29 / $90', '$49 / $90', '$89 / $90'],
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
  let fixture: ComponentFixture<ComparePage>;
  const host = (): HTMLElement => fixture.nativeElement;
  const press = (label: string): void => {
    const button = [...host().querySelectorAll('main button')].find((b) => b.textContent.trim() === label);
    if (!(button instanceof HTMLButtonElement)) throw new Error(`No button ${label}`);
    button.click();
    fixture.detectChanges();
  };
  /** The products in the header of the first table. */
  const products = (): string[] =>
    [...(host().querySelector('table')?.querySelectorAll('thead th') ?? [])]
      .slice(1)
      .map((th) => th.textContent.trim());
  const featureRows = (): number => host().querySelectorAll('table:not([aria-label="Monthly prices"]) tbody tr').length;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [ComparePage], providers: [provideRouter([])] });
    fixture = TestBed.createComponent(ComparePage);
    fixture.detectChanges();
  });

  it('has an answer in every cell and a link to each product’s own page when all is shown', () => {
    press('Compare all products');
    press('Compare all features');
    expect(host().querySelectorAll('td pc-support-mark')).toHaveLength(features.length * (COMPARE_TOOLS.length + 1));
    for (const tool of COMPARE_TOOLS) expect(host().querySelector(`main a[href="${tool.href}"]`)).not.toBeNull();
    press('Show fewer products');
    press('Show the main features only');
    expect(featureRows()).toBe(GENERAL_VIEW.features.length);
  });

  it('shows the same prices as the page for one product, and links to them', () => {
    press('Compare all products');
    const table = host().querySelector('[aria-label="Monthly prices"]');
    const shown = [...(table?.querySelectorAll('tr[data-list]') ?? [])].map((row) =>
      [...row.querySelectorAll('[data-price]')].map((price) => price.textContent.trim()),
    );
    expect(shown).toEqual([
      ['$29', '$55', '$45', '$20', '$32', '$72', '$99', '$90'],
      ['$49', '$165', '$135', '$120', '$32', '$72', '$199', '$90'],
      ['$89', '$575', '$135', '$410', '$32', '$72', '$199', '$90'],
    ]);
    for (const tool of COMPARE_TOOLS) expect(table?.querySelector(`a[href="${tool.href}#prices"]`)).not.toBeNull();
  });

  it.each(Object.entries(COMPARE_VIEWS))('starts with the products and features for %s', (audience, view) => {
    host().querySelector<HTMLButtonElement>(`.audience-bar [data-audience=${audience}]`)?.click();
    fixture.detectChanges();
    expect(TestBed.inject(PriceChoices).audience()).toBe(audience);
    expect(products()).toEqual([
      'pplCRM',
      ...COMPARE_TOOLS.filter((tool) => view.tools.includes(tool.slug)).map((tool) => tool.name),
    ]);
    // Fewer than the list has would mean a feature with a wrong key.
    expect(featureRows()).toBe(view.features.length);
    expect(view.features.length).toBeGreaterThanOrEqual(8);
    expect(view.features.length).toBeLessThanOrEqual(12);
  });

  it('hides the features that every chosen product has too', () => {
    press('Compare all features');
    host().querySelector<HTMLInputElement>('#only-differences')?.click();
    fixture.detectChanges();
    const different = features.filter((feature) =>
      GENERAL_VIEW.tools.some(
        (slug) =>
          COMPARISONS[slug].answers[feature.key as keyof (typeof COMPARISONS)['mailchimp']['answers']].support !==
          feature.own.support,
      ),
    );
    expect(featureRows()).toBe(different.length);
    expect(different.length).toBeLessThan(features.length);
  });

  it('asks for a product when none is chosen', () => {
    for (const box of host().querySelectorAll<HTMLInputElement>('fieldset input:checked')) box.click();
    fixture.detectChanges();
    expect(host().querySelector('table')).toBeNull();
    expect(host().textContent).toContain('Choose at least one product to compare.');
  });
});
