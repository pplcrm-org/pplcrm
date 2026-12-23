import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { loadFromAddressPolicy } from '../../lib/mail/from-address-policy';
import { SendGridWhitelabelService } from '../../lib/mail/sendgrid-whitelabel.service';
import { logger } from '../../logger';
import { VERIFIED_DOMAINS_KEY, lockDomainList, type VerifiedDomainEntry } from './sending-domain-claims';

/**
 * A workspace that moves to Free starts to send through the shared free-tier subuser. SendGrid signs
 * that mail only for domains associated with the subuser, which a domain verified on a paid plan is
 * not. The job here associates them; until it has, `from-address-policy.ts` refuses the domain.
 */

const MAX_ATTEMPTS = 5;

const needsAssociation = (d: { status?: string; subuserAssociated?: boolean }): boolean =>
  d.status === 'verified' && d.subuserAssociated !== true;

/**
 * Queue the job when this workspace is on Free and has a verified domain that needs it. Call it after
 * every write that can make a workspace Free. Never throws: it must not undo or hide the plan change.
 */
export async function queueFreeTierDomainAssociation(
  db: Kysely<Models> | Transaction<Models>,
  tenantId: string,
): Promise<void> {
  try {
    const policy = await loadFromAddressPolicy(db, tenantId);
    if (!policy.usesFreeTierSubuser || !policy.verifiedDomains.some(needsAssociation)) return;
    await db
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({ type: 'associate_free_tier_domains', tenant_id: tenantId }),
        run_at: new Date(),
        max_attempts: MAX_ATTEMPTS,
      })
      .execute();
  } catch (err) {
    logger.error({ err }, `Failed to queue the free-tier domain association for tenant ${tenantId}`);
  }
}

/** The job. Safe to run again: a domain already associated, or a workspace back on a paid plan, is skipped. */
export async function associateFreeTierDomains(db: Kysely<Models>, tenantId: string): Promise<void> {
  const subuser = env.sendgridFreeTierSubuser;
  const policy = await loadFromAddressPolicy(db, tenantId);
  if (!subuser || !policy.usesFreeTierSubuser) return;

  const sendgrid = new SendGridWhitelabelService();
  const domains = await db.transaction().execute((trx) => lockDomainList(trx, tenantId));
  const failed: string[] = [];
  for (const entry of domains.filter(needsAssociation)) {
    const domainOk = await sendgrid.associateDomainWithSubuser(Number(entry.domainAuthId), subuser, env.sendgridApiKey);
    const linkOk = await sendgrid.associateLinkWithSubuser(Number(entry.linkBrandingId), subuser, env.sendgridApiKey);
    if (domainOk && linkOk) await markAssociated(db, tenantId, entry);
    else failed.push(entry.domain);
  }
  if (failed.length > 0) {
    throw new Error(`SendGrid did not associate ${failed.join(', ')} with the free-tier subuser`);
  }
}

/** Changes only this entry of the list as it is now, and only while it still has the same SendGrid records. */
async function markAssociated(db: Kysely<Models>, tenantId: string, associated: VerifiedDomainEntry): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const current = await lockDomainList(trx, tenantId);
    const updated = current.map((d) =>
      d.domain === associated.domain &&
      d.domainAuthId === associated.domainAuthId &&
      d.linkBrandingId === associated.linkBrandingId
        ? { ...d, subuserAssociated: true }
        : d,
    );
    await trx
      .updateTable('settings')
      .set({ value: sql`${JSON.stringify(updated)}::jsonb`, updated_at: sql`now()` })
      .where('tenant_id', '=', tenantId)
      .where('key', '=', VERIFIED_DOMAINS_KEY)
      .execute();
  });
}
