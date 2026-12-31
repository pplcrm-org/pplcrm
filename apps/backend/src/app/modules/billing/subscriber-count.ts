import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type { Kysely } from 'kysely';
import { sql } from 'kysely';

import { personNotOptedOut } from '../../lib/email-opt-outs.repo';

/**
 * SQL condition that a row of `persons` is subscribed in a campaign that can still send. An archived
 * campaign cannot, so nobody pays for its subscribers.
 */
export const PERSON_SUBSCRIBED_SQL = `EXISTS (
  SELECT 1 FROM campaign_subscriptions cs
  JOIN campaigns c ON c.tenant_id = cs.tenant_id AND c.id = cs.campaign_id
  WHERE cs.tenant_id = persons.tenant_id AND cs.person_id = persons.id
    AND cs.status = 'subscribed' AND c.status <> 'archived')`;

/**
 * Count of the subscribers a workspace pays for: subscribed in at least one campaign that is not archived
 * (counted once, however many campaigns), has an address, not globally do-not-contact, did not
 * unsubscribe from all email, and the address isn't suppressed (hard bounce / spam complaint). A contact
 * nobody subscribed is never counted, because no newsletter can reach them. This intentionally undercounts
 * channel-specific DNC, which errs in the customer's favour. Shared by usage-limit checks,
 * checkout (to compute the Stripe bracket quantity), the `getUsage` tRPC endpoint, and the
 * Free-plan subscriber-cap send gate (newsletters/send-guards.ts) — its own module so the send
 * guards can use it without importing usage-limits (which imports send-guards back).
 */
export async function countEmailableSubscribers(tenantId: string, db: Kysely<Models>): Promise<number> {
  const suppressedEmails = db.selectFrom('email_suppressions').select('email').where('tenant_id', '=', tenantId);
  const row = await db
    .selectFrom('persons')
    .select(db.fn.countAll().as('cnt'))
    .where('tenant_id', '=', tenantId)
    .where('email', 'is not', null)
    .where('email', '<>', '')
    .where('do_not_contact', '=', false)
    .where(sql<boolean>`persons.email NOT IN ${suppressedEmails}`)
    .where(personNotOptedOut())
    .where(sql.raw<boolean>(PERSON_SUBSCRIBED_SQL))
    .executeTakeFirst();
  return Number(row?.cnt || 0);
}
