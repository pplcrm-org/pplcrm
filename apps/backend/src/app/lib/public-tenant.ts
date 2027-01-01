import { RESERVED_SUBDOMAINS, toWorkspaceCurrency, type WorkspaceCurrency } from '@common';
import type { Kysely } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from './base.repo';
import { findTenantByCustomDomain } from './custom-domain';
import { loadTenantTimeZone } from './local-time';
import { bindRequestTenant, runAcrossTenants } from './tenant-context';
import { findWorkspaceAddressHolder } from './workspace-address';
import { logger } from '../logger';
import { env } from '../../env';

/**
 * Tenant resolution for unauthenticated public pages (forms /f/:slug, event RSVP /e/:slug,
 * volunteer signup /v/:slug, donations). Every public lookup is keyed (tenant, slug); the tenant
 * is identified by its subdomain — from the explicit `?t=` param (the SPA passes its own
 * subdomain, robust across hosts) or the request Host — never by a cross-tenant record query.
 */

/**
 * Extract a tenant subdomain label from a request Host. `riverton.mydomain.com` → `riverton` when
 * the base domain is `mydomain.com`. Returns null for the bare/app host, reserved labels, or a
 * mismatch.
 */
export function tenantSlugFromHost(hostname: string | undefined): string | null {
  if (!hostname) return null;
  const host = hostname.split(':')[0]?.toLowerCase();
  const base = env.publicBaseDomain.toLowerCase();
  if (!host || host === base) return null;
  const suffix = `.${base}`;
  if (!host.endsWith(suffix)) return null;
  const label = host.slice(0, -suffix.length);
  // Only a single left-most label maps to a tenant (no nested subdomains).
  if (!label || label.includes('.') || RESERVED_SUBDOMAINS.has(label)) return null;
  return label;
}

export interface PublicTenant {
  id: string;
  slug: string;
}

/**
 * Resolve a tenant from its public subdomain slug. The `tenants` table is tenant-safety
 * allow-listed (you look it up *by* its own key).
 *
 * An address the workspace used before resolves too, so that links shared before a change of
 * address keep working. `slug` in the answer is always the address of the workspace now.
 */
export async function resolveTenantBySlug(tenantSlug: string): Promise<PublicTenant | null> {
  const holder = await runAcrossTenants(() => findWorkspaceAddressHolder(BaseRepository.dbInstance, tenantSlug));
  return holder ? { id: holder.tenantId, slug: holder.slug } : null;
}

/**
 * Resolve a tenant by id — the workspace-API-key path, where the key (not the Host/`?t=`)
 * already identifies the tenant. Same allow-listed `tenants` self-lookup as above.
 */
export async function resolveTenantById(tenantId: string): Promise<PublicTenant | null> {
  const row = await runAcrossTenants(() =>
    BaseRepository.dbInstance.selectFrom('tenants').select('slug').where('id', '=', tenantId).executeTakeFirst(),
  );
  return row?.slug ? { id: tenantId, slug: String(row.slug) } : null;
}

/** The address of a public page of an organization: on its own subdomain, or with `?t=` in development. */
export function publicPageUrl(tenantSlug: string, path: string): string {
  const base = env.publicBaseDomain?.toLowerCase();
  if (base && base !== 'localhost') return `https://${tenantSlug}.${base}${path}`;
  return `${env.appUrl}${path}?t=${encodeURIComponent(tenantSlug)}`;
}

/**
 * The address of one of the API's own public pages (`/api/...`, such as the unsubscribe page) under the
 * organization's address, so that a link in its email names the organization and not pplCRM. The
 * pplforms Worker forwards `/api/*` to the backend. Without an address, or in development, it is the
 * API's own address.
 */
export function publicApiUrl(tenantSlug: string | null | undefined, path: string): string {
  const base = env.publicBaseDomain?.toLowerCase();
  if (tenantSlug && base && base !== 'localhost') return `https://${tenantSlug}.${base}${path}`;
  return `${env.apiUrl}${path}`;
}

/**
 * Org display name for public pages and outbound volunteer email/SMS (same source as the
 * /f/:slug page header). Falls back to the tenant's signup name when the Workspace
 * organization.name setting was never filled in — never the generic "Our organization"
 * unless both are somehow blank. Inside a transaction, pass it as `db`: otherwise these reads
 * wait for a second connection while the transaction holds one.
 */
export async function publicOrgName(tenantId: string, db: Kysely<Models> = BaseRepository.dbInstance): Promise<string> {
  const row = await db
    .selectFrom('settings')
    .select('value')
    .where('tenant_id', '=', tenantId)
    .where('key', '=', 'organization.name')
    .executeTakeFirst();
  const value = row?.value;
  if (typeof value === 'string' && value.trim()) return value.trim();
  const tenant = await db.selectFrom('tenants').select('name').where('id', '=', tenantId).executeTakeFirst();
  const name = tenant?.name;
  return typeof name === 'string' && name.trim() ? name.trim() : 'Our organization';
}

/**
 * The same name for a page that only decorates itself with it. Null when it cannot be read, because the
 * page matters more than the name: an unsubscribe or a finished payment must not end in an error.
 */
export async function publicOrgNameOrNull(tenantId: string): Promise<string | null> {
  try {
    return await publicOrgName(tenantId);
  } catch (err) {
    logger.warn({ err, tenantId }, 'Could not read the name of the organization for a public page');
    return null;
  }
}

/** The currency a workspace's prices are in, for public pages: they have no session to read settings with. */
export async function publicWorkspaceCurrency(tenantId: string): Promise<WorkspaceCurrency> {
  const row = await BaseRepository.dbInstance
    .selectFrom('settings')
    .select('value')
    .where('tenant_id', '=', tenantId)
    .where('key', '=', 'organization.currency')
    .executeTakeFirst();
  return toWorkspaceCurrency(row?.value);
}

/** The zone a workspace's event times are in, for public pages. The emails about an event print the same one. */
export function publicWorkspaceTimeZone(tenantId: string): Promise<string> {
  return loadTenantTimeZone(BaseRepository.dbInstance, tenantId);
}

/**
 * Resolve the tenant for a public request: the organization's own domain in `?h=` (see below), else
 * `?t=<tenantSlug>`, then the Host subdomain.
 * The rest of the request is then limited to that tenant.
 * Returns null when neither identifies a known tenant — callers should 404 without revealing
 * whether the slug or the tenant was the miss.
 */
export async function resolveTenantFromRequest(req: {
  query?: unknown;
  hostname?: string;
}): Promise<PublicTenant | null> {
  const query = req.query as Record<string, unknown> | undefined;
  // A request that arrived on an organization's own domain: the pplforms Worker names that domain in
  // `h`, and removes an `h` that a visitor wrote on any other address.
  const h = typeof query?.['h'] === 'string' ? query['h'].trim() : '';
  if (h) {
    const owner = await runAcrossTenants(() => findTenantByCustomDomain(BaseRepository.dbInstance, h));
    if (owner) bindRequestTenant(owner.id);
    return owner;
  }
  const t = typeof query?.['t'] === 'string' ? query['t'].trim() : '';
  const tenantSlug = t || tenantSlugFromHost(req.hostname);
  if (!tenantSlug) return null;
  const tenant = await resolveTenantBySlug(tenantSlug);
  if (tenant) bindRequestTenant(tenant.id);
  return tenant;
}
