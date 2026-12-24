import type { Transaction } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { html } from '../../lib/html-escape';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';

/**
 * Tells people that pplCRM stopped their sending on its own: a bell entry and an email to the
 * newsletter's creator and to every Owner and Admin, each person once per pause.
 *
 * Everything is written in the transaction that records the pause, so a pause is never silent and a
 * rolled-back pause announces nothing. There is no notification setting for it, as with the other
 * notices about a send that did not happen: whoever switched it off would not learn that mail stopped.
 */
type Trx = Transaction<Models>;

/** Bell `type` of every notice about a blocked workspace; also how "already told" is recognised. */
const WORKSPACE_NOTICE = 'sending_paused';
const NEWSLETTER_NOTICE = 'newsletter_paused';
const NOT_SENT_NOTICE = 'newsletter_not_sent';
const NEWSLETTERS_PATH = '/newsletters';

/** Why a newsletter was stopped part-way. */
export type NewsletterPauseCause = 'workspace_blocked' | 'payment' | 'send_failed';

interface Notice {
  type: string;
  title: string;
  /** What was paused, why, and what to do, as one plain-text paragraph. */
  message: string;
  link: string;
}

const WHAT_TO_DO = 'Contact support to review it and turn sending back on.';

/** The stored reason is `<rule>` or `<rule>:<id of the newsletter or import>`. */
function parseReason(reason: string): { rule: string; subjectId: string | null } {
  const [rule = '', subjectId] = reason.split(':');
  return { rule, subjectId: subjectId ?? null };
}

/** One sentence on why, for the reasons the sending guards store. */
function whyPaused(rule: string, newsletterName: string | null): string {
  const newsletter = newsletterName ? `the newsletter "${newsletterName}"` : 'a newsletter';
  switch (rule) {
    case 'hard_bounce_rate':
      return `More than 5% of the emails in ${newsletter} bounced because the address does not exist.`;
    case 'automation_hard_bounce_rate':
      return 'More than 5% of your automation emails in the last 7 days bounced because the address does not exist.';
    case 'import_bad_email_rate':
      return 'A contact import contained a high share of email addresses that cannot receive mail.';
    case 'spam_complaint_rate':
      return `More than 1% of the people who were sent ${newsletter} reported it as spam.`;
    case 'automation_spam_complaint_rate':
      return 'More than 1% of your automation emails in the last 7 days were reported as spam.';
    default:
      return 'An automatic check found a problem with recent sending.';
  }
}

async function loadNewsletter(trx: Trx, tenantId: string, id: string) {
  return trx
    .selectFrom('newsletters')
    .select(['id', 'name', 'createdby_id'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
}

/**
 * The whole workspace was stopped. Call once, when the pause or suspension is first recorded, with the
 * time that was stored on the tenant: a newsletter stopped by it later uses that time to see who has
 * already been told.
 */
export async function notifySendingPaused(
  trx: Trx,
  input: { tenantId: string; reason: string; at: Date; suspended: boolean },
): Promise<void> {
  const { rule, subjectId } = parseReason(input.reason);
  const aboutNewsletter = rule === 'hard_bounce_rate' || rule === 'spam_complaint_rate';
  const newsletter = aboutNewsletter && subjectId ? await loadNewsletter(trx, input.tenantId, subjectId) : undefined;
  const why = whyPaused(rule, newsletter?.name ?? null);

  await deliver(trx, {
    tenantId: input.tenantId,
    creatorId: newsletter?.createdby_id ?? null,
    at: input.at,
    suspended: input.suspended,
    notice: {
      type: WORKSPACE_NOTICE,
      title: input.suspended ? 'Your workspace is suspended' : 'Sending is paused for your workspace',
      message: input.suspended
        ? `Your workspace is suspended: nobody can sign in and no newsletters or automation emails go out. ${why} ${WHAT_TO_DO}`
        : `Newsletters and automation emails are paused for your whole workspace. ${why} ${WHAT_TO_DO} After that, open any paused newsletter and choose Resume sending.`,
      link: newsletter ? `${NEWSLETTERS_PATH}/${newsletter.id}` : NEWSLETTERS_PATH,
    },
  });
}

/** One newsletter was stopped part-way. Call once, when its status changes to paused. */
export async function notifyNewsletterPaused(
  trx: Trx,
  input: {
    tenantId: string;
    newsletterId: string;
    cause: NewsletterPauseCause;
    /** For `send_failed`: what went wrong and what to do, when that is known. */
    failure?: string;
  },
): Promise<void> {
  const newsletter = await loadNewsletter(trx, input.tenantId, input.newsletterId);
  if (!newsletter) return;
  const stopped = `The newsletter "${newsletter.name}" stopped before it reached everyone.`;
  const title = `Newsletter paused: ${newsletter.name}`;
  const link = `${NEWSLETTERS_PATH}/${newsletter.id}`;
  const base = { tenantId: input.tenantId, creatorId: newsletter.createdby_id, at: new Date() };

  switch (input.cause) {
    case 'workspace_blocked': {
      const tenant = await trx
        .selectFrom('tenants')
        .select(['suspended_at', 'sending_paused_at'])
        .where('id', '=', input.tenantId)
        .executeTakeFirst();
      const blockedAt = tenant?.suspended_at ?? tenant?.sending_paused_at ?? null;
      await deliver(trx, {
        ...base,
        suspended: tenant?.suspended_at != null,
        // The workspace notice already reached the Owners and Admins; this is the same pause.
        toldSince: blockedAt ? new Date(blockedAt) : null,
        notice: {
          type: WORKSPACE_NOTICE,
          title,
          message: `${stopped} Sending is paused for your whole workspace. ${WHAT_TO_DO} After that, open the newsletter and choose Resume sending.`,
          link,
        },
      });
      return;
    }
    case 'payment':
      await deliver(trx, {
        ...base,
        suspended: false,
        notice: {
          type: NEWSLETTER_NOTICE,
          title,
          message: `${stopped} Your last subscription payment did not go through. Ask a workspace Owner or Admin to update the payment method in Workspace → Billing, then open the newsletter and choose Resume sending.`,
          link,
        },
      });
      return;
    case 'send_failed':
      await deliver(trx, {
        ...base,
        suspended: false,
        notice: {
          type: NEWSLETTER_NOTICE,
          title,
          message: `${stopped} ${input.failure ?? 'Sending failed after several automatic tries. Open the newsletter and choose Resume sending. If it pauses again, contact support.'}`,
          link,
        },
      });
      return;
    default: {
      const _exhaustive: never = input.cause;
      return _exhaustive;
    }
  }
}

/** A send was refused before the first email by the last checks. Tells the person who sent it. */
export async function notifyNewsletterReturnedToDraft(
  trx: Trx,
  input: { tenantId: string; newsletterId: string; senderId: string; refusal: string | null },
): Promise<void> {
  const newsletter = await loadNewsletter(trx, input.tenantId, input.newsletterId);
  if (!newsletter) return;
  const sender = await trx
    .selectFrom('authusers')
    .select('id')
    .where('tenant_id', '=', input.tenantId)
    .where('id', '=', input.senderId)
    .where('deactivated_at', 'is', null)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  const why = input.refusal
    ? input.refusal
    : 'The deliverability check could not be completed. Open the newsletter and send it again.';
  await deliver(trx, {
    tenantId: input.tenantId,
    creatorId: input.senderId,
    // Owners and Admins are told only when the sender has left, so that somebody is.
    onlyCreator: sender != null,
    at: new Date(),
    suspended: false,
    notice: {
      type: NOT_SENT_NOTICE,
      title: `Newsletter not sent: ${newsletter.name}`,
      message: `The newsletter "${newsletter.name}" was not sent to anyone and is back in your drafts. ${why}`,
      link: `${NEWSLETTERS_PATH}/${newsletter.id}`,
    },
  });
}

async function deliver(
  trx: Trx,
  input: {
    tenantId: string;
    creatorId: string | null;
    onlyCreator?: boolean;
    at: Date;
    suspended: boolean;
    /** Leave out people who got a workspace notice at or after this time. */
    toldSince?: Date | null;
    notice: Notice;
  },
): Promise<void> {
  const { tenantId, creatorId, onlyCreator, at, suspended, toldSince, notice } = input;
  const people = await trx
    .selectFrom('authusers')
    .select(['id', 'email', 'first_name'])
    .where('tenant_id', '=', tenantId)
    .where('deactivated_at', 'is', null)
    .where('deleted_at', 'is', null)
    .where((eb) =>
      eb.or([
        ...(onlyCreator ? [] : [eb('role', 'in', ['admin', 'owner'])]),
        ...(creatorId === null ? [] : [eb('id', '=', String(creatorId))]),
      ]),
    )
    .$if(toldSince != null, (qb) =>
      qb.where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('notifications')
              .select('notifications.id')
              .where('notifications.tenant_id', '=', tenantId)
              .whereRef('notifications.user_id', '=', 'authusers.id')
              .where('notifications.type', '=', WORKSPACE_NOTICE)
              .where('notifications.created_at', '>=', toldSince ?? at),
          ),
        ),
      ),
    )
    .execute();
  if (people.length === 0) return;

  await trx
    .insertInto('notifications')
    .values(
      people.map((person) => ({
        tenant_id: tenantId,
        user_id: String(person.id),
        title: notice.title,
        message: notice.message,
        type: notice.type,
        read: false,
        link: notice.link,
        created_at: at,
      })),
    )
    .execute();

  // Staff mail is withheld from a suspended workspace; this is the message that says it is suspended.
  const mail = new TransactionalEmailService({ defaultAudience: suspended ? 'account' : 'staff' });
  const url = `${env.appUrl}${notice.link}`;
  for (const person of people) {
    if (!person.email) continue;
    const greeting = `Hi ${person.first_name || 'there'},`;
    // Nobody can sign in to a suspended workspace, so there is no page to send them to.
    const button = suspended
      ? ''
      : html`<div class="btn-container"><a class="btn" href="${url}">Open newsletters</a></div>`;
    await mail.enqueueMail(
      {
        to: person.email,
        subject: notice.title,
        text: `${greeting}\n\n${notice.message}${suspended ? '' : `\n\nOpen newsletters: ${url}`}`,
        html: html`<h2>${notice.title}</h2>
          <p>${greeting}</p>
          <p>${notice.message}</p>
          ${button}`,
        tenant_id: tenantId,
      },
      trx,
    );
  }
}
