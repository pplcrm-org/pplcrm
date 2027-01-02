import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { GoogleOAuthService } from './google-oauth.service';
import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { OAUTH_CALLBACK_LIMIT_MESSAGE, oauthCallbackRetryAfterSec } from '../../lib/oauth-callback-limit';
import {
  OAUTH_CALLBACK_ERROR,
  clearOAuthNonce,
  decodeOAuthState,
  providerErrorCode,
  verifyOAuthNonce,
} from '../../lib/oauth-state';
import { bindRequestTenant } from '../../lib/tenant-context';

/** The provider redirect URI; also scopes the nonce cookie (lib/oauth-state.ts) to this callback. */
export function getCallbackUrl(): string {
  return env.googleRedirectUri ?? `${env.apiUrl}/auth/google/callback`;
}

let _oauthSvc: GoogleOAuthService | null = null;

function getOAuthService() {
  if (!_oauthSvc) {
    const db = BaseRepository.dbInstance;
    _oauthSvc = new GoogleOAuthService(db, {
      clientId: env.googleClientId ?? '',
      clientSecret: env.googleClientSecret ?? '',
      redirectUri: getCallbackUrl(),
    });
  }
  return _oauthSvc;
}

const googleSyncCallbackRoute: FastifyPluginCallback = (fastify, _opts, done) => {
  fastify.get('/callback', async (req: FastifyRequest, reply: FastifyReply) => {
    const { code, state, error } = req.query as Record<string, string | undefined>;

    // The SPA's origin (https://app.pplcrm.com in production, http://localhost:4200 in dev).
    const frontendBase = env.appUrl.replace(/\/+$/, '');
    const callbackUrl = getCallbackUrl();

    // Verify the HMAC-signed state; a forged/expired state yields null and is
    // rejected so an attacker cannot bind this mailbox to an arbitrary account.
    const parsedState = decodeOAuthState(state);

    // Only allow a relative path that doesn't start with // (prevents open redirect)
    const safeReturnTo = parsedState?.returnTo?.match(/^\/(?!\/)/) ? parsedState.returnTo : null;
    const returnBase = safeReturnTo ? `${frontendBase}${safeReturnTo}` : `${frontendBase}/settings`;
    const sep = (base: string) => (base.includes('?') ? '&' : '?');
    // Only fixed codes go into the URL: the provider's error_description is text anyone can put in a
    // crafted link, and the settings page would show it as if pplCRM said it.
    const fail = (errorCode: string) => reply.redirect(`${returnBase}${sep(returnBase)}google_error=${errorCode}`);

    if (error) {
      clearOAuthNonce(reply, 'google', callbackUrl);
      return fail(providerErrorCode(error));
    }

    if (!code || !state) {
      clearOAuthNonce(reply, 'google', callbackUrl);
      return fail(OAUTH_CALLBACK_ERROR.missingCode);
    }

    // The state must also come back to the browser that asked for it (its nonce cookie), or a consent
    // link sent to someone else would store their mailbox in the sender's workspace.
    if (!parsedState) {
      clearOAuthNonce(reply, 'google', callbackUrl);
      return fail(OAUTH_CALLBACK_ERROR.invalidState);
    }
    // verifyOAuthNonce clears the cookie itself, whatever the result.
    if (!verifyOAuthNonce(req, reply, 'google', callbackUrl, parsedState)) {
      return fail(OAUTH_CALLBACK_ERROR.invalidState);
    }

    const { userId, tenantId, campaignId } = parsedState;
    bindRequestTenant(tenantId);

    // Each browser can use a state once, but the token exchange is still limited for each person and
    // each address.
    const retryAfterSec = await oauthCallbackRetryAfterSec('google', req.ip, { tenantId, userId });
    if (retryAfterSec != null) {
      return reply.status(429).header('Retry-After', retryAfterSec).send({ error: OAUTH_CALLBACK_LIMIT_MESSAGE });
    }

    try {
      const oauthSvc = getOAuthService();
      const result = await oauthSvc.handleCallback(code, userId, tenantId, campaignId);
      // The settings page reads from the status that a mailbox waits to be confirmed.
      if (result === 'pending') return reply.redirect(returnBase);
      return reply.redirect(`${returnBase}${sep(returnBase)}google_connected=1`);
    } catch (err) {
      // Log the real cause server-side; never reflect internal error text back
      // into a user-facing redirect URL.
      fastify.log.error(err, 'Google OAuth callback failed');
      return fail(OAUTH_CALLBACK_ERROR.connectionFailed);
    }
  });

  done();
};

export default googleSyncCallbackRoute;
