import { ORG_MODES, type OrgMode } from '@common';

import { environment } from '../../environments/environment';
import { FEATURE_GROUPS } from '../features/feature-list';

export interface NavLink {
  readonly label: string;
  /** Internal router path. */
  readonly path: string;
  /** Base name of the icon beside the link in the phone menu. */
  readonly icon?: string;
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

/** The links in the bar below the header of the homepage and the audience pages (story/audience-bar.ts). */
export const AUDIENCE_NAV: readonly AudienceNavLink[] = ORG_MODES.map((id) => ({ id, ...AUDIENCE_BY_ID[id] }));

export function audiencePath(id: OrgMode): string {
  return AUDIENCE_BY_ID[id].path;
}

/** The feature pages by group. Shared by the header's "Features" menu and the mobile menu. */
export const FEATURE_NAV: readonly NavGroup[] = FEATURE_GROUPS.map((group) => ({
  label: group.label,
  items: group.features.map((feature) => ({ label: feature.menu, path: feature.href, icon: feature.icon })),
}));

/** Comes after the groups in the menus, and stands for all of them in the footer. */
export const ALL_FEATURES: NavLink = { label: 'All features', path: '/features' };

/** The plain links beside the "Features" menu. The audience links are in the bar on the homepage. */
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
