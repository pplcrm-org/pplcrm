import { getPlanDef, planDisplayName, PLANS_BY_KEY, type BillingInterval } from '@common';
import type { Kysely } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { NotFoundError } from '../../errors/app-errors';
import { PERSON_OPTED_OUT_SQL } from '../../lib/email-opt-outs.repo';
import { allowanceQuantity } from './paid-quantity';
import { countEmailableSubscribers, PERSON_SUBSCRIBED_SQL } from './subscriber-count';

/**
 * What a people import that subscribes everyone in the file does to the subscriber count, which sets the
 * price. The wizard asks before the import starts, so that nobody finds out from the invoice; the import
 * job asks again on the Free plan, where the count has a limit.
 */

const formatted = (n: number): string => n.toLocaleString('en-US');

/** Emails looked up in one query. */
const EMAIL_LOOKUP_BATCH = 1_000;

export interface SubscribingFile {
  /** The different email addresses in the file, in lower case. */
  emails: ReadonlySet<string>;
  duplicateDecision: 'merge' | 'skip' | 'import_new';
  campaignId: string;
}

/**
 * How many people the import would add to the subscriber count. Leaves out everyone the import does not
 * subscribe (see `subscribeImportedPersons`) and everyone who is counted already.
 */
export async function countNewSubscribers(
  tenantId: string,
  file: SubscribingFile,
  db: Kysely<Models>,
): Promise<number> {
  const all = [...file.emails];
  const merges = file.duplicateDecision === 'merge';
  let added = 0;
  for (let i = 0; i < all.length; i += EMAIL_LOOKUP_BATCH) {
    const batch = all.slice(i, i + EMAIL_LOOKUP_BATCH);
    const { rows } = await sql<{ cnt: string }>`
      SELECT count(*) AS cnt
      FROM unnest(${batch}::text[]) AS file(email)
      LEFT JOIN persons ON persons.tenant_id = ${tenantId}::bigint AND persons.email = file.email
      WHERE NOT EXISTS (
          SELECT 1 FROM email_suppressions s WHERE s.tenant_id = ${tenantId}::bigint AND s.email = file.email)
        AND NOT EXISTS (
          SELECT 1 FROM email_opt_outs o
          WHERE o.tenant_id = ${tenantId}::bigint AND o.email = file.email AND o.resubscribed_at IS NULL)
        AND (persons.id IS NULL OR (
          ${merges}::boolean
          AND NOT persons.do_not_contact
          AND NOT ${sql.raw(PERSON_OPTED_OUT_SQL)}
          AND NOT ${sql.raw(PERSON_SUBSCRIBED_SQL)}
          AND NOT EXISTS (
            SELECT 1 FROM campaign_subscriptions own
            WHERE own.tenant_id = persons.tenant_id AND own.person_id = persons.id
              AND own.campaign_id = ${file.campaignId}::bigint)))
    `.execute(db);
    added += Number(rows[0]?.cnt ?? 0);
  }
  return added;
}

/** Why the file has too many new subscribers for the Free plan, or null when it fits or the plan is paid. */
export async function subscriberLimitRefusal(
  tenantId: string,
  plan: string | null | undefined,
  file: SubscribingFile,
  db: Kysely<Models>,
): Promise<string | null> {
  const def = getPlanDef(plan) ?? PLANS_BY_KEY.free;
  if (def.key !== 'free' || !def.pricing) return null;
  const limit = Math.max(...def.pricing.brackets.map((bracket) => bracket.upTo));

  const added = await countNewSubscribers(tenantId, file, db);
  if (added === 0) return null;
  const total = (await countEmailableSubscribers(tenantId, db)) + added;
  if (total <= limit) return null;

  return (
    `This file would bring you to ${formatted(total)} email subscribers, and the ${planDisplayName(plan)} plan ` +
    `includes ${formatted(limit)}. Nothing was imported. Upgrade to ${PLANS_BY_KEY.grassroots.name}, or import the ` +
    `file again as contacts only.`
  );
}

export interface SubscriberAllowance {
  plan: string | null;
  subscribers: number;
  /** The size paid for in this period, as the Stripe quantity. */
  paidQuantity: number;
  interval: BillingInterval;
}

/** The workspace's own count and paid size: with the number above, enough to work out the new price. */
export async function readSubscriberAllowance(tenantId: string, db: Kysely<Models>): Promise<SubscriberAllowance> {
  const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
  if (!tenant) throw new NotFoundError('We couldn’t find this workspace.');
  return {
    plan: tenant.subscription_plan,
    subscribers: await countEmailableSubscribers(tenantId, db),
    paidQuantity: allowanceQuantity(tenant, new Date()),
    interval: tenant.subscription_interval === 'year' ? 'year' : 'month',
  };
}
