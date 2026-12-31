/**
 * Copy for the /switch hub and the four /switch/<tool> migration guides.
 *
 * Every claim here is bounded by what the CSV import wizard actually does
 * (people/companies/households/tasks, merge-by-email,
 * tags + one list, the DNS/disposable email check-up) — see
 * `libs/uxcommon/src/components/csv-import/persons-field-mapping.ts` for
 * which header spellings auto-match. Two limits are stated deliberately and
 * must stay stated: giving history has no bulk import, and no import writes
 * newsletter consent. Do not soften either without the product changing first.
 *
 * Deliberately NO row numbers (operator decision 2026-08-05): the per-file row
 * cap is per plan and is stated only in-app (the wizard shows the workspace's
 * own limit; the import job's failure message names it). The site says only
 * that a very large list can be split and imported in parts — do not
 * reintroduce a numeric cap here.
 */

export type SwitchSlug = 'breeze' | 'planning-center' | 'nationbuilder' | 'mailchimp';

export interface SwitchMappingRow {
  readonly theirs: string;
  readonly lands: string;
  readonly note?: string;
}

export interface SwitchLimit {
  readonly title: string;
  readonly body: string;
}

export interface SwitchGuide {
  readonly slug: SwitchSlug;
  readonly name: string;
  /** Short category label for the hub card and the guide eyebrow. */
  readonly kind: string;
  /** One-liner on the hub card. */
  readonly hubLine: string;
  /** Paragraph under the guide page's H1. */
  readonly heroSub: string;
  /** "Get your file out" steps, in order. */
  readonly exportSteps: readonly string[];
  readonly mappings: readonly SwitchMappingRow[];
  /** The honest section: what stays behind, stated plainly. */
  readonly limits: readonly SwitchLimit[];
}

/** The four wizard steps, shared verbatim by the hub and every guide. */
export const WIZARD_STEPS: readonly { title: string; body: string }[] = [
  {
    title: 'Upload',
    body: 'Choose People in Import CSV. Include a header row and split files above your plan’s limit.',
  },
  { title: 'Map columns', body: 'Check the suggested fields. Columns without a match are skipped.' },
  {
    title: 'Review duplicates',
    body: 'For matching emails, choose to fill blank fields, skip the row or create a new record.',
  },
  {
    title: 'Import',
    body: 'Confirm the import, check a few records and download any skipped rows to see why they failed.',
  },
];

export const EMAIL_CHECK =
  'pplCRM checks email domains and suppresses addresses that fail its mail or disposable-domain checks. These checks cannot confirm individual mailboxes or consent.';

const SUBSCRIPTION_LIMIT: SwitchLimit = {
  title: 'Newsletter consent',
  body: 'Importing a person does not subscribe them unless you confirm that everyone in the file agreed to get email from you. You can also record permission one person at a time, or use an opt-in form on Grassroots or Movement. Keep your original consent records.',
};

const GIVING_LIMIT: SwitchLimit = {
  title: 'Giving history',
  body: 'Keep a separate archive of donations and receipts. There is no bulk gift import. Grassroots and Movement support individual gift entry and online donations.',
};

const CONTACT_FIELDS: readonly SwitchMappingRow[] = [
  { theirs: 'First and last names', lands: 'Name', note: 'Use separate columns.' },
  { theirs: 'Email', lands: 'Email address', note: 'Check shared family addresses before merging.' },
  { theirs: 'Mobile or cell phone', lands: 'Mobile number' },
];

const ADDRESS: SwitchMappingRow = {
  theirs: 'Street, city, province or state, postal or ZIP code',
  lands: 'Household address',
  note: 'Include unit numbers so people in different apartments have distinct addresses.',
};

const TAGS: SwitchMappingRow = {
  theirs: 'Tags',
  lands: 'Person tags',
  note: 'Separate multiple tags with commas.',
};

const NOTES: SwitchMappingRow = {
  theirs: 'Notes',
  lands: 'Person notes',
  note: 'Review sensitive details before including them.',
};

export const SWITCH_GUIDES: readonly SwitchGuide[] = [
  {
    slug: 'breeze',
    name: 'Breeze',
    kind: 'Church management',
    hubLine: 'Group people by address and keep family phone numbers.',
    heroSub: 'Prepare a CSV of members and their household details. Keep donation records separately.',
    exportSteps: [
      'Start with one row per person. Repeat the home address on each family member’s row.',
      'Separate home and mobile numbers. Keep only the profile details you need.',
      'Save the spreadsheet as a CSV with column headings.',
    ],
    mappings: [
      ...CONTACT_FIELDS,
      { theirs: 'Home phone', lands: 'Person home phone' },
      ADDRESS,
      TAGS,
      NOTES,
      {
        theirs: 'Custom profile fields',
        lands: 'No direct match',
        note: 'Consider tags for groups you need to filter.',
      },
    ],
    limits: [GIVING_LIMIT, SUBSCRIPTION_LIMIT],
  },
  {
    slug: 'planning-center',
    name: 'Planning Center',
    kind: 'Church management',
    hubLine: 'Use tags for campuses and ministries. Review what happens to schedules and giving records.',
    heroSub: 'Import member details and households. You can also turn group names into tags.',
    exportSteps: [
      'Prepare a CSV of the people you want in the directory.',
      'Use one row per person with separate name and address fields.',
      'Combine campus and ministry names into a comma-separated Tags column.',
    ],
    mappings: [
      ...CONTACT_FIELDS,
      ADDRESS,
      { theirs: 'Campus or ministry', lands: 'Person tags', note: 'Map your combined column to Tags.' },
      NOTES,
    ],
    limits: [
      GIVING_LIMIT,
      {
        title: 'Service plans and schedules',
        body: 'Keep rosters and service plans separately. The contact import does not create schedules or events.',
      },
      SUBSCRIPTION_LIMIT,
    ],
  },
  {
    slug: 'nationbuilder',
    name: 'NationBuilder',
    kind: 'Campaigns',
    hubLine: 'Match voter addresses, district columns and tags to campaign records.',
    heroSub:
      'Import campaign contacts with district data. Use a dedicated campaign workspace and exclude constituency office records.',
    exportSteps: [
      'Choose the records you have permission to use for this campaign.',
      'Prepare a CSV with separate columns for address, unit, district and precinct.',
      'Keep any original voting history, support levels and consent records in a separate archive.',
    ],
    mappings: [
      ...CONTACT_FIELDS,
      {
        theirs: 'Address fields with a primary_ prefix',
        lands: 'Household address',
        note: 'Choose the street, city, state and ZIP fields manually.',
      },
      {
        theirs: 'District, ward, precinct',
        lands: 'Electoral areas',
        note: 'Review the suggested matches. Assign SD and HD manually.',
      },
      { theirs: 'tag_list', lands: 'Person tags', note: 'Choose Tags and separate values with commas.' },
      NOTES,
    ],
    limits: [
      {
        title: 'Support levels and voting history',
        body: 'The contact importer skips these fields. Record support and voting status for the current campaign in pplCRM.',
      },
      GIVING_LIMIT,
      SUBSCRIPTION_LIMIT,
    ],
  },
  {
    slug: 'mailchimp',
    name: 'Mailchimp',
    kind: 'Email marketing',
    hubLine: 'Prepare contacts and tags, then review consent before sending a newsletter.',
    heroSub:
      'A CSV can bring your contacts into pplCRM. Plan how to handle subscriptions and address suppressions before importing.',
    exportSteps: [
      'Start with a CSV of people who have opted in. Exclude unsubscribed and cleaned addresses.',
      'Check that each person has an individual row. Keep email addresses and tags in separate columns.',
      'Save a copy of your opt-in history and suppression list outside the import file.',
    ],
    mappings: [
      ...CONTACT_FIELDS,
      { theirs: 'Address', lands: 'Street address', note: 'Separate city, region and postal code before importing.' },
      TAGS,
      { theirs: 'Subscription status, opt-in dates and ratings', lands: 'No direct match' },
    ],
    limits: [
      SUBSCRIPTION_LIMIT,
      {
        title: 'Unsubscribes and suppressions',
        body: 'The CSV import cannot apply a suppression list. Check existing contacts against your exclusions before sending.',
      },
      {
        title: 'Newsletter history',
        body: 'Archive past newsletters and reports separately. Opens and clicks do not transfer.',
      },
    ],
  },
];

/** Guide for the slug, falling back to the first guide on an unknown slug. */
export function switchGuideBySlug(slug: string): SwitchGuide {
  const guide = SWITCH_GUIDES.find((g) => g.slug === slug) ?? SWITCH_GUIDES.at(0);
  if (!guide) throw new Error('SWITCH_GUIDES is empty');
  return guide;
}
