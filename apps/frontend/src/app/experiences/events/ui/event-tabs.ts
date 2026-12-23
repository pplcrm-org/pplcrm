import type { PcTabOption } from '@uxcommon/components/tabs/tabs';

/** The two lists on the Events & shifts page, as route-linked pills. Both pages show the same bar. */
export const EVENT_TABS: PcTabOption[] = [
  { id: 'pages', label: 'Event pages', route: '/events', exact: true },
  { id: 'shifts', label: 'Volunteer shifts', route: '/events/shifts' },
];

/** People coming, with the number of places when there is a limit: "12 of 50", or "12". */
export function placesTaken(taken: unknown, capacity: unknown): string {
  const count = Number(taken ?? 0);
  return capacity == null ? String(count) : `${count} of ${Number(capacity)}`;
}
