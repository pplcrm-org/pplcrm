import * as Sentry from '@sentry/node';

import { PreconditionFailedError } from '../../../errors/app-errors';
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
      `${ACCOUNT_LABEL[provider]} no longer gives pplCRM access to this mailbox. Please reconnect it in Settings.`,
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

/** Report a mailbox that has just been marked. Callers call this only when the mark was newly set. */
export function reportReconnectRequired(args: {
  provider: MailboxProvider;
  tenantId: string;
  campaignId: string;
  reason: string;
}): void {
  logger.warn(args, 'Mailbox needs reconnecting; scheduled syncs skip it until the user connects it again');
  Sentry.captureMessage('Mailbox needs reconnecting', {
    level: 'warning',
    tags: { provider: args.provider, reason: args.reason },
    extra: { tenantId: args.tenantId, campaignId: args.campaignId },
  });
}
