import type { ModuleId } from '@common';

/** Plan or add-on a stop needs, shown as a chip so the ceiling is honest rather than discovered later. */
export type TourPlanChip = 'Grassroots' | 'Campaign add-on' | null;

export interface TourStop {
  id: string;
  /** Route the tour navigates to before showing the bubble. Null keeps the current page. */
  route: string | null;
  /**
   * Optional module this stop depends on. The stop is dropped when the workspace has that module
   * turned off (ORG_MODE_MODULE_DEFAULTS + the user's overrides) — otherwise the tour navigates to
   * a page the sidebar deliberately hides and spotlights an anchor that is not rendered.
   */
  moduleId?: ModuleId;
  /**
   * Id of the element to spotlight, matched by `pcTourAnchor`. Null renders the bubble centred,
   * which is what the opening and closing stops want.
   */
  anchor: string | null;
  title: string;
  body: string;
  /** Alternative body for viewers, who cannot do the thing the default copy suggests. */
  viewerBody?: string;
  planChip: TourPlanChip;
}

/**
 * Seven stops, not twenty.
 *
 * Tours are abandoned by length, and an abandoned tour teaches nothing — so forms, donations,
 * tasks, imports, deliveries and automations are deliberately absent. The last stop teaches the
 * command palette instead, which finds all of them: teach the finder, not the list.
 *
 * Every stop lands on data the signup seeder actually created, which is why the tour only runs in
 * demo mode. A tour of an empty CRM can only point at furniture.
 */
export const TOUR_STOPS: readonly TourStop[] = [
  {
    id: 'welcome',
    route: '/dashboard',
    anchor: null,
    title: 'Take a look around',
    body: 'This workspace has sample contacts, households and a newsletter report. Let’s start with People.',
    planChip: null,
  },
  {
    id: 'people',
    route: '/people',
    anchor: 'nav-people',
    title: 'Find a contact',
    body: 'Try a filter to see how many people match. Click an editable cell to make a change.',
    viewerBody: 'Search for a name or use a filter to narrow the list.',
    planChip: null,
  },
  {
    id: 'person',
    route: '/people',
    // No anchor: spotlighting a specific grid row would mean the tour reaching into the
    // datagrid's internals for one stop. The bubble sits centred over the grid instead.
    anchor: null,
    title: 'Open a contact',
    body: 'Click a name to see the person’s household, tags and recent activity.',
    planChip: null,
  },
  {
    id: 'lists',
    route: '/lists',
    anchor: 'nav-lists',
    title: 'How smart lists work',
    body: 'Open All Subscribers. When someone subscribes, they join this list automatically. You can’t delete All Subscribers or All Volunteers.',
    planChip: 'Grassroots',
  },
  {
    id: 'newsletter',
    route: '/newsletters',
    anchor: 'nav-newsletters',
    title: 'Check a newsletter report',
    body: 'Open the sample report to see deliveries, opens and clicks. You can draft a newsletter in the demo. Sending is off.',
    viewerBody: 'Open the sample report to see deliveries, opens and clicks.',
    planChip: null,
  },
  {
    id: 'canvassing',
    route: '/canvassing',
    moduleId: 'canvassing',
    anchor: 'nav-canvassing',
    title: 'Plan a canvass',
    body: 'Divide a neighbourhood into turfs. Assign volunteers to each turf and follow their progress on the map.',
    viewerBody: 'Open a turf to see which doors volunteers have visited.',
    planChip: 'Campaign add-on',
  },
  {
    id: 'finding',
    route: '/dashboard',
    anchor: null,
    title: 'Find a page',
    body: 'Press ⌘K on a Mac or Ctrl+K on Windows or Linux to search for a page. To start setup, choose “Set up my workspace” on the dashboard.',
    viewerBody: 'Press ⌘K on a Mac or Ctrl+K on Windows or Linux to search for a page.',
    planChip: null,
  },
];
