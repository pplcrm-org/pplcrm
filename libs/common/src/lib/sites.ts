/**
 * The one-page website an organization gets at the root of its public address
 * (`<org>.pplforms.com/`). A site is a template, a colour, and the text of its sections; the
 * forms, events, shifts and donation page shown on it are the organization's own live ones.
 *
 * The public page and the editor preview both read a stored site through `normSiteContent`, so a
 * site saved by an older version still shows.
 */

export const SITE_TEMPLATES = ['church', 'campaign', 'office'] as const;
export type SiteTemplate = (typeof SITE_TEMPLATES)[number];

export const SITE_STATUSES = ['draft', 'published'] as const;
export type SiteStatus = (typeof SITE_STATUSES)[number];

export const SITE_FACTS_MAX = 3;
export const SITE_POINTS_MAX = 6;

/** The longest text of each kind. The editor counts against the same numbers. */
export const SITE_TEXT_MAX = {
  name: 80,
  tagline: 120,
  notice: 160,
  headline: 120,
  intro: 400,
  title: 80,
  paragraph: 600,
  factLabel: 30,
  factValue: 80,
  pointTitle: 60,
  pointText: 240,
  contact: 200,
  button: 40,
  footerNote: 300,
  photoUrl: 300,
} as const;

export interface SiteFact {
  label: string;
  value: string;
}

export interface SitePoint {
  title: string;
  text: string;
}

/** Every text of a site. A blank one hides its line, and a section with nothing to show is left out. */
export interface SiteContent {
  /** Shown in the header. Blank shows the organization's name. */
  name: string;
  /** A short line under the name, such as an office held. */
  tagline: string;
  /** A one-line notice above everything, such as opening hours. */
  notice: string;
  headline: string;
  intro: string;
  /** Short label and value pairs under the opening, such as where and when. */
  facts: SiteFact[];
  points_title: string;
  points: SitePoint[];
  form_title: string;
  form_intro: string;
  updates_title: string;
  updates_intro: string;
  events_title: string;
  shifts_title: string;
  shifts_intro: string;
  giving_title: string;
  giving_text: string;
  giving_button: string;
  address: string;
  hours: string;
  phone: string;
  email: string;
  /** Small print at the very end, such as an authorization line. */
  footer_note: string;
  /** Address of an uploaded picture, or blank. */
  photo_url: string;
}

/** The longest each single text of a site can be. The editor, the server and a stored site all go by it. */
export const SITE_TEXT_LIMITS: Readonly<Record<Exclude<keyof SiteContent, 'facts' | 'points'>, number>> = {
  name: SITE_TEXT_MAX.name,
  tagline: SITE_TEXT_MAX.tagline,
  notice: SITE_TEXT_MAX.notice,
  headline: SITE_TEXT_MAX.headline,
  intro: SITE_TEXT_MAX.intro,
  points_title: SITE_TEXT_MAX.title,
  form_title: SITE_TEXT_MAX.title,
  form_intro: SITE_TEXT_MAX.paragraph,
  updates_title: SITE_TEXT_MAX.title,
  updates_intro: SITE_TEXT_MAX.paragraph,
  events_title: SITE_TEXT_MAX.title,
  shifts_title: SITE_TEXT_MAX.title,
  shifts_intro: SITE_TEXT_MAX.paragraph,
  giving_title: SITE_TEXT_MAX.title,
  giving_text: SITE_TEXT_MAX.paragraph,
  giving_button: SITE_TEXT_MAX.button,
  address: SITE_TEXT_MAX.contact,
  hours: SITE_TEXT_MAX.contact,
  phone: SITE_TEXT_MAX.contact,
  email: SITE_TEXT_MAX.contact,
  footer_note: SITE_TEXT_MAX.footerNote,
  photo_url: SITE_TEXT_MAX.photoUrl,
};

export interface SiteTemplateInfo {
  title: string;
  /** Who it is for, in one sentence. */
  description: string;
  /** What the first text under the headline is called in the editor. */
  pointsLabel: string;
  /** The colours a site of this template can have. The first is its own. Each passes contrast with white text. */
  accents: readonly string[];
  /** Which optional texts this template shows, so the editor only asks for those. */
  uses: { tagline: boolean; notice: boolean; facts: boolean; photo: boolean; hours: boolean; pointsTitle: boolean };
}

export const SITE_TEMPLATE_INFO: Readonly<Record<SiteTemplate, SiteTemplateInfo>> = {
  church: {
    title: 'Congregation',
    description: 'For a church or other place of worship: service times, a visit form, giving and ways to serve.',
    pointsLabel: 'What to expect',
    accents: ['#2F5D4A', '#3B4F8C', '#7A3B2E', '#5B4A86'],
    uses: { tagline: false, notice: false, facts: true, photo: true, hours: true, pointsTitle: true },
  },
  campaign: {
    title: 'Candidate',
    description: 'For someone running for office: a supporter sign-up, the platform, events and donations.',
    pointsLabel: 'Priorities',
    accents: ['#1D3FBF', '#B3261E', '#0F6B4F', '#5B2A86'],
    uses: { tagline: false, notice: false, facts: false, photo: true, hours: false, pointsTitle: true },
  },
  office: {
    title: 'Constituency office',
    description: 'For an elected representative’s office: what the office helps with, a request form and events.',
    pointsLabel: 'What the office helps with',
    accents: ['#0B5560', '#23427A', '#7A2E3A', '#4B3F72'],
    uses: { tagline: true, notice: true, facts: false, photo: false, hours: true, pointsTitle: false },
  },
};

export function isSiteTemplate(value: unknown): value is SiteTemplate {
  return typeof value === 'string' && (SITE_TEMPLATES as readonly string[]).includes(value);
}

/** The colour a site shows: the stored one when the template offers it, otherwise the template's own. */
export function siteAccent(template: SiteTemplate, accent: unknown): string {
  const accents = SITE_TEMPLATE_INFO[template].accents;
  const wanted = typeof accent === 'string' ? accent.toUpperCase() : '';
  return accents.find((candidate) => candidate === wanted) ?? accents[0] ?? '#1D3FBF';
}

const EMPTY_CONTENT: SiteContent = {
  name: '',
  tagline: '',
  notice: '',
  headline: '',
  intro: '',
  facts: [],
  points_title: '',
  points: [],
  form_title: '',
  form_intro: '',
  updates_title: '',
  updates_intro: '',
  events_title: '',
  shifts_title: '',
  shifts_intro: '',
  giving_title: '',
  giving_text: '',
  giving_button: '',
  address: '',
  hours: '',
  phone: '',
  email: '',
  footer_note: '',
  photo_url: '',
};

/**
 * What a new site of a template starts with. Nothing here states a fact about the organization:
 * addresses, times and contact details start blank, and a blank line is not shown.
 */
export function defaultSiteContent(template: SiteTemplate): SiteContent {
  switch (template) {
    case 'church':
      return {
        ...EMPTY_CONTENT,
        headline: 'Come as you are.',
        intro: 'Everyone is welcome. Join us this week, and stay for coffee afterwards.',
        facts: [
          { label: 'When', value: '' },
          { label: 'Where', value: '' },
          { label: 'Children', value: '' },
        ],
        points_title: 'Your first visit',
        points: [
          { title: 'Wear what you are comfortable in.', text: '' },
          { title: 'Children are welcome in the service.', text: '' },
          { title: 'Someone will meet you at the door and show you around.', text: '' },
        ],
        form_title: 'Plan a visit',
        form_intro: 'Tell us you are coming and we will look out for you.',
        updates_title: 'Get our email',
        events_title: 'This week',
        shifts_title: 'Serve this month',
        shifts_intro: 'Pick a time that suits you. We send a reminder the day before.',
        giving_title: 'Give',
        giving_text: 'Your giving pays for our work in the neighbourhood. You get a receipt by email.',
        giving_button: 'Give now',
      };
    case 'campaign':
      return {
        ...EMPTY_CONTENT,
        intro: 'Add your name and we will tell you how to help.',
        points_title: 'What I will do',
        points: [
          { title: 'Your first priority', text: 'Say in a sentence or two what you will do and who it helps.' },
          { title: 'Your second priority', text: 'Say in a sentence or two what you will do and who it helps.' },
          { title: 'Your third priority', text: 'Say in a sentence or two what you will do and who it helps.' },
        ],
        form_title: 'Count me in',
        updates_title: 'Get campaign news',
        events_title: 'Out with the campaign',
        shifts_title: 'Pick a way to help',
        shifts_intro: 'Elections are won on doorsteps. An hour of your time reaches about twenty neighbours.',
        giving_title: 'Fund the campaign',
        giving_text: 'Small donations pay for signs, flyers and the campaign office. You get a receipt by email.',
        giving_button: 'Donate',
      };
    case 'office':
      return {
        ...EMPTY_CONTENT,
        headline: 'What can our office help you with?',
        intro: 'If you are stuck with a government service, we can look into it for you. It is free and confidential.',
        points: [
          { title: 'A government service', text: 'An application or payment that is late or was refused' },
          { title: 'A letter you do not understand', text: 'We can explain it and say what to do next' },
          { title: 'A local problem', text: 'Something in the neighbourhood that needs attention' },
          { title: 'Something else', text: 'Tell us what happened and we will point you the right way' },
        ],
        form_title: 'Ask the office for help',
        form_intro: 'Send us the details and someone from the office will reply.',
        updates_title: 'Get updates by email',
        events_title: 'Meet us in the community',
        shifts_title: 'Volunteer with us',
        giving_title: 'Give',
        giving_button: 'Give now',
      };
    default: {
      const unknown: never = template;
      return unknown;
    }
  }
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function rows(value: unknown, max: number): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null && !Array.isArray(row))
    .slice(0, max);
}

/** A stored site's texts as a complete, valid `SiteContent`. Anything unknown is dropped. */
export function normSiteContent(raw: unknown): SiteContent {
  const source: Record<string, unknown> =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const max = SITE_TEXT_MAX;
  const limits = SITE_TEXT_LIMITS;
  return {
    name: text(source['name'], limits.name),
    tagline: text(source['tagline'], limits.tagline),
    notice: text(source['notice'], limits.notice),
    headline: text(source['headline'], limits.headline),
    intro: text(source['intro'], limits.intro),
    facts: rows(source['facts'], SITE_FACTS_MAX).map((fact) => ({
      label: text(fact['label'], max.factLabel),
      value: text(fact['value'], max.factValue),
    })),
    points_title: text(source['points_title'], limits.points_title),
    points: rows(source['points'], SITE_POINTS_MAX).map((point) => ({
      title: text(point['title'], max.pointTitle),
      text: text(point['text'], max.pointText),
    })),
    form_title: text(source['form_title'], limits.form_title),
    form_intro: text(source['form_intro'], limits.form_intro),
    updates_title: text(source['updates_title'], limits.updates_title),
    updates_intro: text(source['updates_intro'], limits.updates_intro),
    events_title: text(source['events_title'], limits.events_title),
    shifts_title: text(source['shifts_title'], limits.shifts_title),
    shifts_intro: text(source['shifts_intro'], limits.shifts_intro),
    giving_title: text(source['giving_title'], limits.giving_title),
    giving_text: text(source['giving_text'], limits.giving_text),
    giving_button: text(source['giving_button'], limits.giving_button),
    address: text(source['address'], limits.address),
    hours: text(source['hours'], limits.hours),
    phone: text(source['phone'], limits.phone),
    email: text(source['email'], limits.email),
    footer_note: text(source['footer_note'], limits.footer_note),
    photo_url: text(source['photo_url'], limits.photo_url),
  };
}

/** The site of a workspace as its editor reads and saves it. */
export interface SiteDetail {
  template: SiteTemplate;
  accent: string;
  status: SiteStatus;
  content: SiteContent;
  main_form_id: string | null;
  updates_form_id: string | null;
  donation_form_id: string | null;
  show_events: boolean;
  show_shifts: boolean;
}

/** A form or donation page that a site can show. */
export interface SiteFormChoice {
  id: string;
  name: string;
  /** The address part of its public page. */
  slug: string;
  status: 'draft' | 'published';
  /** A donation page is linked to from the giving section. Any other form is shown on the site itself. */
  isDonation: boolean;
}

/** Everything the editor needs in one read. `site` is null until the first save. */
export interface SiteEditorData {
  site: SiteDetail | null;
  /** The organization's public name, which a site shows where its own name is blank. */
  orgName: string;
  forms: SiteFormChoice[];
}

/** What the public page gets about a published site. */
export interface PublicSite {
  orgName: string;
  tenantSlug: string;
  template: SiteTemplate;
  accent: string;
  content: SiteContent;
  /** The address part of the form shown in the main place, or null when none is open. */
  mainFormSlug: string | null;
  updatesFormSlug: string | null;
  donationSlug: string | null;
  showEvents: boolean;
  showShifts: boolean;
  /**
   * The one address of the site for search engines: the organization's own domain when it has a live
   * one, else its pplforms address. A site opens at several addresses (a former address, both domains)
   * and is listed under this one.
   */
  canonicalUrl: string;
}

/** One upcoming event or volunteer shift as a site lists it. */
export interface SiteListing {
  slug: string;
  name: string;
  description: string | null;
  location_address: string | null;
  start_time: string;
  end_time: string;
}
