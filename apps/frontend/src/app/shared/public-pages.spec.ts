import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { environment } from '../../environments/environment';
import { isOrganizationDomain, submitRefusalMessage, volunteerLinkDeliverySentence } from './public-pages';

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

describe('isOrganizationDomain', () => {
  const staff = environment.staffDomains;
  beforeEach(() => {
    (environment as { staffDomains: readonly string[] }).staffDomains = ['pplcrm.com', 'pages.dev'];
  });
  afterEach(() => {
    (environment as { staffDomains: readonly string[] }).staffDomains = staff;
  });

  it.each(['www.riversidechurch.org', 'give.riversidechurch.org', 'WWW.Example.CO.UK'])(
    'takes %s for an organization’s own domain',
    (host) => expect(isOrganizationDomain(host)).toBe(true),
  );

  it.each([
    'app.pplcrm.com',
    'pplcrm.com',
    'pplcrm-app.pages.dev',
    'preview.pplcrm-app.pages.dev',
    'localhost',
    'maple.localhost',
    '127.0.0.1',
    'intranet',
  ])('does not take %s for one', (host) => expect(isOrganizationDomain(host)).toBe(false));

  it('is not misled by a domain that only ends like ours', () => {
    expect(isOrganizationDomain('notpplcrm.com')).toBe(true);
  });
});
