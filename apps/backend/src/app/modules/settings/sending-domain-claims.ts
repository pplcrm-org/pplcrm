import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { runWithTenant } from '../../lib/tenant-context';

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
 * check and both save. Runs without a tenant in the row-level security context, because the check has
 * to see other workspaces' rows; every statement in `fn` must name its tenant.
 */
export function withSendingDomainLock<T>(
  db: Kysely<Models>,
  domain: string,
  fn: (trx: Transaction<Models>) => Promise<T>,
): Promise<T> {
  return runWithTenant('', () =>
    db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`sending-domain:${domain}`}))`.execute(trx);
      return fn(trx);
    }),
  );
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
    .where('key', '=', 'communications.verified_domains')
    .where(sql<boolean>`value @> ${JSON.stringify([entry])}::jsonb`)
    .executeTakeFirst();
  return row !== undefined;
}
