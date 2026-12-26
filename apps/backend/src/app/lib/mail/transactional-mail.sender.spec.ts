import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { TransactionalEmailService } from './transactional-mail.service';
import type { MailAudience } from './transactional-send-guard';

const orgName = vi.hoisted(() => vi.fn<(tenantId: string) => Promise<string | null>>());
vi.mock('../public-tenant', () => ({ publicOrgNameOrNull: orgName }));
vi.mock('./transactional-send-guard', () => ({ assertTenantMaySendTransactional: async () => undefined }));

/** Who an email says it is from: the organization for its supporters, pplCRM for the people who use pplCRM. */
describe('the sender of an email', () => {
  const savedToken = env.postmarkServerToken;
  const fetchMock = vi.fn();

  interface Sent {
    From: string;
    HtmlBody: string;
    Attachments: unknown[];
  }
  const send = async (audience: MailAudience): Promise<Sent> => {
    await new TransactionalEmailService().sendMail({
      to: 'pat@example.com',
      subject: 'S',
      text: 'T',
      html: '<p>Body</p>',
      tenant_id: '1',
      audience,
    });
    return JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)) as Sent;
  };

  beforeEach(() => {
    env.postmarkServerToken = 'test-token';
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => '' });
    vi.stubGlobal('fetch', fetchMock);
    orgName.mockResolvedValue('Riverton Tenants');
  });
  afterEach(() => {
    env.postmarkServerToken = savedToken;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('is the organization, in mail to a supporter', async () => {
    const mail = await send('contact');
    expect(mail.From).toBe(`"Riverton Tenants via ${env.postmarkFromName}" <${env.postmarkFromEmail}>`);
    expect(mail.HtmlBody).toContain('This email is from Riverton Tenants');
    expect(mail.HtmlBody).not.toContain('about your account');
    // The logo is not in the message, so it must not arrive as a file either.
    expect(mail.Attachments).toEqual([]);
  });

  it.each(['staff', 'account'] as const)('is pplCRM, in %s mail', async (audience) => {
    const mail = await send(audience);
    expect(mail.From).toBe(`"${env.postmarkFromName}" <${env.postmarkFromEmail}>`);
    expect(mail.HtmlBody).not.toContain('Riverton Tenants');
    expect(mail.Attachments).toHaveLength(1);
  });

  it('cannot be used to write another address or header', async () => {
    orgName.mockResolvedValue('A" <a@evil.example>\r\nBcc: x@evil.example\r\n<b>');
    const mail = await send('contact');
    expect(mail.From).toBe(
      `"A a@evil.example Bcc: x@evil.example b via ${env.postmarkFromName}" <${env.postmarkFromEmail}>`,
    );
    expect(mail.HtmlBody).not.toContain('<b>');
  });

  it('is pplCRM when the name cannot be read', async () => {
    orgName.mockResolvedValue(null);
    expect((await send('contact')).From).toBe(`"${env.postmarkFromName}" <${env.postmarkFromEmail}>`);
  });
});
