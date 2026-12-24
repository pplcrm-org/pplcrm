import * as Sentry from '@sentry/node';
import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { PreconditionFailedError } from '../../../errors/app-errors';
import { html } from '../../../lib/html-escape';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { logger } from '../../../logger';

/**
 * Value of `last_sync_error` on a mailbox whose stored permission no longer works. Only the user can
 * repair that, by connecting the mailbox again, so `schedule_sync_jobs` skips rows that hold it.
 * Connecting again clears the column, and the next scheduled run includes the mailbox.
 */
export const RECONNECT_REQUIRED = 'Reconnect required';

type MailboxProvider = 'google' | 'ms';

const ACCOUNT_LABEL: Record<MailboxProvider, string> = { google: 'Google', ms: 'Microsoft' };

/** The provider will not renew access until the user connects the mailbox again. Retrying cannot help. */
export class MailboxReconnectRequiredError extends PreconditionFailedError {
  constructor(provider: MailboxProvider, opts?: { cause?: unknown }) {
    super(
      `${ACCOUNT_LABEL[provider]} no longer gives pplCRM access to this mailbox. Please reconnect it under Workspace → Email sync.`,
      undefined,
      opts,
    );
  }
}

/** Access could not be renewed for a reason that may pass, so the same request may work later. */
export function renewalFailedError(provider: MailboxProvider): PreconditionFailedError {
  return new PreconditionFailedError(
    `${ACCOUNT_LABEL[provider]} did not renew access to this mailbox. Please try again in a few minutes.`,
  );
}

/**
 * The settings page with the Reconnect button; `?campaign=` names the campaign of the mailbox, which
 * may not be the one that is selected. Only Admins and Owners can open it.
 */
const RECONNECT_PATH = '/workspace/email-sync';

interface MarkedMailbox {
  provider: MailboxProvider;
  tenantId: string;
  campaignId: string;
  reason: string;
  /** The address of the mailbox, when the provider told us. */
  address: string | null;
}

/**
 * Report a mailbox that has just been marked: to us, and to the people who can connect it again.
 * Callers call this only when the mark was newly set, so nobody is told twice.
 */
export async function reportReconnectRequired(db: Kysely<Models>, mailbox: MarkedMailbox): Promise<void> {
  const { provider, tenantId, campaignId, reason } = mailbox;
  logger.warn(
    { provider, tenantId, campaignId, reason },
    'Mailbox needs reconnecting; scheduled syncs skip it until the user connects it again',
  );
  Sentry.captureMessage('Mailbox needs reconnecting', {
    level: 'warning',
    tags: { provider, reason },
    extra: { tenantId, campaignId },
  });
  try {
    await notifyAdmins(db, mailbox);
  } catch (err) {
    // The mark is already stored and shown in settings. Failing the sync here would retry it.
    logger.error({ err, tenantId, campaignId }, 'Could not tell the admins that a mailbox needs reconnecting');
  }
}

/** One bell entry and one email for each Admin and Owner. */
async function notifyAdmins(db: Kysely<Models>, { provider, tenantId, campaignId, address }: MarkedMailbox) {
  const campaign = await db
    .selectFrom('campaigns')
    .select('name')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', campaignId)
    .executeTakeFirst();
  const admins = await db
    .selectFrom('authusers')
    .select(['id', 'email', 'first_name'])
    .where('tenant_id', '=', tenantId)
    .where('role', 'in', ['admin', 'owner'])
    .where('verified', '=', true)
    .where('deactivated_at', 'is', null)
    .where('deleted_at', 'is', null)
    .execute();
  if (admins.length === 0) return;

  const account = ACCOUNT_LABEL[provider];
  const mailbox = `${address ?? `The ${account} mailbox`}${campaign ? ` (${campaign.name})` : ''}`;
  const message = `${mailbox} has stopped syncing because ${account} no longer gives pplCRM access to it. Reconnect it to receive new email here.`;
  const link = `${RECONNECT_PATH}?campaign=${campaignId}`;
  const url = `${env.appUrl}${link}`;

  await db
    .insertInto('notifications')
    .values(
      admins.map((admin) => ({
        tenant_id: tenantId,
        user_id: admin.id,
        title: 'Reconnect a mailbox',
        message,
        type: 'warning',
        read: false,
        link,
      })),
    )
    .execute();

  const mail = new TransactionalEmailService({ defaultAudience: 'staff' });
  for (const admin of admins) {
    const greeting = `Hi ${admin.first_name || 'there'},`;
    await mail.enqueueMail(
      {
        to: admin.email,
        subject: 'A mailbox needs to be reconnected to pplCRM',
        text: `${greeting}\n\n${message}\n\nEmail already in your pplCRM inbox is kept. Reconnecting brings in the last 48 hours of email.\n\nReconnect it: ${url}`,
        html: html`<h2>Reconnect a mailbox</h2>
          <p>${greeting}</p>
          <p>${message}</p>
          <p>Email already in your pplCRM inbox is kept. Reconnecting brings in the last 48 hours of email.</p>
          <div class="btn-container"><a class="btn" href="${url}">Open email settings</a></div>`,
        tenant_id: tenantId,
      },
      db,
    );
  }
}
