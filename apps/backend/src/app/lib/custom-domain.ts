import { Resolver } from 'node:dns/promises';

import type { Kysely } from 'kysely';
import { customDomainRecordName, normCustomDomain, type CustomDomainDetail, type CustomDomainStatus } from '@common';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../env';
import {
  createCustomHostname,
  deleteCustomHostnameQuietly,
  DuplicateHostnameError,
  findCustomHostname,
  getCustomHostname,
  isCloudflareConfigured,
  type CustomHostname,
} from './cloudflare-custom-hostnames';
import { findWorkspaceAddressHolder } from './workspace-address';

/*
 * A workspace's own domain for its public pages (`tenants.custom_domain`, one per workspace).
 *
 * The customer adds one DNS record: a CNAME from the domain to the workspace's pplforms address
 * (`<slug>.pplforms.com`). That record does two jobs. It sends the domain's visitors to Cloudflare, which
 * routes them to the pplforms Worker. And it names the workspace, which is the proof that whoever
 * controls the domain chose this workspace: a domain goes live ('active') only for the workspace its
 * record names, and only a live domain opens anything (lib/public-tenant.ts, `?h=`). A workspace that
 * records a domain it does not control therefore gets nothing from it.
 *
 * `tenants` is looked up by its own keys here (id, or the host name that names the workspace), as in
 * lib/public-tenant.ts.
 */

const DNS_TIMEOUT_MS = 5_000;

/** The DNS lookup, apart so that a test can answer in its place. */
export const customDomainDns = {
  /** What `host` is a CNAME for, lower case and without a final dot. Empty when it is none, or unknown. */
  async cnameTargets(host: string): Promise<string[]> {
    const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 2 });
    try {
      const targets = await resolver.resolveCname(host);
      return targets.map((target) => target.toLowerCase().replace(/\.$/, ''));
    } catch {
      // No such record, no such domain, or no answer: all of them mean "not seen".
      return [];
    }
  },
};

/** What the customer's CNAME record points to: the workspace's pplforms address. */
export function customDomainTarget(slug: string): string {
  return `${slug}.${env.publicBaseDomain.toLowerCase()}`;
}

export interface StoredCustomDomain {
  host: string;
  hostnameId: string | null;
  status: CustomDomainStatus;
  /** The workspace's address now, which the record is shown with. */
  slug: string;
}

export async function readCustomDomain(db: Kysely<Models>, tenantId: string): Promise<StoredCustomDomain | null> {
  const row = await db
    .selectFrom('tenants')
    .select(['slug', 'custom_domain', 'custom_domain_hostname_id', 'custom_domain_status'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  if (!row?.custom_domain || !row.custom_domain_status || !row.slug) return null;
  return {
    host: row.custom_domain,
    hostnameId: row.custom_domain_hostname_id,
    status: row.custom_domain_status,
    slug: row.slug,
  };
}

/** The workspace that has recorded a host name, live or not, or null. */
export async function findCustomDomainHolder(db: Kysely<Models>, host: string): Promise<string | null> {
  const name = normCustomDomain(host);
  if (name === '') return null;
  const row = await db.selectFrom('tenants').select('id').where('custom_domain', '=', name).executeTakeFirst();
  return row ? String(row.id) : null;
}

/** The workspace whose pages a visitor on `host` reaches: the one the domain is live for, or null. */
export async function findTenantByCustomDomain(
  db: Kysely<Models>,
  host: string,
): Promise<{ id: string; slug: string } | null> {
  const name = normCustomDomain(host);
  if (name === '') return null;
  const row = await db
    .selectFrom('tenants')
    .select(['id', 'slug'])
    .where('custom_domain', '=', name)
    .where('custom_domain_status', '=', 'active')
    .executeTakeFirst();
  return row?.slug ? { id: String(row.id), slug: row.slug } : null;
}

/**
 * Whether the DNS record of `host` names this workspace: a CNAME to an address of the workspace, the one
 * it has now or one it had before (those keep opening its pages).
 */
export async function recordNamesWorkspace(db: Kysely<Models>, host: string, tenantId: string): Promise<boolean> {
  const suffix = `.${env.publicBaseDomain.toLowerCase()}`;
  for (const target of await customDomainDns.cnameTargets(host)) {
    if (!target.endsWith(suffix)) continue;
    const address = target.slice(0, -suffix.length);
    if (address.includes('.')) continue;
    const holder = await findWorkspaceAddressHolder(db, address);
    if (holder?.tenantId === tenantId) return true;
  }
  return false;
}

/** The part of `CustomDomainDetail` about the domain. */
export function domainDetail(
  stored: StoredCustomDomain,
  problem: string | null,
): NonNullable<CustomDomainDetail['domain']> {
  return {
    host: stored.host,
    status: stored.status,
    record: { type: 'CNAME', name: customDomainRecordName(stored.host), target: customDomainTarget(stored.slug) },
    problem: stored.status === 'active' ? null : problem,
  };
}

/**
 * Register `host` at Cloudflare. A hostname that the zone already has is reused: it is one that an
 * earlier attempt left behind, or that another workspace recorded and lost (the caller has already
 * taken it from that workspace).
 */
export async function registerHostname(host: string): Promise<CustomHostname | null> {
  if (!isCloudflareConfigured()) return null;
  try {
    return await createCustomHostname(host);
  } catch (err) {
    if (!(err instanceof DuplicateHostnameError)) throw err;
    const existing = await findCustomHostname(host);
    if (!existing) throw err;
    return existing;
  }
}

/**
 * Look at where a pending domain stands, and store 'active' once its record names this workspace and
 * Cloudflare serves it. Returns what is still missing. A live domain is not looked at again.
 */
export async function refreshCustomDomain(
  db: Kysely<Models>,
  tenantId: string,
  stored: StoredCustomDomain,
): Promise<{ stored: StoredCustomDomain; problem: string | null }> {
  if (stored.status === 'active') return { stored, problem: null };
  if (!(await recordNamesWorkspace(db, stored.host, tenantId))) {
    const problem = `We can’t see a CNAME record for ${stored.host} that points to ${customDomainTarget(stored.slug)} yet.`;
    return { stored, problem };
  }
  if (!stored.hostnameId || !isCloudflareConfigured()) return { stored, problem: null };
  const hostname = await getCustomHostname(stored.hostnameId);
  if (!hostname) return { stored, problem: null };
  if (!hostname.active) {
    return { stored, problem: hostname.problem ?? 'The record is there. The secure certificate is being issued.' };
  }
  await db
    .updateTable('tenants')
    .set({ custom_domain_status: 'active' })
    .where('id', '=', tenantId)
    .where('custom_domain', '=', stored.host)
    .execute();
  return { stored: { ...stored, status: 'active' }, problem: null };
}

/** Forget the workspace's domain. The hostname at Cloudflare is left for the caller. */
export async function clearCustomDomain(db: Kysely<Models>, tenantId: string, host: string): Promise<void> {
  await db
    .updateTable('tenants')
    .set({
      custom_domain: null,
      custom_domain_hostname_id: null,
      custom_domain_status: null,
      custom_domain_added_at: null,
    })
    .where('id', '=', tenantId)
    .where('custom_domain', '=', host)
    .execute();
}

/** Disconnect the workspace's domain: forget it, and stop Cloudflare serving it. */
export async function removeCustomDomain(db: Kysely<Models>, tenantId: string): Promise<void> {
  const stored = await readCustomDomain(db, tenantId);
  if (!stored) return;
  await clearCustomDomain(db, tenantId, stored.host);
  await deleteCustomHostnameQuietly(stored.hostnameId, 'removeCustomDomain');
}
