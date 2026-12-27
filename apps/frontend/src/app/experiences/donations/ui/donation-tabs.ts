import type { PcTabOption } from '@uxcommon/components/tabs/tabs';

/** The pages of the Donations section. `DonationsHeader` shows them as one tab bar. */
export const DONATION_TABS: PcTabOption[] = [
  { id: 'all', label: 'All', route: '/donations', exact: true },
  { id: 'one-time', label: 'One-time', route: '/donations/one-time' },
  { id: 'pledges', label: 'Monthly pledges', route: '/donations/pledges' },
  { id: 'pages', label: 'Donation pages', route: '/donations/pages' },
  { id: 'receipts', label: 'Receipts & statements', route: '/donations/receipts' },
];

/** Which slice of the ledger a donations page is showing. */
export type DonationsScope = 'all' | 'one-time';
