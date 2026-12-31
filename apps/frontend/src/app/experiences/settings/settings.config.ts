import { DEFAULT_CURRENCY, DEFAULT_TIMEZONE, WORKSPACE_CURRENCIES, WORKSPACE_CURRENCY_LABELS } from '@common';
import type { PcIconNameType } from '@icons/icons.index';

export type SettingsFieldType =
  | 'text'
  | 'textarea'
  | 'email'
  | 'tel'
  | 'number'
  | 'select'
  | 'toggle'
  | 'password'
  | 'url'
  | 'date'
  | 'time'
  | 'day-toggles';

export interface SettingsOptionConfig {
  label: string;
  value: string;
}

export interface SettingsFieldConfig {
  key: string;
  label: string;
  type: SettingsFieldType;
  placeholder?: string;
  helper?: string;
  options?: SettingsOptionConfig[];
  defaultValue?: unknown;
  /** Span both columns of the section grid (textareas always do). */
  fullWidth?: boolean;
}

export interface SettingsSectionConfig {
  id: string;
  title: string;
  description: string;
  icon: PcIconNameType;
  fields: SettingsFieldConfig[];
}

/** One labeled cluster of sidebar nav items. */
export interface SettingsNavGroup {
  label: string | null;
  /** Section ids in display order — may mix form-driven (SETTINGS_SECTIONS)
   *  and self-saving custom sections (CUSTOM_SECTIONS in settings-page.ts). */
  ids: string[];
}

export const WORKSPACE_NAV_GROUPS: SettingsNavGroup[] = [
  {
    label: 'Workspace',
    ids: ['organization', 'modules', 'campaigns', 'boundaries', 'custom-fields', 'access', 'data'],
  },
  { label: 'Email', ids: ['communications', 'email-sync', 'domains'] },
  { label: 'Features', ids: ['sla', 'donations', 'app'] },
  { label: 'Plan & account', ids: ['storage', 'billing', 'api-keys', 'account'] },
];

// There is no personal nav any more. Notifications, theme and passkeys live in the avatar-menu
// dialog (`personal-settings-dialog`), which is the surface users actually find; the parallel
// /settings page rendered the same toggles from a second hand-maintained list and drifted from
// it. Appearance's two keys were never personal at all — they are tenant defaults, so they moved
// to Workspace → Organization, where saving them does not need an admin-only call from a page
// captioned "nothing here affects teammates".

/**
 * Every IANA zone the runtime knows, so a workspace anywhere can find itself. Built once at
 * module load; `supportedValuesOf` is absent on older engines, hence the fallback to the
 * browser's own zone plus the default.
 */
const TIMEZONE_OPTIONS: SettingsOptionConfig[] = (() => {
  const zones =
    typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : [...new Set([Intl.DateTimeFormat().resolvedOptions().timeZone, DEFAULT_TIMEZONE])];
  return zones.map((zone) => ({ label: zone.replace(/_/g, ' '), value: zone }));
})();

const CURRENCY_OPTIONS: SettingsOptionConfig[] = WORKSPACE_CURRENCIES.map((code) => ({
  label: WORKSPACE_CURRENCY_LABELS[code],
  value: code,
}));

export const SETTINGS_SECTIONS: SettingsSectionConfig[] = [
  {
    id: 'organization',
    title: 'Organization',
    description: 'Organization name, contact details and defaults.',
    icon: 'cog-6-tooth',
    fields: [
      {
        key: 'organization.name',
        label: 'Organization name',
        type: 'text',
        placeholder: 'pplCRM',
        defaultValue: '',
      },
      {
        key: 'organization.contact_email',
        label: 'Primary contact email',
        type: 'email',
        placeholder: 'hello@example.com',
        defaultValue: '',
      },
      {
        key: 'organization.phone',
        label: 'Contact phone',
        type: 'tel',
        placeholder: '(555) 555-1234',
        defaultValue: '',
      },
      {
        key: 'organization.address',
        label: 'Mailing address',
        type: 'textarea',
        placeholder: '123 Main St, Springfield, USA',
        defaultValue: '',
      },
      {
        key: 'organization.timezone',
        label: 'Time zone',
        type: 'select',
        defaultValue: DEFAULT_TIMEZONE,
        options: TIMEZONE_OPTIONS,
        helper:
          'Decides what “9am” means for service levels, working hours, event times, and dates shown across the app, and which day a door knock counts under in canvassing figures.',
      },
      {
        key: 'organization.currency',
        label: 'Currency',
        type: 'select',
        defaultValue: DEFAULT_CURRENCY,
        options: CURRENCY_OPTIONS,
        helper:
          'Used for donations, pledges and event prices: what donors are charged and what you see. You can change it only while the workspace has no gifts or monthly gifts in the current currency.',
      },
      {
        key: 'appearance.date_format',
        label: 'Date format',
        type: 'select',
        defaultValue: 'MMMM d, yyyy',
        options: [
          { label: 'January 10, 2025', value: 'MMMM d, yyyy' },
          { label: '01/10/2025', value: 'MM/dd/yyyy' },
          { label: '10/01/2025', value: 'dd/MM/yyyy' },
        ],
      },
      {
        key: 'appearance.theme',
        label: 'Default theme',
        type: 'select',
        defaultValue: 'system',
        options: [
          { label: 'System', value: 'system' },
          { label: 'Light', value: 'light' },
          { label: 'Dark', value: 'dark' },
        ],
        helper: 'The starting theme for everyone in this workspace. Anyone who picks their own theme keeps it.',
      },
    ],
  },
  {
    id: 'data',
    title: 'Data & duplicates',
    description: 'Check your household addresses for duplicates again.',
    icon: 'document-duplicate',
    // No stored settings — duplicate matching has no thresholds to tune. The section exists
    // to give the address-fingerprint recompute tool (rendered from settings-page.html) a home;
    // it was previously gated on this section id while no such section was registered.
    fields: [],
  },
  {
    id: 'app',
    title: 'Companion apps',
    description: 'How the volunteer-facing apps behave for your organization.',
    icon: 'wrench-screwdriver',
    fields: [
      {
        key: 'app.canvass_volunteer_roam',
        label: 'Which turfs a canvasser can see',
        type: 'select',
        defaultValue: 'campaign',
        fullWidth: true,
        options: [
          { label: 'Any turf in their campaign. They pick their own.', value: 'campaign' },
          { label: 'Only turfs you assign them.', value: 'assigned' },
        ],
        helper:
          'This decides what an approved canvasser can see, not just what you hand them. On “any turf in their campaign” they get a turf picker in the app: they can start on an unclaimed turf, join one someone else is already walking, and switch between turfs mid-shift without you sending a new link. They never leave the campaigns you have already placed them in, and they still need your one-time approval first. Choose “only turfs you assign them” if you would rather place every canvasser by hand. You can override this for one person from Approvals.',
      },
    ],
  },
  {
    id: 'communications',
    title: 'Communications',
    description: 'Who your emails come from, and what stands at the bottom of them.',
    icon: 'envelope',
    fields: [
      {
        key: 'communications.default_from_name',
        label: 'Default from name',
        type: 'text',
        placeholder: 'pplCRM Team',
        defaultValue: '',
      },
      {
        key: 'communications.default_from_email',
        label: 'Default from email',
        type: 'select',
        defaultValue: '',
        options: [],
      },
      {
        key: 'communications.reply_to',
        label: 'Reply-to email',
        type: 'select',
        defaultValue: '',
        options: [],
      },
      {
        key: 'communications.footer_disclaimer',
        label: 'Email footer disclaimer',
        type: 'textarea',
        placeholder: 'Paid for by pplCRM Campaign…',
        defaultValue: '',
        helper: 'Appended to the bottom of every newsletter, above the unsubscribe link.',
      },
      {
        key: 'communications.double_opt_in',
        label: 'Require double opt-in',
        type: 'toggle',
        defaultValue: false,
        helper: 'Require new web-form subscribers to confirm via email before they receive newsletters.',
      },
    ],
  },
  {
    id: 'access',
    title: 'Teams & access',
    description: 'Default role for new invites, and whether everyone must use two-factor authentication.',
    icon: 'user-group',
    fields: [
      {
        key: 'access.default_role',
        label: 'Default invite role',
        type: 'select',
        // Values are AUTH_ROLES, not the labels. 'Editor' is the label for the `user` role
        // (AUTH_ROLE_LABELS in libs/common/src/lib/auth.ts) — storing 'editor' here writes a
        // role no permission check recognises.
        defaultValue: 'user',
        options: [
          { label: 'Viewer', value: 'viewer' },
          { label: 'Editor', value: 'user' },
          { label: 'Admin', value: 'admin' },
        ],
      },
      {
        key: 'access.mfa_required',
        label: 'Require two-factor authentication for everyone',
        type: 'toggle',
        defaultValue: false,
        helper:
          'Force email verification codes for every user signing in from a new device or location. To turn this off, you enter your password or use a passkey.',
      },
    ],
  },

  {
    id: 'sla',
    title: 'Service levels',
    description:
      'How quickly your team should answer emails and close tasks, the days and hours that count, and when the dashboard shows a warning.',
    icon: 'clock',
    fields: [
      {
        key: 'sla.tasks_hours',
        label: 'Resolution target for tasks (working hours)',
        type: 'number',
        defaultValue: 24,
        helper: 'A task still open after this many working hours is past its target.',
      },
      {
        key: 'sla.emails_hours',
        label: 'Response target for emails (working hours)',
        type: 'number',
        defaultValue: 24,
        helper: 'An email without a reply after this many working hours is past its target.',
      },
      {
        key: 'sla.email_warning_threshold',
        label: 'Warning at this many overdue emails',
        type: 'number',
        defaultValue: 1,
        helper: 'The dashboard shows a warning (yellow) from this number of open emails past their target.',
      },
      {
        key: 'sla.email_critical_threshold',
        label: 'Critical at this many overdue emails',
        type: 'number',
        defaultValue: 4,
        helper: 'The dashboard shows a critical status (red) from this number of open emails past their target.',
      },
      {
        key: 'sla.task_warning_threshold',
        label: 'Warning at this many overdue tasks',
        type: 'number',
        defaultValue: 1,
        helper: 'The dashboard shows a warning (yellow) from this number of open tasks past their target.',
      },
      {
        key: 'sla.task_critical_threshold',
        label: 'Critical at this many overdue tasks',
        type: 'number',
        defaultValue: 4,
        helper: 'The dashboard shows a critical status (red) from this number of open tasks past their target.',
      },
      {
        key: 'sla.working_days',
        label: 'Working days',
        type: 'day-toggles',
        defaultValue: '1,2,3,4,5',
        helper: 'Days of the week that count towards both targets.',
      },
      {
        key: 'sla.working_hours_start',
        label: 'Working hours start',
        type: 'time',
        defaultValue: '09:00',
        helper: 'Beginning of the business day for working time tracking.',
      },
      {
        key: 'sla.working_hours_end',
        label: 'Working hours end',
        type: 'time',
        defaultValue: '17:00',
        helper:
          'End of the business day for working time tracking. An end that is not later than the start is on the next day.',
      },
    ],
  },
];

/** Self-saving sections rendered outside the config-driven form flow. One entry
 *  drives the settings page's nav button and content shell — and the command
 *  palette's "Workspace → …" actions — so the surfaces can never drift apart. */
export interface CustomSectionConfig {
  description: string;
  icon: PcIconNameType;
  id: string;
  title: string;
}

export const CUSTOM_SECTIONS: CustomSectionConfig[] = [
  {
    id: 'modules',
    icon: 'adjustments-horizontal',
    title: 'Modules',
    description:
      'What kind of organization this is, and which optional modules appear in your sidebar. Turning one off never deletes anything.',
  },
  {
    id: 'campaigns',
    icon: 'square-3-stack-3d',
    title: 'Campaigns',
    description:
      'Separate working contexts (your permanent office plus election campaigns) that share one contact list. Admins manage them and assign users to them.',
  },
  {
    id: 'boundaries',
    icon: 'map',
    title: 'Boundaries',
    description:
      'The maps your households are matched against: wards, ridings, districts, precincts, or your own organizing areas. Import the names you already have, upload a published GeoJSON file, or draw the areas yourself.',
  },
  {
    id: 'custom-fields',
    icon: 'identification',
    title: 'Custom fields',
    description:
      'Your own fields on every person: a membership number, a renewal date, a T-shirt size. They can be columns in People, rules in a list, and part of every import and export.',
  },
  {
    id: 'email-sync',
    icon: 'envelope',
    title: 'Email sync',
    description:
      'Connect your email provider to automatically sync incoming and outgoing emails into your pplCRM inbox.',
  },
  {
    id: 'domains',
    icon: 'globe-americas',
    title: 'Domain verification',
    description: 'Configure DNS verification records (SPF, DKIM, DMARC) so you can send emails from your own domain.',
  },
  {
    id: 'donations',
    icon: 'currency-dollar',
    title: 'Donations',
    description: 'Your Stripe account, donation limits, who may give, tax credit tiers and receipts.',
  },
  {
    id: 'storage',
    icon: 'archive-box',
    title: 'Storage',
    description: 'Plan quota, usage, and the files taking up the most space.',
  },
  {
    id: 'billing',
    icon: 'credit-card',
    title: 'Billing',
    description: 'Your plan, invoices and payment method.',
  },
  {
    id: 'account',
    icon: 'user-circle',
    title: 'Account',
    description: 'Manage your organization account: pause billing or permanently delete all data.',
  },
  {
    id: 'api-keys',
    icon: 'lock-closed',
    title: 'API keys',
    description: 'One key for server-side integrations: submit forms, RSVPs, and signups, or connect Zapier.',
  },
];
