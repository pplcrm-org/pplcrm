import { describe, expect, it } from 'vitest';

import { mailboxConnectErrorMessage } from './mailbox-connect-error';

describe('mailboxConnectErrorMessage', () => {
  it('gives a fixed message for each code the callback sends', () => {
    for (const code of ['access_denied', 'invalid_state', 'missing_code', 'provider_error', 'connection_failed']) {
      const message = mailboxConnectErrorMessage(code, 'Google');
      expect(message).toContain('Google');
      expect(message).not.toContain(code);
    }
  });

  it('names the provider it was asked about', () => {
    expect(mailboxConnectErrorMessage('access_denied', 'Microsoft')).toContain('Microsoft');
  });

  it('never shows text taken from the URL', () => {
    const crafted = 'Your account is suspended. Call 555-0100 now';
    const message = mailboxConnectErrorMessage(crafted, 'Google');
    expect(message).not.toContain('555');
    expect(message).toBe(mailboxConnectErrorMessage('connection_failed', 'Google'));
  });
});
