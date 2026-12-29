import { ORG_MODES, type OrgMode } from '@common';

import { environment } from '../../environments/environment';
import { FEATURE_GROUPS } from '../features/feature-list';

export interface NavLink {
  readonly label: string;
  /** Internal router path. */
  readonly path: string;
}

/** Links under one heading in a menu. */
export interface NavGroup {
  readonly label: string;
  readonly items: readonly NavLink[];
}

export interface AudienceNavLink extends NavLink {
  readonly id: OrgMode;
}

/**
 * Where each audience's landing page lives. A TOTAL Record keyed by `OrgMode`, so adding an
 * organization type to the app is a compile error here until the site has a page for it.
 *
 * The paths are the historical plurals and must not change — they are indexed, and they are
 * listed in `MARKETING_PATHS` (tools/generate-help-static.ts) which feeds the sitemap.
 */
const AUDIENCE_BY_ID: Record<OrgMode, NavLink> = {
  office: { label: 'Constituency offices', path: '/for/offices' },
  campaign: { label: 'Campaigns', path: '/for/campaigns' },
  nonprofit: { label: 'Non-profits', path: '/for/nonprofits' },
  church: { label: 'Churches', path: '/for/churches' },
};

/** Shared by the audience picker, header and footer. */
export const AUDIENCE_NAV: readonly AudienceNavLink[] = ORG_MODES.map((id) => ({ id, ...AUDIENCE_BY_ID[id] }));

export function audiencePath(id: OrgMode): string {
  return AUDIENCE_BY_ID[id].path;
}

/** The feature pages by group. Shared by the header's "Features" menu, the mobile menu and the footer. */
export const FEATURE_NAV: readonly NavGroup[] = FEATURE_GROUPS.map((group) => ({
  label: group.label,
  items: group.features.map((feature) => ({ label: feature.menu, path: feature.href })),
}));

/** Comes after the groups, for people who want to see everything on one page. */
export const ALL_FEATURES: NavLink = { label: 'All features', path: '/features' };

/**
 * Everything else in the primary nav. The audience links moved into a "Who it's for" dropdown —
 * at `lg` the row already carried five links plus the currency switcher and both auth buttons,
 * and a fourth audience did not fit. The feature pages live in a second dropdown
 * (both are `NavMenu`) for the same reason.
 */
export const PRIMARY_NAV: readonly NavLink[] = [
  { label: 'Compare', path: '/compare' },
  { label: 'Pricing', path: '/pricing' },
];

/**
 * The CRM lives on a separate host (see environment.appUrl). "Log in" and
 * "Start free" leave the marketing site for the app, so they are absolute URLs,
 * not router links.
 */
export const LOGIN_URL = `${environment.appUrl}/signin`;
export const SIGNUP_URL = `${environment.appUrl}/signup`;
// Signed-in visitors go straight to the app (its root redirects to the dashboard).
export const DASHBOARD_URL = environment.appUrl;

/**
 * Signup URL that carries the visitor's audience through. The signup form reads `?for=` and
 * preselects that organization type, which determines starter tags, forms and demo records.
 */
export function signupUrlFor(audience: OrgMode): string {
  return `${SIGNUP_URL}?for=${audience}`;
}
