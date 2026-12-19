/** Shared by the neutral homepage, feature index, routes and static site generator. */
export const CORE_FEATURES = [
  {
    icon: 'users',
    title: 'Contacts and households',
    href: '/features/contacts',
    body: 'Group people who share an address while keeping individual phone numbers, email preferences and contact histories.',
  },
  {
    icon: 'inbox',
    title: 'Shared inbox and casework',
    href: '/features/casework',
    body: 'Connect Gmail or Outlook, assign a conversation to a colleague and create a task to follow up.',
  },
  {
    icon: 'paper-airplane',
    title: 'Email and newsletters',
    href: '/features/email',
    body: 'Send newsletters to people who sign up through a form. Check delivery results or schedule an automatic welcome email.',
  },
  {
    icon: 'credit-card',
    title: 'Donations and fundraising',
    href: '/features/fundraising',
    body: 'See past gifts on a donor’s record, collect recurring donations through Stripe and prepare receipts for eligible gifts.',
  },
  {
    icon: 'calendar',
    title: 'Events and volunteers',
    href: '/features/events',
    body: 'Take registrations online and publish shifts for volunteers. Check attendance against the guest list after the event.',
  },
  {
    icon: 'map',
    title: 'Canvassing and field reports',
    href: '/canvassing',
    body: 'Plan canvassing routes within electoral boundaries. Volunteers can load a route before leaving, record visits offline and sync when they reconnect.',
  },
] as const;
export const GUIDES = CORE_FEATURES.filter((feature) => feature.href.startsWith('/features/'));
