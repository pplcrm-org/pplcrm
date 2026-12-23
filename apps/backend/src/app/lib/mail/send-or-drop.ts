import { logger } from '../../logger';
import { JobPostponedError } from '../jobs/job-errors';
import type { SendMailOptions, TransactionalEmailService } from './transactional-mail.service';
import { TransactionalSendBlockedError } from './transactional-send-guard';

/** Wait before trying again when the refusal does not say when the hourly limit ends. */
const DEFAULT_WAIT_MS = 20 * 60 * 1000;

/** How long mail with no date of its own waits for the hourly limit. */
export const MAX_MAIL_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * Send one transactional message from a background job, dropping it if the anti-abuse gate
 * refuses it.
 *
 * The gate (./transactional-send-guard.ts) throws {@link TransactionalSendBlockedError} when the
 * workspace is suspended, has sending paused, or is over its hourly cap for that audience. A
 * suspension or a pause does not clear inside a retry window, so a retry only burns the job's
 * attempts and dead-letters it. The hourly cap does clear: use {@link sendMailOrPostpone} for mail to
 * supporters, and this function for a notice to staff, which can be read in the app as well.
 *
 * This deliberately lives outside {@link TransactionalEmailService} rather than being a method on
 * it. Dropping is the right policy for a background job and the wrong policy for a request path,
 * where the caller usually needs to know the message did not go out. Taking the service as an
 * argument also lets each job keep its own `defaultAudience`.
 *
 * Every error other than a gate refusal propagates, so the worker still retries a genuine
 * delivery failure.
 *
 * @param context short description of what the message was, for the log line
 * @returns true when the message was handed to the provider, false when the gate withheld it
 */
export function sendMailOrDrop(
  mailService: TransactionalEmailService,
  message: SendMailOptions,
  context: string,
): Promise<boolean> {
  return sendOrHandleRefusal(mailService, message, context);
}

/**
 * As {@link sendMailOrDrop}, but a message refused by the hourly limit is sent later: this throws a
 * {@link JobPostponedError}, and the worker runs the same job again when the limit ends. After
 * `until` the message is dropped.
 *
 * Only for a job that sends one message and has done nothing else that must not be repeated.
 */
export function sendMailOrPostpone(
  mailService: TransactionalEmailService,
  message: SendMailOptions,
  context: string,
  until: Date,
): Promise<boolean> {
  return sendOrHandleRefusal(mailService, message, context, until);
}

async function sendOrHandleRefusal(
  mailService: TransactionalEmailService,
  message: SendMailOptions,
  context: string,
  postponeUntil?: Date,
): Promise<boolean> {
  try {
    await mailService.sendMail(message);
    return true;
  } catch (err) {
    if (!(err instanceof TransactionalSendBlockedError)) throw err;
    if (err.reason === 'rate_capped' && postponeUntil) {
      const retryAt = err.retryAt ?? new Date(Date.now() + DEFAULT_WAIT_MS);
      if (retryAt < postponeUntil) throw new JobPostponedError(`Hourly email limit reached: ${context}`, retryAt);
    }
    logger.warn(
      {
        context,
        to: message.to,
        tenantId: message.tenant_id ?? null,
        audience: message.audience ?? null,
        reason: err.message,
      },
      'Transactional email withheld by the send guard — dropped rather than retried',
    );
    return false;
  }
}
