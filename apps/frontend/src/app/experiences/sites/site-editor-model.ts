import {
  SITE_FACTS_MAX,
  SITE_POINTS_MAX,
  SITE_READY_FORM,
  SITE_READY_FORMS,
  SITE_READY_PLACES,
  SITE_TEMPLATE_INFO,
  defaultSiteContent,
  siteAccent,
  type OrgMode,
  type PublicSite,
  type SiteContent,
  type SiteDetail,
  type SiteFact,
  type SiteFormChoice,
  type SitePoint,
  type SiteReadyPlace,
  type SiteTemplate,
} from '@common';

/** The texts of a site that are one line or one paragraph each. */
export type SiteTextKey = Exclude<keyof SiteContent, 'facts' | 'points'>;

export const SITE_TEXT_KEYS: readonly SiteTextKey[] = [
  'name',
  'tagline',
  'notice',
  'headline',
  'intro',
  'points_title',
  'form_title',
  'form_intro',
  'updates_title',
  'updates_intro',
  'events_title',
  'shifts_title',
  'shifts_intro',
  'giving_title',
  'giving_text',
  'giving_button',
  'address',
  'hours',
  'phone',
  'email',
  'quote',
  'quote_by',
  'directions',
  'footer_note',
  'photo_url',
];

/** The places of the details and the points in the editor. A place left blank is not saved. */
export const FACT_SLOTS: readonly string[] = Array.from({ length: SITE_FACTS_MAX }, (_unused, n) => String(n));
export const POINT_SLOTS: readonly string[] = Array.from({ length: SITE_POINTS_MAX }, (_unused, n) => String(n));

/**
 * The site as the editor's form holds it. A form that is not chosen is '', which is what a `<select>`
 * gives, and the details and points have a fixed number of places.
 */
export type SiteEditorPayload = Record<SiteTextKey, string> & {
  template: SiteTemplate;
  accent: string;
  main_form_id: string;
  updates_form_id: string;
  donation_form_id: string;
  show_events: boolean;
  show_shifts: boolean;
  facts: Record<string, SiteFact>;
  points: Record<string, SitePoint>;
};

/** What the server takes: the form with blank places dropped. It is checked before it is sent. */
export interface SiteEditorInput {
  template: SiteTemplate;
  accent: string;
  content: SiteContent;
  main_form_id: string | null;
  updates_form_id: string | null;
  donation_form_id: string | null;
  show_events: boolean;
  show_shifts: boolean;
}

/** The template a new site starts with: the one made for the kind of organization. */
export function templateForMode(mode: OrgMode): SiteTemplate {
  switch (mode) {
    case 'campaign':
      return 'campaign';
    case 'office':
      return 'office';
    case 'church':
      return 'church';
    case 'nonprofit':
      return 'community';
    default: {
      const unknown: never = mode;
      return unknown;
    }
  }
}

function slots<T>(keys: readonly string[], rows: readonly T[], blank: T): Record<string, T> {
  return Object.fromEntries(keys.map((key, n) => [key, { ...(rows[n] ?? blank) }]));
}

function textsOf(content: SiteContent): Record<SiteTextKey, string> {
  const { facts: _facts, points: _points, ...texts } = content;
  return texts;
}

function contentSlots(content: SiteContent): Pick<SiteEditorPayload, 'facts' | 'points'> {
  return {
    facts: slots(FACT_SLOTS, content.facts, { label: '', value: '' }),
    points: slots(POINT_SLOTS, content.points, { title: '', text: '' }),
  };
}

/** The ready-made form of a place that the workspace already has, from an earlier save. */
export function madeReadyForm(place: SiteReadyPlace, forms: readonly SiteFormChoice[]): SiteFormChoice | undefined {
  return forms.find(({ name, isDonation }) => !isDonation && name === SITE_READY_FORMS[place].name);
}

/**
 * The form for a saved site, or for a new one of `template`. A new site starts with both ready-made
 * forms on it; a saved one keeps what was chosen, so a form that was taken off stays off.
 */
export function toEditorPayload(
  site: SiteDetail | null,
  template: SiteTemplate,
  forms: readonly SiteFormChoice[] = [],
): SiteEditorPayload {
  const startWith = (place: SiteReadyPlace): string => madeReadyForm(place, forms)?.id ?? SITE_READY_FORM;
  const content = site?.content ?? defaultSiteContent(template);
  const shown = site?.template ?? template;
  return {
    ...textsOf(content),
    ...contentSlots(content),
    template: shown,
    accent: siteAccent(shown, site?.accent),
    main_form_id: site ? (site.main_form_id ?? '') : startWith('main'),
    updates_form_id: site ? (site.updates_form_id ?? '') : startWith('updates'),
    donation_form_id: site?.donation_form_id ?? '',
    show_events: site?.show_events ?? true,
    show_shifts: site?.show_shifts ?? true,
  };
}

function contentOf(payload: SiteEditorPayload): SiteContent {
  const texts = Object.fromEntries(SITE_TEXT_KEYS.map((key) => [key, payload[key].trim()]));
  return {
    ...defaultSiteContent(payload.template),
    ...texts,
    // A detail needs its value, and a point its title or its text: a label alone says nothing.
    facts: FACT_SLOTS.map((key) => payload.facts[key])
      .filter((fact): fact is SiteFact => fact != null && fact.value.trim() !== '')
      .map(({ label, value }) => ({ label: label.trim(), value: value.trim() })),
    points: POINT_SLOTS.map((key) => payload.points[key])
      .filter((point): point is SitePoint => point != null && (point.title.trim() !== '' || point.text.trim() !== ''))
      .map(({ title, text }) => ({ title: title.trim(), text: text.trim() })),
  };
}

export function toEditorInput(payload: SiteEditorPayload): SiteEditorInput {
  return {
    template: payload.template,
    accent: payload.accent,
    content: contentOf(payload),
    main_form_id: payload.main_form_id || null,
    updates_form_id: payload.updates_form_id || null,
    donation_form_id: payload.donation_form_id || null,
    show_events: payload.show_events,
    show_shifts: payload.show_shifts,
  };
}

const sameRows = (a: readonly object[], b: readonly object[]): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The form after another template is chosen. A text that is still the old template's starting text
 * becomes the new template's; a text the organization wrote is kept. The colour becomes the new
 * template's own, because each template has its own colours.
 */
export function withTemplate(payload: SiteEditorPayload, next: SiteTemplate): SiteEditorPayload {
  if (next === payload.template) return payload;
  const [before, after] = [defaultSiteContent(payload.template), defaultSiteContent(next)];
  const current = contentOf(payload);
  const texts = Object.fromEntries(
    SITE_TEXT_KEYS.map((key) => [key, current[key] === before[key] ? after[key] : payload[key]]),
  );
  // A starting detail has a label and no value yet, so the details are compared as the form holds them.
  const shownFacts = FACT_SLOTS.map((key) => payload.facts[key]).filter((fact) => fact != null);
  const untouchedFacts = sameRows(shownFacts, Object.values(slots(FACT_SLOTS, before.facts, { label: '', value: '' })));
  const content: SiteContent = {
    ...current,
    facts: untouchedFacts ? after.facts : shownFacts,
    points: sameRows(current.points, before.points) ? after.points : current.points,
  };
  return {
    ...payload,
    ...texts,
    ...contentSlots(content),
    template: next,
    accent: SITE_TEMPLATE_INFO[next].accents[0] ?? payload.accent,
  };
}

/** No form's address part can start like this, so it names a ready-made form that is not made yet. */
const READY_ADDRESS = ':ready-';

/** Which ready-made form an address part stands for, or null for a real form. */
export function readyPlaceOf(slug: string): SiteReadyPlace | null {
  return SITE_READY_PLACES.find((place) => slug === `${READY_ADDRESS}${place}`) ?? null;
}

/** In the preview, a chosen form that is still a draft: visitors do not see it, and the editor says so in its place. */
export const DRAFT_ADDRESS = ':draft';

/** The site as visitors would get it, built from the form: what the preview shows. */
export function previewSite(
  payload: SiteEditorPayload,
  forms: readonly SiteFormChoice[],
  orgName: string,
  tenantSlug: string,
): PublicSite {
  const input = toEditorInput(payload);
  // As on the real page, a form shows only once it is published.
  const slugOf = (id: string | null, donation: boolean): string | null => {
    const form = forms.find((choice) => choice.id === id);
    return form && form.status === 'published' && form.isDonation === donation ? form.slug : null;
  };
  // A ready-made form is published when the site is saved, so it shows before that too.
  const shownIn = (place: SiteReadyPlace, id: string | null): string | null =>
    id === SITE_READY_FORM
      ? `${READY_ADDRESS}${place}`
      : (slugOf(id, false) ?? (forms.some((form) => form.id === id && form.status === 'draft') ? DRAFT_ADDRESS : null));
  return {
    orgName,
    tenantSlug,
    template: input.template,
    accent: siteAccent(input.template, input.accent),
    content: input.content,
    mainFormSlug: shownIn('main', input.main_form_id),
    updatesFormSlug: shownIn('updates', input.updates_form_id),
    donationSlug: slugOf(input.donation_form_id, true),
    showEvents: input.show_events,
    showShifts: input.show_shifts,
    // The preview is not a page of its own.
    canonicalUrl: '',
  };
}
