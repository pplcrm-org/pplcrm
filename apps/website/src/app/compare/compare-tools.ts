/**
 * The products that have a comparison page. Kept apart from the comparison itself because the
 * routes and the sitemap need only this list. `shortName` is for the middle of a sentence.
 */
export const COMPARE_TOOLS = [
  {
    slug: 'nationbuilder',
    name: 'NationBuilder',
    shortName: 'NationBuilder',
    href: '/compare/nationbuilder',
    moving: '/switch/nationbuilder',
    kind: 'Campaigns and advocacy',
    description:
      'Compare pplCRM and NationBuilder feature by feature: canvassing, electoral districts, email, donations, websites, plans and limits.',
  },
  {
    slug: 'mailchimp',
    name: 'Mailchimp',
    shortName: 'Mailchimp',
    href: '/compare/mailchimp',
    moving: '/switch/mailchimp',
    kind: 'Email marketing',
    description:
      'Compare pplCRM and Mailchimp feature by feature: newsletters, automations, contact billing, households, donations and events.',
  },
  {
    slug: 'hubspot',
    name: 'HubSpot',
    shortName: 'HubSpot',
    href: '/compare/hubspot',
    moving: '/switch',
    kind: 'Sales, marketing and service',
    description:
      'Compare pplCRM and HubSpot feature by feature: contacts, shared inbox, casework, email, donations, volunteers and canvassing.',
  },
  {
    slug: 'planning-center',
    name: 'Planning Center',
    shortName: 'Planning Center',
    href: '/compare/planning-center',
    moving: '/switch/planning-center',
    kind: 'Church management',
    description:
      'Compare pplCRM and Planning Center feature by feature: families, giving, check-in, groups, volunteers, email and visits.',
  },
  {
    slug: 'breeze',
    // Sold as Tithely Church Management since November 2025. Existing customers still search for Breeze.
    name: 'Tithely (was Breeze)',
    shortName: 'Tithely',
    href: '/compare/breeze',
    moving: '/switch/breeze',
    kind: 'Church management',
    description:
      'Compare pplCRM and Tithely Church Management, formerly Breeze, feature by feature: families, giving, check-in, volunteers, email, forms and visits.',
  },
  {
    slug: 'ecanvasser',
    name: 'Ecanvasser',
    shortName: 'Ecanvasser',
    href: '/compare/ecanvasser',
    moving: '/switch',
    kind: 'Canvassing',
    description:
      'Compare pplCRM and Ecanvasser feature by feature: turfs, walk lists, offline canvassing, lawn signs, newsletters and the price of a season.',
  },
  {
    slug: 'help-scout',
    name: 'Help Scout',
    shortName: 'Help Scout',
    href: '/compare/help-scout',
    moving: '/switch',
    kind: 'Shared inbox',
    description:
      'Compare pplCRM and Help Scout feature by feature: shared inbox, casework, response-time targets, contact history, newsletters and price.',
  },
] as const;

export type CompareSlug = (typeof COMPARE_TOOLS)[number]['slug'];
export type CompareTool = (typeof COMPARE_TOOLS)[number];

export function compareToolBySlug(slug: string): CompareTool {
  const tool = COMPARE_TOOLS.find((candidate) => candidate.slug === slug);
  if (!tool) throw new Error(`There is no comparison page for "${slug}".`);
  return tool;
}
