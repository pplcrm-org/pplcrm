import { describe, expect, it } from 'vitest';
import { submitRefusalMessage, volunteerLinkDeliverySentence } from './public-pages';

describe('submitRefusalMessage', () => {
  const copy = { refused: 'Not submitted.', unconfirmed: 'We couldn’t confirm it.' };

  it('shows the server’s own reason', () => {
    expect(submitRefusalMessage(400, { error: 'Email is required.' }, copy)).toBe('Email is required.');
  });

  it('is definite for a refusal without a reason, and uncertain for a server failure', () => {
    expect(submitRefusalMessage(413, null, copy)).toBe('Not submitted.');
    expect(submitRefusalMessage(502, null, copy)).toBe('We couldn’t confirm it.');
    expect(submitRefusalMessage(500, { error: '' }, copy)).toBe('We couldn’t confirm it.');
  });
});

describe('volunteerLinkDeliverySentence', () => {
  it.each([
    [{ email: true, sms: true, sms_limit_reached: false }, 'We’ll email and text the link.'],
    [{ email: true, sms: false, sms_limit_reached: false }, 'We’ll email the link.'],
    [{ email: false, sms: true, sms_limit_reached: false }, 'We’ll text the link.'],
    [{ email: false, sms: false, sms_limit_reached: false }, null],
    [
      { email: true, sms: false, sms_limit_reached: true },
      'We’ll email the link. It won’t go by text, because the text message limit is reached.',
    ],
    [{ email: false, sms: false, sms_limit_reached: true }, null],
  ])('%o', (sent, expected) => {
    expect(volunteerLinkDeliverySentence(sent)).toBe(expected);
  });
});
