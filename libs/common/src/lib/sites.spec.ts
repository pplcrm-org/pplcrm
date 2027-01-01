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

  it.each(SITE_TEMPLATES)('%s offers four colours, written the way the database checks them', (template) => {
    const { accents } = SITE_TEMPLATE_INFO[template];
    expect(accents).toHaveLength(4);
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
