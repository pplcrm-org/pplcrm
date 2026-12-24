import { TooManyRequestsError } from '../errors/app-errors';
import { checkSharedRateLimit } from './durable-rate-limiter';

/**
 * The limit on the mailbox-connection callbacks (/auth/google/callback, /auth/ms/callback).
 *
 * The callbacks need no session: the signed `state` is the credential, and it stays valid for ten
 * minutes and can be sent again. Each accepted request calls the provider's token endpoint with our
 * client secret and can write mailbox tokens, so a person holding one valid `state` could repeat that
 * without end. A request with no valid `state` does no work and is not counted.
 */

const WINDOW_MS = 15 * 60 * 1000;
/** One person connects a mailbox a few times at most: a wrong account, a declined consent, a retry. */
const PER_USER_LIMIT = 10;
/** Everyone in one office shares an address. The same number as the tenant approval link. */
const PER_ADDRESS_LIMIT = 30;

export const OAUTH_CALLBACK_LIMIT_MESSAGE =
  'Too many attempts to connect a mailbox. Please wait a few minutes, then start again under Workspace → Email sync.';

export type OAuthCallbackProvider = 'google' | 'ms';

function retryAfterSecOf(err: TooManyRequestsError): number {
  const data = err.data;
  const seconds =
    typeof data === 'object' && data !== null && 'retryAfterSec' in data && typeof data.retryAfterSec === 'number'
      ? data.retryAfterSec
      : WINDOW_MS / 1000;
  return Math.max(1, Math.ceil(seconds));
}

/**
 * Count one callback that is about to exchange its code. Returns null when it may go on, or the
 * number of seconds to wait when the person or the address has used up the limit.
 */
export async function oauthCallbackRetryAfterSec(
  provider: OAuthCallbackProvider,
  ip: string,
  caller: { tenantId: string; userId: string },
): Promise<number | null> {
  try {
    await checkSharedRateLimit(
      `oauth-callback:${provider}:user:${caller.tenantId}:${caller.userId}`,
      PER_USER_LIMIT,
      WINDOW_MS,
    );
    await checkSharedRateLimit(`oauth-callback:${provider}:ip:${ip}`, PER_ADDRESS_LIMIT, WINDOW_MS);
    return null;
  } catch (err) {
    if (err instanceof TooManyRequestsError) return retryAfterSecOf(err);
    throw err;
  }
}
