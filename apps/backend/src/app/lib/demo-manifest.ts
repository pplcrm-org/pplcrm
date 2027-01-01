import { z } from 'zod';
import { CHAMBERS, JURISDICTION_IDS, SEAT_TYPES } from '../../../../../libs/common/src';

/**
 * Everything `seedDemoData` created, keyed by table — stored as a `settings`
 * row so exit-demo can delete exactly these rows (and nothing the user created
 * meanwhile). The starter web forms and the starter tag/issue vocabulary
 * (auth/onboarding-seed.ts) are deliberately NOT here: they survive exiting
 * demo mode.
 */
export const DemoSeedManifestObj = z.object({
  version: z.literal(1),
  companies: z.array(z.string()),
  households: z.array(z.string()),
  persons: z.array(z.string()),
  /**
   * Legacy demo tag/issue ids. Tags and issues are starter vocabulary now
   * (seeded by auth/onboarding-seed.ts, kept on exit), so new manifests leave
   * this empty — it remains so manifests written before the change still
   * delete their rows.
   */
  tags: z.array(z.string()),
  tasks: z.array(z.string()),
  lists: z.array(z.string()),
  teams: z.array(z.string()),
  volunteer_events: z.array(z.string()),
  newsletters: z.array(z.string()),
  /** Demo teammates (authusers ids). */
  users: z.array(z.string()),
  emails: z.array(z.string()),
  /**
   * `files` rows behind the demo inbox attachments. `email_attachments` CASCADEs from
   * `emails`, but `files` does not — without this the rows (and their blobs) would
   * outlive exit-demo. Optional-with-default so manifests written before attachments
   * existed still parse.
   */
  files: z.array(z.string()).default([]),
  // Canvassing (§13) and Deliveries (§14) rows. Optional-with-default so a
  // manifest written before these features (or an empty test manifest) still
  // parses on exit-demo — a missing key just deletes nothing.
  turfs: z.array(z.string()).default([]),
  turf_assignments: z.array(z.string()).default([]),
  turf_knocks: z.array(z.string()).default([]),
  delivery_requests: z.array(z.string()).default([]),
  delivery_routes: z.array(z.string()).default([]),
  delivery_route_stops: z.array(z.string()).default([]),
  // Fundraising (§12) sample gifts + monthly pledges. The donation FORMS
  // survive exit (they are starter forms); these recorded gifts do not.
  donations: z.array(z.string()).default([]),
  donation_pledges: z.array(z.string()).default([]),
  // Acknowledgements, official receipts over the demo gifts, and last year's year-end run. All
  // three document kinds live in donation_receipts, so one id list covers them. Counter rows are
  // not tracked: exit-demo works them out from the receipts that remain (`resetReceiptCounters`).
  donation_receipts: z.array(z.string()).default([]),
  donation_receipt_items: z.array(z.string()).default([]),
  receipt_statement_runs: z.array(z.string()).default([]),
  /** True when seeding wrote receipts.* settings — exit-demo removes the seeded values so a workspace never
   *  issues REAL receipts under the demo organization's name and registration number. */
  receipt_settings_seeded: z.boolean().default(false),
  /** The receipts.* values seeding wrote, so exit-demo can tell them from the user's own. Absent
   *  from manifests written before it was recorded. */
  receipt_settings: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
  /**
   * The sample seat-area map seeded with the demo households.
   *
   * `boundary_features` and `household_districts` both CASCADE from a set, so deleting these ids on
   * exit-demo takes the polygons and the per-household area rows with them. Optional-with-default so
   * a manifest written before boundary sets existed still parses.
   */
  boundary_sets: z.array(z.string()).default([]),
  /**
   * The sample office seeding wrote on the workspace's own campaign, which stays on exit-demo.
   * Absent when signup already held an office, and from manifests written before it was recorded.
   */
  campaign_office: z
    .object({
      campaign_id: z.string(),
      jurisdiction: z.enum(JURISDICTION_IDS),
      office_region: z.string().nullable(),
      office_locality: z.string().nullable(),
      chamber: z.enum(CHAMBERS).nullable(),
      seat_type: z.enum(SEAT_TYPES),
      seat_name: z.string().nullable(),
      seat_label_override: z.string().nullable(),
      office_title: z.string().nullable(),
    })
    .optional(),
});
export type DemoSeedManifest = z.infer<typeof DemoSeedManifestObj>;

export const DEMO_MANIFEST_SETTINGS_KEY = 'demo_seed_manifest';
