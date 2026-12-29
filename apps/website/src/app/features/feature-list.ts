/** One feature page: its name in the menus and the text that describes it on other pages. */
export interface FeatureSummary {
  readonly icon: string;
  readonly title: string;
  /** Shorter name for the menus. */
  readonly menu: string;
  readonly href: `/${string}`;
  readonly body: string;
}

export interface FeatureGroup {
  readonly label: string;
  readonly features: readonly FeatureSummary[];
}

/** Every feature page, in menu order. Shared by the menus, the routes and the static site generator. */
export const FEATURE_GROUPS = [
  {
    label: 'People',
    features: [
      {
        icon: 'users',
        title: 'Contacts and households',
        menu: 'Contacts & households',
        href: '/features/contacts',
        body: 'Keep everyone at one address together, and give each person their own phone number, email preferences and history.',
      },
      {
        icon: 'inbox',
        title: 'Shared inbox and casework',
        menu: 'Shared inbox & casework',
        href: '/features/casework',
        body: 'Answer your Gmail or Outlook mail as a team. See who is replying to each message and set a task for what comes next.',
      },
    ],
  },
  {
    label: 'Outreach',
    features: [
      {
        icon: 'paper-airplane',
        title: 'Newsletters',
        menu: 'Newsletters',
        href: '/features/email',
        body: 'Write a newsletter, choose who gets it and see afterwards how many people opened it.',
      },
      {
        icon: 'clipboard-document-list',
        title: 'Forms and sign-up sheets',
        menu: 'Forms & sign-up sheets',
        href: '/features/forms',
        body: 'Put a sign-up form on your website, or hand people a tablet at your table. Each answer is saved on the person’s record.',
      },
      {
        icon: 'arrow-path',
        title: 'Automations',
        menu: 'Automations',
        href: '/features/automations',
        body: 'Send a welcome email when someone signs up, or remind a colleague to call a new donor. You set it up once.',
      },
    ],
  },
  {
    label: 'Events & giving',
    features: [
      {
        icon: 'ticket',
        title: 'Events and check-in',
        menu: 'Events & check-in',
        href: '/features/events',
        body: 'Share a registration page for your event, then check guests in at the door from a phone.',
      },
      {
        icon: 'volunteer',
        title: 'Volunteers and shifts',
        menu: 'Volunteers & shifts',
        href: '/features/volunteers',
        body: 'Post your shifts and share the link. See which spots are still open and keep track of everyone’s hours.',
      },
      {
        icon: 'credit-card',
        title: 'Donations and receipts',
        menu: 'Donations & receipts',
        href: '/features/fundraising',
        body: 'Take one-time and monthly donations online, record cheques and cash, and issue tax receipts for eligible Canadian gifts.',
      },
    ],
  },
  {
    label: 'In the field',
    features: [
      {
        icon: 'map',
        title: 'Canvassing and turfs',
        menu: 'Canvassing & turfs',
        href: '/canvassing',
        body: 'Divide a neighbourhood into walking areas and give one to each volunteer, on their phone or on paper.',
      },
      {
        icon: 'yard-sign',
        title: 'Yard signs and deliveries',
        menu: 'Yard signs & deliveries',
        href: '/deliveries',
        body: 'Collect sign requests, group nearby stops into trips and see which signs are up.',
      },
      {
        icon: 'map-pin',
        title: 'Ridings and districts',
        menu: 'Ridings & districts',
        href: '/districts',
        body: 'See which riding, ward or district each household is in, using a map we include or one you add.',
      },
    ],
  },
] as const satisfies readonly FeatureGroup[];

export const CORE_FEATURES = FEATURE_GROUPS.flatMap((group): readonly FeatureSummary[] => group.features);

type FeatureHref = (typeof FEATURE_GROUPS)[number]['features'][number]['href'];
/** The feature pages that share one template. The three field pages have their own. */
export type GuideHref = Extract<FeatureHref, `/features/${string}`>;

export const GUIDES = CORE_FEATURES.filter((feature) => feature.href.startsWith('/features/'));
