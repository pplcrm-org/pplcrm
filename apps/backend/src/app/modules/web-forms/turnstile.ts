import { isIP } from 'net';

import { SIGNUP_BOT_CHECK_ACTION } from '@common';

import { env } from '../../../env';
import { BadRequestError } from '../../errors/app-errors';
import { logger } from '../../logger';

/**
 * Cloudflare Turnstile: the bot check on public donation forms and on workspace sign-up.
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */

/** The form field the donation page sends the token in. */
export const TURNSTILE_TOKEN_FIELD = 'cf-turnstile-response';
/** Given to the widget and returned by Cloudflare, so a token made for another form is refused. */
export const TURNSTILE_ACTION = 'donation';

interface BotCheck {
  action: string;
  missing: string;
  refused: string;
  isOurHostname: (hostname: string) => boolean;
  error: new (message: string) => BadRequestError;
}

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const SITEVERIFY_TIMEOUT_MS = 5000;
/** Cloudflare's documented maximum. Anything longer is not a token. */
const MAX_TOKEN_LENGTH = 2048;
/** Cloudflare's published test secrets. Their answers carry no action and the hostname example.com. */
const TEST_SECRET = /^[123]x0+AA$/;

/** The submission carried no usable token. A browser that posted plain HTML is sent to a page with the check. */
export class DonationCheckError extends BadRequestError {}

const DONATION_CHECK: BotCheck = {
  action: TURNSTILE_ACTION,
  missing:
    'Your donation was not submitted because the security check was not completed. Complete the check and try again.',
  refused:
    'Your donation was not submitted because the security check failed or expired. Complete the check again and resubmit.',
  // Our own page shows the widget at `<org>.<public base domain>` and on the API's host.
  isOurHostname: (hostname) => {
    const base = env.publicBaseDomain;
    return hostname === base || hostname.endsWith(`.${base}`) || hostname === new URL(env.apiUrl).hostname;
  },
  error: DonationCheckError,
};

/** Workspace sign-up, on the CRM app's own host. */
export const SIGNUP_CHECK: BotCheck = {
  action: SIGNUP_BOT_CHECK_ACTION,
  missing:
    'Your workspace was not created because the security check was not completed. Complete the check and try again.',
  refused:
    'Your workspace was not created because the security check failed or expired. Complete the check again and resubmit.',
  isOurHostname: (hostname) => hostname === new URL(env.appUrl).hostname,
  error: BadRequestError,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The public site key, or undefined when the check is off because a key is missing. */
export function turnstileSiteKey(): string | undefined {
  return env.turnstileSecretKey ? env.turnstileSiteKey || undefined : undefined;
}

export function warnIfTurnstileIsOff(): void {
  if (process.env['NODE_ENV'] !== 'production' || turnstileSiteKey()) return;
  logger.warn(
    'The bot check on public donation forms and workspace sign-up is off: set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY to turn it on.',
  );
}

/**
 * Take the token out of a submitted body before anything else reads the body, so the token is never
 * treated as an answer. It can also be longer than an answer may be.
 */
export function splitTurnstileToken(body: unknown): { token: string; answers: unknown } {
  if (!isRecord(body)) return { token: '', answers: body };
  const { [TURNSTILE_TOKEN_FIELD]: token, ...answers } = body;
  return { token: typeof token === 'string' ? token.trim() : '', answers };
}

/**
 * Throws the check's own error unless Cloudflare confirms the token. Does nothing when the check is
 * off. When Cloudflare cannot answer, the submission is accepted: an outage there must not stop
 * donations or sign-ups, and the request limits still apply.
 */
export async function assertTurnstilePassed(
  token: string,
  visitorAddress: string,
  check: BotCheck = DONATION_CHECK,
): Promise<void> {
  const secret = env.turnstileSecretKey;
  if (!secret || !turnstileSiteKey()) return;
  if (!token) throw new check.error(check.missing);
  if (token.length > MAX_TOKEN_LENGTH) throw new check.error(check.refused);

  const request = new URLSearchParams({ secret, response: token });
  // For IPv6 we hold only the visitor's network, not the address (lib/edge-visitor.ts), so it is left out.
  if (isIP(visitorAddress) === 4) request.set('remoteip', visitorAddress);

  let text: string;
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      body: request,
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
    });
    if (response.status >= 500) throw new Error(`Cloudflare answered ${response.status}`);
    text = await response.text();
  } catch (err) {
    logger.warn(
      { err, action: check.action },
      'Turnstile could not be reached — accepting the submission without the bot check',
    );
    return;
  }

  const result = parseResult(text);
  const errorCodes = Array.isArray(result['error-codes']) ? result['error-codes'].map(String) : [];
  if (result['success'] !== true) {
    if (errorCodes.includes('internal-error')) {
      logger.warn({ errorCodes, action: check.action }, 'Turnstile had an internal error — accepting the submission');
      return;
    }
    if (errorCodes.some((code) => code.endsWith('input-secret'))) {
      logger.error(
        { errorCodes },
        'Cloudflare rejected TURNSTILE_SECRET_KEY — every public donation and sign-up is being refused',
      );
    }
    throw new check.error(check.refused);
  }
  if (TEST_SECRET.test(secret)) return;
  const hostname = result['hostname'];
  if (result['action'] !== check.action || typeof hostname !== 'string' || !check.isOurHostname(hostname)) {
    logger.warn(
      { action: result['action'], hostname, expected: check.action },
      'Turnstile token was made for another form or website',
    );
    throw new check.error(check.refused);
  }
}

function parseResult(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
