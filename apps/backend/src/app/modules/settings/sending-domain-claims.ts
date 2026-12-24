import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { runAcrossTenants } from '../../lib/tenant-context';

/**
 * One workspace per sending domain (N-5).
 *
 * Every workspace's domain records are created in the same SendGrid account, so the DNS records one
 * workspace published can satisfy a second workspace's check of the same domain. The second
 * workspace could then send mail signed as a domain it does not control. A domain counts as taken
 * from the moment it is added, not from the moment it is verified: otherwise someone could add it
 * first, wait for its owner to publish the DNS records, and press "Check DNS records" before them.
 */
export const DOMAIN_TAKEN_MESSAGE =
  'This domain is already added in another pplCRM workspace. Remove it there first. If it is your domain and ' +
  'you don’t know which workspace that is, contact support.';

export const PLATFORM_DOMAIN_MESSAGE = 'This domain belongs to pplCRM. Add a domain that your organization owns.';

export const VERIFIED_DOMAINS_KEY = 'communications.verified_domains';

/** One sending domain, as stored in the workspace's list. */
export interface VerifiedDomainEntry {
  domain: string;
  domainAuthId?: string | number;
  linkBrandingId?: string | number;
  /** The label the click-tracking CNAME lives at (`<linkSubdomain>.<domain>`). Stored because
   * `email` is only the default — a collision forces a different one, and the DNS checklist and
   * every later re-verify have to point at the label actually in use. */
  linkSubdomain?: string;
  spf?: boolean;
  dkim?: boolean;
  dmarc?: boolean;
  linkBranded?: boolean;
  status?: string;
  domainAuthDns?: Record<string, { valid?: boolean; host?: string; data?: string } | undefined>;
  linkBrandingDns?: Record<string, { valid?: boolean; host?: string; data?: string } | undefined>;
  /** Platform-key mode only: whether the parent-level records were associated with the
   * subuser the tenant sends through. Retried on verify until true — subuser sends are
   * unsigned without it. */
  subuserAssociated?: boolean;
}

/** Same stored form for `Example.com.` and `example.com`. */
export function normalizeSendingDomain(domain: string): string {
  return domain.toLowerCase().trim().replace(/\.+$/, '');
}

/**
 * pplCRM's own sending domains, their subdomains and their parent domains. Their DNS records are
 * already published for the same SendGrid account, so any workspace could verify them.
 */
export function isPlatformDomain(domain: string): boolean {
  const own = [env.postmarkFromEmail.split('@')[1], env.sendgridSharedSendingDomain]
    .map((d) => normalizeSendingDomain(d ?? ''))
    .filter((d) => d !== '');
  return own.some((d) => domain === d || domain.endsWith(`.${d}`) || d.endsWith(`.${domain}`));
}

/**
 * Run `fn` in a transaction that holds this domain's lock, so two workspaces cannot both pass the
 * check and both save. Runs across workspaces, because the check has to see other workspaces'
 * rows; every statement in `fn` must name its tenant.
 */
export function withSendingDomainLock<T>(
  db: Kysely<Models>,
  domain: string,
  fn: (trx: Transaction<Models>) => Promise<T>,
): Promise<T> {
  return runAcrossTenants(() =>
    db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`sending-domain:${domain}`}))`.execute(trx);
      return fn(trx);
    }),
  );
}

/**
 * Take the lock on this workspace's domain list and read the list. The list is one setting, so a
 * change must be made to the list as it is now, not as it was before a slow SendGrid or DNS call.
 *
 * Code that also needs `withSendingDomainLock` takes that one first, so two requests cannot wait for
 * each other. Do not call SendGrid while holding this lock.
 */
export async function lockDomainList(trx: Transaction<Models>, tenantId: string): Promise<VerifiedDomainEntry[]> {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`sending-domain-list:${tenantId}`}))`.execute(trx);
  const row = await trx
    .selectFrom('settings')
    .select('value')
    .where('tenant_id', '=', tenantId)
    .where('key', '=', VERIFIED_DOMAINS_KEY)
    .executeTakeFirst();
  return Array.isArray(row?.value) ? (row.value as unknown as VerifiedDomainEntry[]) : [];
}

/** True when a workspace other than `tenantId` has added `domain`, or has it verified. */
export async function isDomainHeldElsewhere(
  trx: Transaction<Models>,
  tenantId: string,
  domain: string,
  onlyVerified = false,
): Promise<boolean> {
  const entry = onlyVerified ? { domain, status: 'verified' } : { domain };
  const row = await trx
    .selectFrom('settings')
    .select('id')
    .where('tenant_id', '!=', tenantId)
    .where('key', '=', VERIFIED_DOMAINS_KEY)
    .where(sql<boolean>`value @> ${JSON.stringify([entry])}::jsonb`)
    .executeTakeFirst();
  return row !== undefined;
}
