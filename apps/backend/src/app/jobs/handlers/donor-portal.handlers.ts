import { formatMoney, toWorkspaceCurrency } from '@common';
import type { Kysely, Transaction } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { logger } from '../../logger';
import { html } from '../../lib/html-escape';
import { MAX_MAIL_WAIT_MS, sendMailOrPostpone } from '../../lib/mail/send-or-drop';
import { TransactionalEmailService, type SendMailOptions } from '../../lib/mail/transactional-mail.service';
import { isOpenTransaction } from '../../lib/statement-timeout';
import { notificationEnabled } from '../../lib/profile-preferences';
import { publicOrgName } from '../../lib/public-tenant';
import { hashToken } from '../../lib/token-hash';
import { DonorPortalController } from '../../modules/donor-portal/controller';
import { donorPortalUrl } from '../../modules/donor-portal/portal-url';
import { findJobCreatedAt } from '../../lib/jobs/job-created-at';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';

/**
 * The self-request path's second half. The public route already answered an identical 200 —
 * whether this job finds a person decides only what happens NEXT, invisibly to the requester:
 * a match gets a fresh giving-portal link by email; no match ends here, silently.
 *
 * Only the hash of a link is stored, so a later try cannot send the same link again. A link whose
 * email did not go out is therefore deleted, and the next try makes a new one.
 */
export async function handleSendDonorPortalLink(
  job: JobPayloadOf<'send-donor-portal-link'>,
  db: Kysely<Models>,
  jobId?: string,
): Promise<void> {
  const email = job.email.trim().toLowerCase();
  if (!email) return;

  const candidates = await db
    .selectFrom('persons')
    .select(['id', 'first_name'])
    .where('tenant_id', '=', job.tenant_id)
    .where('deceased_at', 'is', null)
    .where((eb) => eb.or([eb('email', '=', email), eb('email2', '=', email)]))
    .orderBy('created_at', 'desc')
    .execute();
  if (candidates.length === 0) return; // deliberate silence — see the doc comment

  // Several people can share an address line; prefer the one who has actually given.
  let person = candidates[0];
  if (candidates.length > 1) {
    const withGift = await db
      .selectFrom('donations')
      .select('person_id')
      .where('tenant_id', '=', job.tenant_id)
      .where(
        'person_id',
        'in',
        candidates.map((c) => String(c.id)),
      )
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    if (withGift?.person_id) {
      person = candidates.find((c) => String(c.id) === String(withGift.person_id)) ?? person;
    }
  }
  if (!person) return;

  const tenant = await db.selectFrom('tenants').select('slug').where('id', '=', job.tenant_id).executeTakeFirst();
  if (!tenant?.slug) return;

  const controller = new DonorPortalController();
  const minted = await controller.mintLink(job.tenant_id, String(person.id), null);
  const url = donorPortalUrl(String(tenant.slug), minted.token);

  let sent = false;
  try {
    sent = await emailDonorPortalLink(db, job.tenant_id, { to: email, firstName: person.first_name, url }, jobId);
  } finally {
    if (!sent) await deleteUnsentLink(db, job.tenant_id, minted.token);
  }
}

/** Returns false when the workspace may not send mail, and throws when the job must run again. */
async function emailDonorPortalLink(
  db: Kysely<Models>,
  tenantId: string,
  { to, firstName, url }: { to: string; firstName: string | null; url: string },
  jobId: string | undefined,
): Promise<boolean> {
  const orgName = await publicOrgName(tenantId);
  const askedAt = await findJobCreatedAt(db, jobId);
  const message: SendMailOptions = {
    to,
    subject: `Your giving page for ${orgName}`,
    text: `Hi ${firstName || 'there'},\n\nHere is your personal giving page for ${orgName} — your giving history, receipts, and monthly gift settings:\n\n${url}\n\nIf you didn't ask for this link, you can ignore this email.`,
    // The first name and the organization name are typed by people (a donor on a public form, a
    // workspace admin in settings): `html` escapes them. The subject and text body are plain text.
    html: html`<p>Hi ${firstName || 'there'},</p>
      <p>
        Here is your personal giving page for ${orgName} — your giving history, receipts, and monthly gift settings:
      </p>
      <div class="btn-container"><a href="${url}" class="btn">Open your giving page</a></div>
      <p>If you didn't ask for this link, you can ignore this email.</p>`,
    tenant_id: tenantId,
    audience: 'contact',
  };
  const lastRetryAt = new Date(askedAt.getTime() + MAX_MAIL_WAIT_MS);
  return sendMailOrPostpone(new TransactionalEmailService(), message, 'giving-page link', lastRetryAt);
}

/** Logs its own failure: the reason the email was not sent must reach the worker. */
async function deleteUnsentLink(db: Kysely<Models>, tenantId: string, token: string): Promise<void> {
  try {
    await db
      .deleteFrom('donor_portal_links')
      .where('tenant_id', '=', tenantId)
      .where('token_hash', '=', hashToken(token))
      .execute();
  } catch (err) {
    logger.error({ err, tenantId }, 'Could not delete a giving-page link that was never emailed');
  }
}

/**
 * A pledge was cancelled (by the donor on their giving page, or via a Stripe-side cancellation).
 * Bell + email to every active admin/owner, each half behind that user's own
 * donor_pledge_cancelled / donor_pledge_cancelled_in_app preference.
 */
export async function handleNotifyDonorPledgeCancelled(
  job: JobPayloadOf<'notify-donor-pledge-cancelled'>,
  db: Kysely<Models>,
): Promise<void> {
  const pledge = await db
    .selectFrom('donation_pledges')
    .leftJoin('persons', 'persons.id', 'donation_pledges.person_id')
    .select([
      'donation_pledges.monthly_amount',
      'donation_pledges.currency',
      'donation_pledges.person_id',
      db.fn.coalesce('persons.first_name', 'donation_pledges.first_name').as('first_name'),
      db.fn.coalesce('persons.last_name', 'donation_pledges.last_name').as('last_name'),
    ])
    .where('donation_pledges.tenant_id', '=', job.tenant_id)
    .where('donation_pledges.id', '=', job.pledge_id)
    .executeTakeFirst();
  if (!pledge) return;

  const donorName = [pledge.first_name, pledge.last_name].filter(Boolean).join(' ') || 'A donor';
  const amount = `${formatMoney(Number(pledge.monthly_amount), toWorkspaceCurrency(pledge.currency))}/month`;
  const how = job.source === 'portal' ? 'from their giving portal' : 'through the payment provider';
  const summary = `${donorName} cancelled their ${amount} gift ${how}.`;

  const admins = await db
    .selectFrom('authusers')
    .leftJoin('profiles', 'profiles.auth_id', 'authusers.id')
    .select(['authusers.id', 'authusers.email', 'authusers.first_name', 'profiles.preferences as profile_preferences'])
    .where('authusers.tenant_id', '=', job.tenant_id)
    .where('authusers.role', 'in', ['admin', 'owner'])
    .where('authusers.deactivated_at', 'is', null)
    .where('authusers.deleted_at', 'is', null)
    .execute();

  // One transaction, with one queued email per person: a failure leaves nothing behind, so the job can
  // be tried again without a second notice, and a mail provider that does not answer holds up one email.
  const work = async (trx: Transaction<Models>): Promise<void> => {
    const { NotificationsRepo } = await import('../../modules/notifications/repositories/notifications.repo');
    const notificationsRepo = new NotificationsRepo();
    const staffMail = new TransactionalEmailService({ defaultAudience: 'staff' });
    for (const admin of admins) {
      if (notificationEnabled(admin.profile_preferences, 'donor_pledge_cancelled_in_app')) {
        await notificationsRepo.pushNotification(
          {
            tenant_id: job.tenant_id,
            user_id: String(admin.id),
            title: 'Monthly pledge cancelled',
            message: summary,
            type: 'donations',
            link: '/donations/pledges',
          },
          trx,
        );
      }
      if (notificationEnabled(admin.profile_preferences, 'donor_pledge_cancelled') && admin.email) {
        await staffMail.enqueueMail(
          {
            to: admin.email,
            subject: 'A donor cancelled their monthly pledge',
            notificationSettingsLink: true,
            tenant_id: job.tenant_id,
            text: `Hi ${admin.first_name || 'there'},\n\n${summary}\n\nSee your pledges under Donations → Pledges: ${env.appUrl}/donations/pledges`,
            // `summary` carries the donor's name as the donor typed it on the public donation
            // form: `html` escapes it here. The text body and the bell use it as plain text.
            html: html`<h2>Monthly pledge cancelled</h2>
              <p>Hi ${admin.first_name || 'there'},</p>
              <p>${summary}</p>
              <div class="btn-container">
                <a href="${env.appUrl}/donations/pledges" class="btn">Review pledges</a>
              </div>`,
          },
          trx,
        );
      }
    }
  };
  await (isOpenTransaction(db) ? work(db) : db.transaction().execute(work));
}
