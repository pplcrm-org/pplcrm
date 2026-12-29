import type { HelpCategory } from './help-types';

/** Display order of the help center's categories. */
export const HELP_CATEGORIES: HelpCategory[] = [
  {
    id: 'getting-started',
    label: 'Getting started',
    blurb: 'Find your way around pplCRM, search for records and use keyboard shortcuts.',
    icon: 'map',
  },
  {
    id: 'contacts',
    label: 'People & relationships',
    blurb: 'Add people, update household information and manage companies and teams.',
    icon: 'identification',
  },
  {
    id: 'grids',
    label: 'Grids & data entry',
    blurb: 'Edit records, filter results and update several rows at once.',
    icon: 'table-cells',
  },
  {
    id: 'segmentation',
    label: 'Tags, issues & lists',
    blurb: 'Organize contacts by tag or issue and build mailing lists.',
    icon: 'label',
  },
  {
    id: 'outreach',
    label: 'Newsletters & email',
    blurb: 'Send newsletters, manage incoming email and set up automations.',
    icon: 'megaphone',
  },
  {
    id: 'engagement',
    label: 'Donations, events & forms',
    blurb: 'Collect donations, manage events and forms, and organize volunteer shifts and canvassing.',
    icon: 'currency-dollar',
  },
  {
    id: 'productivity',
    label: 'Tasks & files',
    blurb: 'Assign tasks, set due dates and attach files to records.',
    icon: 'task',
  },
  {
    id: 'data',
    label: 'Import, export & data quality',
    blurb: 'Import and export CSV files, review duplicates and match addresses to districts.',
    icon: 'arrow-up-tray',
  },
  {
    id: 'admin',
    label: 'Account & administration',
    blurb: 'Manage user access, workspace settings and campaign boundaries.',
    icon: 'cog-6-tooth',
  },
];
