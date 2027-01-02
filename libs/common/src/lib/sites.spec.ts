import { describe, expect, it } from 'vitest';

import { SaveSiteObj, SiteContentObj } from './schemas/sites.schema';
import {
  SITE_FACTS_MAX,
  SITE_POINTS_MAX,
  SITE_TEMPLATES,
  SITE_TEMPLATE_INFO,
  SITE_TEXT_LIMITS,
  SITE_TEXT_MAX,
  defaultSiteContent,
  isSiteTemplate,
  normSiteContent,
  siteAccent,
  siteScheme,
  siteSchemeStyle,
  type SiteContent,
} from './sites';

const FORM_ID = '3f2b6c1e-9d4a-4b7e-8c21-5a6d7e8f9a0b';

const site = (change: Record<string, unknown> = {}): Record<string, unknown> => ({
  template: 'church',
  accent: '#2F5D4A',
  content: defaultSiteContent('church'),
  main_form_id: null,
  updates_form_id: null,
  donation_form_id: null,
  show_events: true,
  show_shifts: false,
  ...change,
});
const content = (change: Partial<SiteContent>): SiteContent => ({ ...defaultSiteContent('church'), ...change });

describe('the templates', () => {
  it.each(SITE_TEMPLATES)('%s starts with text that passes its own rules and states no facts', (template) => {
    const start = defaultSiteContent(template);
    expect(SiteContentObj.parse(start)).toEqual(start);
    expect(normSiteContent(start)).toEqual(start);
    // Contact details, times and places are for the organization to fill in.
    for (const key of ['name', 'address', 'hours', 'phone', 'email', 'footer_note', 'photo_url', 'notice'] as const) {
      expect(start[key]).toBe('');
    }
    expect(start.facts.every((fact) => fact.value === '')).toBe(true);
  });

  it('asks for a quotation and for directions only where a template shows them', () => {
    const asking = (what: 'quote' | 'directions'): string[] =>
      SITE_TEMPLATES.filter((template) => SITE_TEMPLATE_INFO[template].uses[what]);
    expect(asking('quote')).toEqual(['issue']);
    expect(asking('directions')).toEqual(['event']);
  });

  it.each(SITE_TEMPLATES)('%s offers four colours, written the way the database checks them', (template) => {
    const { accents } = SITE_TEMPLATE_INFO[template];
    expect(accents.length).toBeGreaterThanOrEqual(4);
    expect(new Set(accents).size).toBe(accents.length);
    for (const accent of accents) expect(accent).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('knows its own names only', () => {
    expect(isSiteTemplate('office')).toBe(true);
    expect(isSiteTemplate('Office')).toBe(false);
    expect(isSiteTemplate(null)).toBe(false);
  });
});

describe('siteAccent', () => {
  it('keeps a colour the template offers, in either case', () => {
    expect(siteAccent('campaign', '#B3261E')).toBe('#B3261E');
    expect(siteAccent('campaign', '#b3261e')).toBe('#B3261E');
  });

  it('falls back to the template’s own colour for any other value', () => {
    // The church green is not a campaign colour.
    expect(siteAccent('campaign', '#2F5D4A')).toBe('#1D3FBF');
    expect(siteAccent('office', undefined)).toBe('#0B5560');
    expect(siteAccent('church', 42)).toBe('#2F5D4A');
  });
});

describe('SaveSiteObj', () => {
  it('accepts a whole site, and trims and upper-cases what it stores', () => {
    const parsed = SaveSiteObj.parse(
      site({ accent: ' #3b4f8c ', main_form_id: FORM_ID, content: content({ name: '  Grace Chapel  ' }) }),
    );
    expect(parsed.accent).toBe('#3B4F8C');
    expect(parsed.main_form_id).toBe(FORM_ID);
    expect(parsed.content.name).toBe('Grace Chapel');
  });

  it('refuses a colour of another template, an unknown template and a form id that is not one', () => {
    expect(SaveSiteObj.safeParse(site({ accent: '#1D3FBF' })).success).toBe(false);
    expect(SaveSiteObj.safeParse(site({ template: 'campaign', accent: '#1D3FBF' })).success).toBe(true);
    expect(SaveSiteObj.safeParse(site({ template: 'school' })).success).toBe(false);
    expect(SaveSiteObj.safeParse(site({ main_form_id: '12' })).success).toBe(false);
    // Only the two places for a form have a ready-made one; a donation page needs a payment account.
    expect(SaveSiteObj.safeParse(site({ main_form_id: 'ready', updates_form_id: 'ready' })).success).toBe(true);
    expect(SaveSiteObj.safeParse(site({ donation_form_id: 'ready' })).success).toBe(false);
    expect(SaveSiteObj.safeParse(site({ donation_form_id: undefined })).success).toBe(false);
  });

  it('takes a text at its limit and refuses one character more', () => {
    const at = (length: number): string => 'a'.repeat(length);
    expect(SaveSiteObj.safeParse(site({ content: content({ headline: at(SITE_TEXT_MAX.headline) }) })).success).toBe(
      true,
    );
    const over = SaveSiteObj.safeParse(site({ content: content({ headline: at(SITE_TEXT_MAX.headline + 1) }) }));
    expect(over.success).toBe(false);
    expect(over.error?.issues[0]?.message).toBe('The headline can be at most 120 characters');
  });

  it.each(Object.entries(SITE_TEXT_LIMITS))('takes %s at the length the editor allows, and no longer', (key, limit) => {
    const at = (length: number) => site({ content: { ...defaultSiteContent('church'), [key]: 'a'.repeat(length) } });
    expect(SaveSiteObj.safeParse(at(limit)).success).toBe(true);
    expect(SaveSiteObj.safeParse(at(limit + 1)).success).toBe(false);
    expect(normSiteContent(at(limit + 1)['content'])[key as keyof typeof SITE_TEXT_LIMITS]).toHaveLength(limit);
  });

  it('takes the most details and points a site shows and refuses one more', () => {
    const facts = (count: number) => Array.from({ length: count }, () => ({ label: 'When', value: 'Sundays' }));
    const points = (count: number) => Array.from({ length: count }, () => ({ title: 'Housing', text: '' }));
    expect(SaveSiteObj.safeParse(site({ content: content({ facts: facts(SITE_FACTS_MAX) }) })).success).toBe(true);
    expect(SaveSiteObj.safeParse(site({ content: content({ facts: facts(SITE_FACTS_MAX + 1) }) })).success).toBe(false);
    expect(SaveSiteObj.safeParse(site({ content: content({ points: points(SITE_POINTS_MAX) }) })).success).toBe(true);
    expect(SaveSiteObj.safeParse(site({ content: content({ points: points(SITE_POINTS_MAX + 1) }) })).success).toBe(
      false,
    );
  });

  it('needs every text to be present, so a site is never saved with a part missing', () => {
    const { headline: _headline, ...rest } = defaultSiteContent('church');
    expect(SaveSiteObj.safeParse(site({ content: rest })).success).toBe(false);
  });
});

describe('normSiteContent', () => {
  it('gives a whole, blank site for anything that is not one', () => {
    for (const stored of [null, undefined, 'text', 7, []]) {
      const read = normSiteContent(stored);
      expect(read.headline).toBe('');
      expect(read.facts).toEqual([]);
      expect(read.points).toEqual([]);
    }
  });

  it('drops what it does not know, and cuts what is too long or too many', () => {
    const read = normSiteContent({
      headline: `  ${'h'.repeat(SITE_TEXT_MAX.headline + 40)}  `,
      script: '<script>',
      facts: [{ label: 'Where', value: 12 }, 'junk', null, { label: 'When' }, { label: 'a' }, { label: 'b' }],
      points: Array.from({ length: SITE_POINTS_MAX + 3 }, (_unused, n) => ({ title: `Point ${n}`, text: 'x' })),
    });
    expect(read.headline).toHaveLength(SITE_TEXT_MAX.headline);
    expect(read).not.toHaveProperty('script');
    expect(read.facts).toEqual([
      { label: 'Where', value: '' },
      { label: 'When', value: '' },
      { label: 'a', value: '' },
    ]);
    expect(read.points).toHaveLength(SITE_POINTS_MAX);
    expect(read.points[0]).toEqual({ title: 'Point 0', text: 'x' });
  });
});

/** Contrast of two colours as WCAG 2 measures it, from 1 (none) to 21 (black on white). */
function contrast(first: string, second: string): number {
  const luminance = (hex: string): number => {
    const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
      const part = parseInt(hex.slice(at, at + 2), 16) / 255;
      return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

describe('the colour schemes of a template', () => {
  const WHITE = '#FFFFFF';
  /** Body text (AA for small text), and the stronger contrast the running text of a page is held to. */
  const READABLE = 4.5;
  const COMFORTABLE = 7;
  /** The outline of a field or a button against what is behind it. */
  const VISIBLE = 3;

  const all = SITE_TEMPLATES.flatMap((template) =>
    SITE_TEMPLATE_INFO[template].schemes.map((scheme) => [`${template}: ${scheme.name}`, template, scheme] as const),
  );

  it('are listed for every template, each with a name of its own', () => {
    for (const template of SITE_TEMPLATES) {
      const { schemes, accents } = SITE_TEMPLATE_INFO[template];
      expect(schemes.length).toBeGreaterThan(0);
      expect(accents).toEqual(schemes.map((scheme) => scheme.accent));
      expect(new Set(schemes.map((scheme) => scheme.name)).size).toBe(schemes.length);
    }
  });

  it.each(all)('%s is written as colours a style sheet takes', (_name, _template, scheme) => {
    for (const colour of [scheme.accent, scheme.second, ...Object.values(scheme.colours)]) {
      expect(colour).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it.each(all)('%s can be read everywhere it puts text', (_name, template, scheme) => {
    const { colours, accent } = scheme;
    const ground = colours.ground ?? WHITE;
    const ink = colours.ink ?? '#16232B';
    // White text on the main colour (buttons, a candidate’s top) and on the dark band.
    expect(contrast(WHITE, accent)).toBeGreaterThanOrEqual(READABLE);
    expect(contrast(WHITE, colours.band ?? ink)).toBeGreaterThanOrEqual(COMFORTABLE);
    // Text, and the main colour used as text (links, headings of tiles), on the page and on white cards.
    for (const behind of [ground, WHITE, colours.grey ?? WHITE]) {
      expect(contrast(ink, behind)).toBeGreaterThanOrEqual(COMFORTABLE);
      expect(contrast(colours.soft ?? ink, behind)).toBeGreaterThanOrEqual(COMFORTABLE);
      expect(contrast(accent, behind)).toBeGreaterThanOrEqual(READABLE);
    }
    // The second colour’s band, and the button of the form.
    if (colours.alt) {
      expect(contrast(colours['alt-ink'] ?? ink, colours.alt)).toBeGreaterThanOrEqual(READABLE);
      const button = colours['form-btn'] ?? colours.alt;
      expect(contrast(colours['form-btn-ink'] ?? colours['alt-ink'] ?? ink, button)).toBeGreaterThanOrEqual(READABLE);
    }
    // The button on the dark band can be seen against it, and read.
    if (colours.alt) {
      const onBand = colours['band-btn'] ?? colours.alt;
      expect(contrast(onBand, colours.band ?? ink)).toBeGreaterThanOrEqual(VISIBLE);
      expect(contrast(colours['band-btn-ink'] ?? colours['alt-ink'] ?? ink, onBand)).toBeGreaterThanOrEqual(READABLE);
    }
    // The second colour on the main one: the date of an event and the form of a petition stand on it.
    if (template === 'event' || template === 'issue') {
      expect(contrast(colours.alt ?? WHITE, accent)).toBeGreaterThanOrEqual(VISIBLE);
    }
    if (colours['field-line']) expect(contrast(colours['field-line'], WHITE)).toBeGreaterThanOrEqual(VISIBLE);
  });

  it('gives a site the scheme of its stored colour, and the template’s own for any other', () => {
    expect(siteScheme('campaign', '#b3261e').name).toBe('Red and parchment');
    expect(siteScheme('campaign', '#2F5D4A')).toBe(SITE_TEMPLATE_INFO.campaign.schemes[0]);
    expect(siteScheme('office', null)).toBe(SITE_TEMPLATE_INFO.office.schemes[0]);
  });

  it('keeps the colour of every site made before there were schemes', () => {
    // These are stored in `sites.accent`. A scheme that drops one sends that site back to the first scheme.
    expect(SITE_TEMPLATE_INFO.church.accents).toEqual(
      expect.arrayContaining(['#2F5D4A', '#3B4F8C', '#7A3B2E', '#5B4A86']),
    );
    expect(SITE_TEMPLATE_INFO.campaign.accents).toEqual(
      expect.arrayContaining(['#1D3FBF', '#B3261E', '#0F6B4F', '#5B2A86']),
    );
    expect(SITE_TEMPLATE_INFO.office.accents).toEqual(
      expect.arrayContaining(['#0B5560', '#23427A', '#7A2E3A', '#4B3F72']),
    );
  });

  it('draws a scheme as the custom properties of the page', () => {
    expect(siteSchemeStyle(siteScheme('campaign', '#B3261E'))).toMatchObject({
      '--site-accent': '#B3261E',
      '--site-alt': '#F3E3C3',
      '--site-form-btn': '#221518',
      '--site-form-btn-ink': '#FFFFFF',
    });
  });
});
