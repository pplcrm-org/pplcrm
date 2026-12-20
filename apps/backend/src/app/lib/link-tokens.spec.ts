import { describe, expect, it } from 'vitest';

import { REDACTED, redactLinkTokens, scrubEventLinkTokens } from './link-tokens';

/**
 * Every kind of private link the product sends, in the form it takes in an address. Whoever holds
 * one can use it, so none of them may reach Sentry.
 */
const CODE = 'Abc123_LINK-CODE.x';
const HOST = 'https://app.example.com';
const LINKS: Record<string, string> = {
  'volunteer assignment page': `/t/${CODE}`,
  'retired delivery route page': `/r/${CODE}`,
  'volunteer join page': `/j/${CODE}`,
  'approve-by-text page': `/a/${CODE}`,
  'organizer page': `/o/${CODE}`,
  'donor page': `/g/${CODE}`,
  'email verification page': `/verify-email?code=${CODE}`,
  'password reset and invitation page': `/new-password?code=${CODE}`,
  'sender address page': `/verify-sender-email?token=${CODE}`,
  'subscription page': `/confirm-subscription?token=${CODE}`,
  'cancel workspace deletion page': `/cancel-deletion?tid=7&token=${CODE}`,
  'assignment API': `/api/canvass/t/${CODE}`,
  'assignment results API': `/api/canvass/t/${CODE}/results`,
  'volunteer access API': `/api/companion/access?kind=canvass&token=${CODE}`,
  'approve-by-text API': `/api/companion/approve/${CODE}`,
  'organizer API': `/api/companion/organizer/${CODE}/decide`,
  'donor page API': `/api/donor-portal/${CODE}/pledges/4/cancel`,
  'unsubscribe API': `/api/unsubscribe/${CODE}`,
  'workspace approval API': `/api/tenant-approval/${CODE}`,
  'signed file download': `/api/files/download/7?st=${CODE}`,
  'signed attachment': `/api/emails/7/attachments/8?st=${CODE}`,
  'mailbox connection answer': `/api/google/oauth/callback?code=${CODE}&state=${CODE}`,
  'encoded address inside another': `/signin?returnUrl=%2Ft%2F${CODE}`,
};

describe.each(Object.entries(LINKS))('%s', (_name, link) => {
  it('is removed from every part of a Sentry event', () => {
    const url = `${HOST}${link}`;
    const event = {
      message: `Could not load ${url}.`,
      logentry: { message: 'Could not load %s', params: [url] },
      transaction: `GET ${link}`,
      fingerprint: [link],
      request: { url, query_string: link.split('?')[1] ?? '', headers: { referer: url, accept: '*/*' } },
      breadcrumbs: [{ category: 'http', message: `GET ${url}`, data: { url, 'http.query': link.split('?')[1], n: 1 } }],
      tags: { path: link },
      extra: { nested: { list: [{ link: `see "${url}"` }] }, token: CODE },
      contexts: { response: { location: url } },
      exception: { values: [{ type: 'Error', value: `Request failed: ${url}`, mechanism: { data: { url } } }] },
    };
    scrubEventLinkTokens(event);
    expect(JSON.stringify(event)).not.toContain('LINK-CODE');
    expect(event.request.headers.accept).toBe('*/*');
    expect(event.breadcrumbs[0]?.data.n).toBe(1);
    expect(event.request.url).toContain(HOST);
  });
});

describe('redactLinkTokens', () => {
  it('removes a code that stands alone in a message', () => {
    expect(redactLinkTokens(`limit hit for companion-verify-start:${'a1'.repeat(32)}`)).toBe(
      `limit hit for companion-verify-start:${REDACTED}`,
    );
  });

  it('keeps what is needed to find the fault', () => {
    for (const text of [
      'GET /api/canvass/t/:token',
      'POST /api/donor-portal/request-link',
      'insert into "persons" violates unique constraint "persons_email_key" code=23505',
      '/api/files/download/7',
      '/api/events/12/registrations',
    ]) {
      expect(redactLinkTokens(text)).toBe(text);
    }
  });
});
