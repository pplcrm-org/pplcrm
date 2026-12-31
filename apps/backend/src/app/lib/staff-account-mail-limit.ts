import { TooManyRequestsError } from '../errors/app-errors';
import { consumeRateLimit } from './durable-rate-limiter';
import { describeWait } from './retry-wait';

/**
 * Limits on account emails that an Admin or Owner causes for somebody else: an invitation, the same
 * invitation again, a password reset for a colleague, and a changed email address. This mail leaves from
 * pplCRM's own address and ahead of every other job, so the ordinary mail limits do not apply to it.
 *
 * Emails that people request for themselves ("Forgot password", sign-in codes) have their own keys and
 * are never counted or refused here.
 */
const PER_WORKSPACE_PER_HOUR = 30;
const PER_WORKSPACE_PER_DAY = 100;
/** To one address, from every workspace together: the nuisance lands on the person who reads it. */
const PER_ADDRESS_PER_HOUR = 3;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Count one such email, or refuse. Call it outside a transaction, after every other check. */
export async function assertStaffAccountMailAllowed(tenantId: string, address: string): Promise<void> {
  const limits = [
    {
      key: `staffAccountMail:address:${address.trim().toLowerCase()}`,
      limit: PER_ADDRESS_PER_HOUR,
      windowMs: HOUR_MS,
      reason: 'Several account emails were sent to this address recently.',
    },
    {
      key: `staffAccountMail:hour:${tenantId}`,
      limit: PER_WORKSPACE_PER_HOUR,
      windowMs: HOUR_MS,
      reason: `Your workspace can send ${PER_WORKSPACE_PER_HOUR} invitations and password resets an hour.`,
    },
    {
      key: `staffAccountMail:day:${tenantId}`,
      limit: PER_WORKSPACE_PER_DAY,
      windowMs: DAY_MS,
      reason: `Your workspace can send ${PER_WORKSPACE_PER_DAY} invitations and password resets a day.`,
    },
  ];
  for (const { key, limit, windowMs, reason } of limits) {
    const { allowed, retryAfterSec } = await consumeRateLimit(key, limit, windowMs);
    if (!allowed) {
      throw new TooManyRequestsError(`${reason} Try again ${describeWait(retryAfterSec * 1000)}.`, { retryAfterSec });
    }
  }
}
