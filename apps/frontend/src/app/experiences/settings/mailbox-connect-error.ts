/** The mailbox provider named in the messages below. */
export type MailboxProviderName = 'Google' | 'Microsoft';

/**
 * The message shown for the `google_error` / `ms_error` code the mailbox-connection callback puts in
 * the URL (backend `OAUTH_CALLBACK_ERROR`, lib/oauth-state.ts).
 *
 * Only fixed text is ever shown. The query parameter is part of a URL anyone can build and send, so
 * its value is never displayed: an unknown code gets the generic message.
 */
export function mailboxConnectErrorMessage(code: string, provider: MailboxProviderName): string {
  switch (code) {
    case 'access_denied':
      return `${provider} sign-in was cancelled, or access was not granted. Connect again and allow access to continue.`;
    case 'invalid_state':
      return `This ${provider} sign-in expired or was started in a different browser. Click Connect to start again.`;
    case 'missing_code':
      return `${provider} did not finish the sign-in. Please try again.`;
    case 'provider_error':
      return `${provider} reported a problem during sign-in. Please try again.`;
    case 'connection_failed':
    default:
      return `The ${provider} mailbox could not be connected. Please try again.`;
  }
}
