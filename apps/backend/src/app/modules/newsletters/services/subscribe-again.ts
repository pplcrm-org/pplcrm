import { BaseRepository } from '../../../lib/base.repo';
import { maySendConfirmationLink } from '../../../lib/public-submission';
import { sendsContactMail } from '../../../lib/mail/transactional-send-guard';
import { queueSubscriptionConfirmation } from '../../campaigns/subscription-confirmation';
import type { UnsubscribeTokenPayload } from '../unsubscribe-token';

/**
 * "Subscribe again" on the page after an unsubscribe. It subscribes nobody: whoever has a forwarded
 * newsletter has its link too. It emails the confirmation link that a sign-up form sends, and only
 * opening that link ends the opt-out (see `EmailOptOutsRepo`).
 */

interface Subscriber {
  personId: string;
  firstName: string | null;
  /** The campaign they get newsletters from again. */
  campaignId: string;
}

/**
 * Who would be subscribed again, and to which campaign: the one of the newsletter they came from, else
 * the one they subscribed to last. Null when there is nothing to offer.
 */
async function findSubscriber(link: UnsubscribeTokenPayload): Promise<Subscriber | null> {
  const db = BaseRepository.dbInstance;
  const { tenantId, newsletterId } = link;
  const person = await db
    .selectFrom('persons')
    .select(['id', 'first_name'])
    .where('tenant_id', '=', tenantId)
    .where('email', '=', link.email.trim().toLowerCase())
    .orderBy('id')
    .limit(1)
    .executeTakeFirst();
  if (!person) return null;

  const openCampaigns = db
    .selectFrom('campaigns')
    .select('campaigns.id')
    .where('campaigns.tenant_id', '=', tenantId)
    .where('campaigns.status', '!=', 'archived');
  const ofNewsletter = newsletterId
    ? await openCampaigns
        .innerJoin('newsletters', (join) =>
          join
            .onRef('newsletters.campaign_id', '=', 'campaigns.id')
            .onRef('newsletters.tenant_id', '=', 'campaigns.tenant_id'),
        )
        .where('newsletters.id', '=', newsletterId)
        .executeTakeFirst()
    : undefined;
  const campaign =
    ofNewsletter ??
    (await openCampaigns
      .innerJoin('campaign_subscriptions as cs', (join) =>
        join.onRef('cs.campaign_id', '=', 'campaigns.id').onRef('cs.tenant_id', '=', 'campaigns.tenant_id'),
      )
      .where('cs.person_id', '=', person.id)
      .orderBy('cs.updated_at', 'desc')
      .limit(1)
      .executeTakeFirst());
  if (!campaign) return null;
  return { personId: String(person.id), firstName: person.first_name, campaignId: String(campaign.id) };
}

/** Whether the page can offer it: there is a campaign to subscribe to, and its email would be sent. */
export async function canSubscribeAgain(link: UnsubscribeTokenPayload): Promise<boolean> {
  return (await findSubscriber(link)) !== null && (await sendsContactMail(link.tenantId));
}

export type SubscribeAgainOutcome = 'sent' | 'daily_limit' | 'not_possible';

/** Email the confirmation link. The person stays unsubscribed until they open it. */
export async function sendSubscribeAgainLink(link: UnsubscribeTokenPayload): Promise<SubscribeAgainOutcome> {
  const { tenantId, email } = link;
  const subscriber = await findSubscriber(link);
  if (!subscriber || !(await sendsContactMail(tenantId))) return 'not_possible';
  if (!(await maySendConfirmationLink(tenantId, email))) return 'daily_limit';
  await BaseRepository.dbInstance
    .transaction()
    .execute((trx) => queueSubscriptionConfirmation(trx, { tenantId, email, ...subscriber }));
  return 'sent';
}
