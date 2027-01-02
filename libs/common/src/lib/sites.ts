/**
 * The one-page website an organization gets at the root of its public address
 * (`<org>.pplforms.com/`). A site is a template, a colour, and the text of its sections; the
 * forms, events, shifts and donation page shown on it are the organization's own live ones.
 *
 * The public page and the editor preview both read a stored site through `normSiteContent`, so a
 * site saved by an older version still shows.
 */

export const SITE_TEMPLATES = ['church', 'campaign', 'office', 'community', 'issue', 'event'] as const;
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
  quote: 280,
  quoteBy: 80,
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
  /** What someone said, in their own words, and who said it. */
  quote: string;
  quote_by: string;
  /** How to get there: transit, parking, access. */
  directions: string;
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
  quote: SITE_TEXT_MAX.quote,
  quote_by: SITE_TEXT_MAX.quoteBy,
  directions: SITE_TEXT_MAX.paragraph,
  footer_note: SITE_TEXT_MAX.footerNote,
  photo_url: SITE_TEXT_MAX.photoUrl,
};

/**
 * The colours of a site that follow its scheme. A template's style sheet gives each a value for its
 * first scheme; a scheme lists the ones it changes. The names are those of the `--site-*` properties.
 */
export type SiteSchemeColour =
  | 'ink'
  | 'soft'
  | 'ground'
  | 'line'
  | 'band'
  | 'alt'
  | 'alt-ink'
  | 'rule'
  | 'form-btn'
  | 'form-btn-ink'
  | 'band-btn'
  | 'band-btn-ink'
  | 'field-line'
  | 'photo-ground'
  | 'grey';

/**
 * One colour scheme of a template: every colour of the page, chosen together, so that a site looks
 * designed in each one and not recoloured. `sites.spec.ts` holds each to its contrast.
 */
export interface SiteScheme {
  /** The scheme's main colour, and its identity: a site stores this. White text reads on it. */
  accent: string;
  /** What the editor calls it. */
  name: string;
  /** The colour shown beside the accent on the editor's swatch: the one that most sets the scheme apart. */
  second: string;
  colours: Readonly<Partial<Record<SiteSchemeColour, string>>>;
}

export interface SiteTemplateInfo {
  title: string;
  /** Who it is for, in one sentence. */
  description: string;
  /** What the first text under the headline is called in the editor. */
  pointsLabel: string;
  /** The colour schemes a site of this template can have. The first is its own. */
  schemes: readonly SiteScheme[];
  /** The `accent` of each scheme, which is what a site stores. */
  accents: readonly string[];
  /** Which optional texts this template shows, so the editor only asks for those. */
  uses: {
    tagline: boolean;
    notice: boolean;
    facts: boolean;
    photo: boolean;
    hours: boolean;
    pointsTitle: boolean;
    quote: boolean;
    directions: boolean;
  };
}

const CHURCH_SCHEMES: readonly SiteScheme[] = [
  {
    accent: '#2F5D4A',
    name: 'Sage',
    second: '#F2F5F0',
    colours: {
      ink: '#1C2B25',
      soft: '#33443C',
      ground: '#F2F5F0',
      line: '#C9D3C6',
      band: '#1F3A2F',
      'field-line': '#6F8077',
      'photo-ground': '#D5DED3',
    },
  },
  {
    accent: '#3B4F8C',
    name: 'Dusk blue',
    second: '#F1F3F8',
    colours: {
      ink: '#1B2238',
      soft: '#353E58',
      ground: '#F1F3F8',
      line: '#C7CDDD',
      band: '#232F56',
      'field-line': '#6E7894',
      'photo-ground': '#D4D9E8',
    },
  },
  {
    accent: '#7A3B2E',
    name: 'Clay',
    second: '#F8F2EC',
    colours: {
      ink: '#2E1F19',
      soft: '#4A3830',
      ground: '#F8F2EC',
      line: '#DDCDBF',
      band: '#4F2419',
      'field-line': '#8B7466',
      'photo-ground': '#E9DACB',
    },
  },
  {
    accent: '#5B4A86',
    name: 'Plum',
    second: '#F5F2F7',
    colours: {
      ink: '#261D30',
      soft: '#41364D',
      ground: '#F5F2F7',
      line: '#D3CADB',
      band: '#352A52',
      'field-line': '#7C7088',
      'photo-ground': '#DDD5E5',
    },
  },
  {
    accent: '#3D4A52',
    name: 'Stone',
    second: '#F4F4F1',
    colours: {
      ink: '#1E2426',
      soft: '#3A4245',
      ground: '#F4F4F1',
      line: '#CFD1CB',
      band: '#262E33',
      'field-line': '#767C7A',
      'photo-ground': '#DCDDD7',
    },
  },
];

/** A candidate's page is a poster: the main colour fills the top, and a second colour marks what to do. */
const CAMPAIGN_SCHEMES: readonly SiteScheme[] = [
  {
    accent: '#1D3FBF',
    name: 'Blue and gold',
    second: '#FFC93C',
    colours: {
      ink: '#10183A',
      soft: '#2A3358',
      line: '#B9C0DB',
      band: '#10183A',
      alt: '#FFC93C',
      'alt-ink': '#10183A',
    },
  },
  {
    accent: '#B3261E',
    name: 'Red and parchment',
    second: '#F3E3C3',
    colours: {
      ink: '#221518',
      soft: '#43302F',
      line: '#DCC9C4',
      band: '#221518',
      alt: '#F3E3C3',
      'alt-ink': '#221518',
      // Parchment is too faint for a rule or a button on white.
      rule: '#B3261E',
      'form-btn': '#221518',
      'form-btn-ink': '#FFFFFF',
    },
  },
  {
    accent: '#0F6B4F',
    name: 'Green and marigold',
    second: '#F5B83D',
    colours: {
      ink: '#0E2A21',
      soft: '#2A4339',
      line: '#BCD0C7',
      band: '#0E2A21',
      alt: '#F5B83D',
      'alt-ink': '#0E2A21',
    },
  },
  {
    accent: '#5B2A86',
    name: 'Purple and peach',
    second: '#FFBFA3',
    colours: {
      ink: '#23113A',
      soft: '#3E2C57',
      line: '#CFC3DD',
      band: '#23113A',
      alt: '#FFBFA3',
      'alt-ink': '#23113A',
    },
  },
  {
    accent: '#C2410C',
    name: 'Orange and navy',
    second: '#14213D',
    colours: {
      ink: '#14213D',
      soft: '#33405C',
      line: '#C9CEDA',
      band: '#14213D',
      alt: '#14213D',
      'alt-ink': '#FFFFFF',
      // The second colour is the dark band's own, so the button there is white.
      'band-btn': '#FFFFFF',
      'band-btn-ink': '#14213D',
    },
  },
  {
    accent: '#0E6E7A',
    name: 'Teal and sun',
    second: '#FFD166',
    colours: {
      ink: '#0B2830',
      soft: '#29444C',
      line: '#BBD0D4',
      band: '#0B2830',
      alt: '#FFD166',
      'alt-ink': '#0B2830',
    },
  },
  {
    accent: '#16181D',
    name: 'Black and signal red',
    second: '#FF5A36',
    colours: {
      ink: '#16181D',
      soft: '#3A3D45',
      line: '#C9CBD1',
      band: '#16181D',
      alt: '#FF5A36',
      'alt-ink': '#16181D',
    },
  },
];

/** An office's page stays white and plain. The scheme sets the one colour and the greys that go with it. */
const OFFICE_SCHEMES: readonly SiteScheme[] = [
  {
    accent: '#0B5560',
    name: 'Teal',
    second: '#F1F4F5',
    colours: {
      ink: '#16232B',
      soft: '#33444D',
      line: '#C5CFD4',
      band: '#16232B',
      grey: '#F1F4F5',
      'field-line': '#5C6E77',
    },
  },
  {
    accent: '#23427A',
    name: 'Navy',
    second: '#F1F3F7',
    colours: {
      ink: '#161F30',
      soft: '#333E52',
      line: '#C6CDD9',
      band: '#161F30',
      grey: '#F1F3F7',
      'field-line': '#5E6A80',
    },
  },
  {
    accent: '#7A2E3A',
    name: 'Burgundy',
    second: '#F6F2F2',
    colours: {
      ink: '#2A191C',
      soft: '#46343A',
      line: '#D8CACD',
      band: '#2A191C',
      grey: '#F6F2F2',
      'field-line': '#7A666A',
    },
  },
  {
    accent: '#4B3F72',
    name: 'Indigo',
    second: '#F3F2F7',
    colours: {
      ink: '#1E1B2E',
      soft: '#3A364D',
      line: '#CDCADA',
      band: '#1E1B2E',
      grey: '#F3F2F7',
      'field-line': '#69657C',
    },
  },
  {
    accent: '#1F5A3D',
    name: 'Forest',
    second: '#F1F5F2',
    colours: {
      ink: '#16261E',
      soft: '#33453B',
      line: '#C6D3CB',
      band: '#16261E',
      grey: '#F1F5F2',
      'field-line': '#5F7267',
    },
  },
  {
    accent: '#33424D',
    name: 'Slate',
    second: '#F2F4F5',
    colours: {
      ink: '#1A2228',
      soft: '#384248',
      line: '#CBD1D4',
      band: '#1A2228',
      grey: '#F2F4F5',
      'field-line': '#646F75',
    },
  },
];

/**
 * A community organization's page is white, with two colours that take white text: the main one for
 * what a visitor does, and a second for the band of volunteer shifts. `grey` is the pale band.
 */
const COMMUNITY_SCHEMES: readonly SiteScheme[] = [
  {
    accent: '#B8431C',
    name: 'Rust and pine',
    second: '#1F4D3F',
    colours: {
      ink: '#221A2C',
      soft: '#4A4155',
      line: '#DDD6E0',
      band: '#221A2C',
      alt: '#1F4D3F',
      'alt-ink': '#FFFFFF',
      grey: '#FCEFE6',
      'band-btn': '#FFFFFF',
      'band-btn-ink': '#221A2C',
      'field-line': '#8C8296',
    },
  },
  {
    accent: '#A3245B',
    name: 'Berry and teal',
    second: '#0F4C4A',
    colours: {
      ink: '#24161F',
      soft: '#4A3A44',
      line: '#E0D4DA',
      band: '#24161F',
      alt: '#0F4C4A',
      'alt-ink': '#FFFFFF',
      grey: '#FBEDF2',
      'band-btn': '#FFFFFF',
      'band-btn-ink': '#24161F',
      'field-line': '#8E7F87',
    },
  },
  {
    accent: '#1E5A8C',
    name: 'Harbour and brick',
    second: '#7A2E1F',
    colours: {
      ink: '#15202B',
      soft: '#3A4754',
      line: '#D0D9E1',
      band: '#15202B',
      alt: '#7A2E1F',
      'alt-ink': '#FFFFFF',
      grey: '#EAF2F8',
      'band-btn': '#FFFFFF',
      'band-btn-ink': '#15202B',
      'field-line': '#7A8794',
    },
  },
  {
    accent: '#5B3A8C',
    name: 'Violet and forest',
    second: '#1F4D3F',
    colours: {
      ink: '#1F1830',
      soft: '#443C56',
      line: '#D8D2E2',
      band: '#1F1830',
      alt: '#1F4D3F',
      'alt-ink': '#FFFFFF',
      grey: '#F2EEF8',
      'band-btn': '#FFFFFF',
      'band-btn-ink': '#1F1830',
      'field-line': '#857D96',
    },
  },
  {
    accent: '#1F6B4A',
    name: 'Forest and plum',
    second: '#4A2545',
    colours: {
      ink: '#16231D',
      soft: '#3A4A42',
      line: '#CFDAD4',
      band: '#16231D',
      alt: '#4A2545',
      'alt-ink': '#FFFFFF',
      grey: '#EAF4EE',
      'band-btn': '#FFFFFF',
      'band-btn-ink': '#16231D',
      'field-line': '#78877F',
    },
  },
];

/** A single-issue page is a placard: the main colour fills the top, and a bright second colour holds the form. */
const ISSUE_SCHEMES: readonly SiteScheme[] = [
  {
    accent: '#0E5C3A',
    name: 'Green and yellow',
    second: '#FFE45C',
    colours: {
      ink: '#14201A',
      soft: '#3B4A42',
      line: '#C9D3CD',
      band: '#14201A',
      alt: '#FFE45C',
      'alt-ink': '#14201A',
      grey: '#EEF3F0',
    },
  },
  {
    accent: '#A3242B',
    name: 'Red and cream',
    second: '#FFE9B8',
    colours: {
      ink: '#241416',
      soft: '#4A3638',
      line: '#DDCDCE',
      band: '#241416',
      alt: '#FFE9B8',
      'alt-ink': '#241416',
      grey: '#F7F1F1',
    },
  },
  {
    accent: '#1F3F99',
    name: 'Blue and orange',
    second: '#FFB454',
    colours: {
      ink: '#111A33',
      soft: '#363F5C',
      line: '#C8CEDF',
      band: '#111A33',
      alt: '#FFB454',
      'alt-ink': '#111A33',
      grey: '#EFF2F9',
    },
  },
  {
    accent: '#4A2F8A',
    name: 'Purple and mint',
    second: '#9EF0C9',
    colours: {
      ink: '#1B1530',
      soft: '#3F3857',
      line: '#D2CDE0',
      band: '#1B1530',
      alt: '#9EF0C9',
      'alt-ink': '#1B1530',
      grey: '#F2F0F8',
    },
  },
  {
    accent: '#0B5C66',
    name: 'Teal and coral',
    second: '#FFB3A1',
    colours: {
      ink: '#0E2429',
      soft: '#334B51',
      line: '#C5D3D6',
      band: '#0E2429',
      alt: '#FFB3A1',
      'alt-ink': '#0E2429',
      grey: '#EDF4F5',
    },
  },
  {
    accent: '#1A1A1A',
    name: 'Black and yellow',
    second: '#FFD400',
    colours: {
      ink: '#1A1A1A',
      soft: '#424242',
      line: '#CFCFCF',
      band: '#1A1A1A',
      alt: '#FFD400',
      'alt-ink': '#1A1A1A',
      grey: '#F3F3F1',
    },
  },
];

/** An event's page is a poster for one date: the main colour fills the top, and a second marks the date and the button. */
const EVENT_SCHEMES: readonly SiteScheme[] = [
  {
    accent: '#2B2D7C',
    name: 'Indigo and gold',
    second: '#FFB627',
    colours: {
      ink: '#1A1B3A',
      soft: '#45466A',
      line: '#D5D6E6',
      band: '#1A1B3A',
      alt: '#FFB627',
      'alt-ink': '#1A1B3A',
      grey: '#F3F3FA',
      'field-line': '#7C7D9C',
    },
  },
  {
    accent: '#7A1F4A',
    name: 'Plum and apricot',
    second: '#FFC285',
    colours: {
      ink: '#2A1320',
      soft: '#513845',
      line: '#E2D3DA',
      band: '#2A1320',
      alt: '#FFC285',
      'alt-ink': '#2A1320',
      grey: '#F9F1F4',
      'field-line': '#917C86',
    },
  },
  {
    accent: '#0E5A52',
    name: 'Teal and lime',
    second: '#D7F26B',
    colours: {
      ink: '#0E2623',
      soft: '#34504C',
      line: '#C8D8D5',
      band: '#0E2623',
      alt: '#D7F26B',
      'alt-ink': '#0E2623',
      grey: '#EEF5F4',
      'field-line': '#73898A',
    },
  },
  {
    accent: '#8A3A12',
    name: 'Rust and cream',
    second: '#FFE3B0',
    colours: {
      ink: '#2A170C',
      soft: '#523B2E',
      line: '#E3D5CB',
      band: '#2A170C',
      alt: '#FFE3B0',
      'alt-ink': '#2A170C',
      grey: '#FAF3EE',
      'field-line': '#93806F',
    },
  },
  {
    accent: '#14213D',
    name: 'Midnight and coral',
    second: '#FF7A59',
    colours: {
      ink: '#14213D',
      soft: '#3B4763',
      line: '#CDD2DE',
      band: '#0C1427',
      alt: '#FF7A59',
      'alt-ink': '#14213D',
      grey: '#F1F3F8',
      'field-line': '#79839B',
    },
  },
  {
    accent: '#1F5A3D',
    name: 'Forest and gold',
    second: '#FFC83D',
    colours: {
      ink: '#14261C',
      soft: '#3A4D42',
      line: '#CCD9D1',
      band: '#14261C',
      alt: '#FFC83D',
      'alt-ink': '#14261C',
      grey: '#EFF5F1',
      'field-line': '#76887D',
    },
  },
];

const accentsOf = (schemes: readonly SiteScheme[]): readonly string[] => schemes.map((scheme) => scheme.accent);

export const SITE_TEMPLATE_INFO: Readonly<Record<SiteTemplate, SiteTemplateInfo>> = {
  church: {
    title: 'Congregation',
    description: 'For a church or other place of worship: service times, a visit form, giving and ways to serve.',
    pointsLabel: 'What to expect',
    schemes: CHURCH_SCHEMES,
    accents: accentsOf(CHURCH_SCHEMES),
    uses: {
      tagline: false,
      notice: false,
      facts: true,
      photo: true,
      hours: true,
      pointsTitle: true,
      quote: false,
      directions: false,
    },
  },
  campaign: {
    title: 'Candidate',
    description: 'For someone running for office: a supporter sign-up, the platform, events and donations.',
    pointsLabel: 'Priorities',
    schemes: CAMPAIGN_SCHEMES,
    accents: accentsOf(CAMPAIGN_SCHEMES),
    uses: {
      tagline: false,
      notice: false,
      facts: false,
      photo: true,
      hours: false,
      pointsTitle: true,
      quote: false,
      directions: false,
    },
  },
  office: {
    title: 'Constituency office',
    description: 'For an elected representative’s office: what the office helps with, a request form and events.',
    pointsLabel: 'What the office helps with',
    schemes: OFFICE_SCHEMES,
    accents: accentsOf(OFFICE_SCHEMES),
    uses: {
      tagline: true,
      notice: true,
      facts: false,
      photo: false,
      hours: true,
      pointsTitle: false,
      quote: false,
      directions: false,
    },
  },
  community: {
    title: 'Community organization',
    description: 'For a non-profit, charity or association: what you do, a request form, volunteer shifts and giving.',
    pointsLabel: 'What you do',
    schemes: COMMUNITY_SCHEMES,
    accents: accentsOf(COMMUNITY_SCHEMES),
    uses: {
      tagline: false,
      notice: false,
      facts: false,
      photo: true,
      hours: true,
      pointsTitle: true,
      quote: false,
      directions: false,
    },
  },
  issue: {
    title: 'Single-issue campaign',
    description: 'For one cause: a petition or pledge form at the top, the reasons, key dates and ways to help.',
    pointsLabel: 'Reasons',
    schemes: ISSUE_SCHEMES,
    accents: accentsOf(ISSUE_SCHEMES),
    uses: {
      tagline: false,
      notice: false,
      facts: false,
      photo: true,
      hours: false,
      pointsTitle: true,
      quote: true,
      directions: false,
    },
  },
  event: {
    title: 'Event',
    description: 'For one occasion: its date at the top with an RSVP form, the schedule and how to get there.',
    pointsLabel: 'Schedule',
    schemes: EVENT_SCHEMES,
    accents: accentsOf(EVENT_SCHEMES),
    uses: {
      tagline: false,
      notice: false,
      facts: true,
      photo: true,
      hours: false,
      pointsTitle: true,
      quote: false,
      directions: true,
    },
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

/** The scheme a site shows: the one of its stored colour, otherwise the template's own. */
export function siteScheme(template: SiteTemplate, accent: unknown): SiteScheme {
  const { schemes } = SITE_TEMPLATE_INFO[template];
  const wanted = siteAccent(template, accent);
  const found = schemes.find((scheme) => scheme.accent === wanted) ?? schemes[0];
  // Every template has a scheme: `sites.spec.ts` holds that.
  return found ?? { accent: wanted, name: '', second: '#FFFFFF', colours: {} };
}

/** A scheme as the custom properties its page is drawn with: `--site-accent`, `--site-ink` and so on. */
export function siteSchemeStyle(scheme: SiteScheme): Record<string, string> {
  const style: Record<string, string> = { '--site-accent': scheme.accent };
  for (const [name, value] of Object.entries(scheme.colours)) style[`--site-${name}`] = value;
  return style;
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
  quote: '',
  quote_by: '',
  directions: '',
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
    case 'community':
      return {
        ...EMPTY_CONTENT,
        intro: 'Say in a sentence or two who you are and who you help.',
        points_title: 'What we do',
        points: [
          { title: 'Your first programme', text: 'Say what it is, who it is for and when it runs.' },
          { title: 'Your second programme', text: 'Say what it is, who it is for and when it runs.' },
          { title: 'Your third programme', text: 'Say what it is, who it is for and when it runs.' },
        ],
        form_title: 'Ask for help',
        form_intro: 'Tell us what you need and someone will get back to you. What you tell us stays with us.',
        updates_title: 'Get our news',
        events_title: 'Coming up',
        shifts_title: 'Lend a hand',
        shifts_intro: 'Pick a shift. No experience needed, and you can bring a friend.',
        giving_title: 'Give',
        giving_text: 'Your gift pays for our work. You get a receipt by email.',
        giving_button: 'Give online',
      };
    case 'issue':
      return {
        ...EMPTY_CONTENT,
        intro: 'Say what is being decided, by whom and when. Then ask people to add their name.',
        points_title: 'Why it matters',
        points: [
          { title: 'Your first reason', text: 'One or two sentences, with a fact people can check.' },
          { title: 'Your second reason', text: 'One or two sentences, with a fact people can check.' },
          { title: 'Your third reason', text: 'One or two sentences, with a fact people can check.' },
        ],
        form_title: 'Add your name',
        updates_title: 'Get campaign news',
        events_title: 'What happens next',
        shifts_title: 'Help out',
        shifts_intro: 'Pick a time that suits you. We show you what to do.',
        giving_title: 'Chip in',
        giving_text: 'Donations pay for printing and signs. You get a receipt by email.',
        giving_button: 'Chip in',
      };
    case 'event':
      return {
        ...EMPTY_CONTENT,
        intro: 'Say in a sentence or two what is happening and who it is for.',
        facts: [
          { label: 'When', value: '' },
          { label: 'Where', value: '' },
          { label: 'Cost', value: '' },
        ],
        points_title: 'The day',
        points: [
          { title: 'A time', text: 'What happens then.' },
          { title: 'A time', text: 'What happens then.' },
          { title: 'A time', text: 'What happens then.' },
        ],
        form_title: 'Save my seat',
        updates_title: 'Hear about the next one',
        events_title: 'More dates',
        shifts_title: 'Help on the day',
        shifts_intro: 'Pick a job. We show you what to do.',
        giving_title: 'Help pay for it',
        giving_button: 'Give',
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
    quote: text(source['quote'], limits.quote),
    quote_by: text(source['quote_by'], limits.quote_by),
    directions: text(source['directions'], limits.directions),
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
  /** The random word of the private preview link, or null while the link is off. */
  previewToken: string | null;
}

/** The name the private preview link carries its word under: `https://<address>/?preview=<word>`. */
export const SITE_PREVIEW_PARAM = 'preview';

/** The same name, for every page that has a private preview link (a website, a form). */
export const PREVIEW_LINK_PARAM = SITE_PREVIEW_PARAM;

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
