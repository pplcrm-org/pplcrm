import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { BaseRepository } from '../base.repo';
import { isOutsideServiceFailure } from '../jobs/job-errors';
import { TransactionalEmailService } from './transactional-mail.service';

/**
 * The frame every email shares: a footer that says who sent it and what to do with a question, a link to
 * the notification settings only on email that can be switched off there, and the workspace's own name on
 * email to its supporters.
 */
describe('TransactionalEmailService', () => {
  let savedServerToken: string | undefined;
  let fetchMock: ReturnType<typeof vi.fn>;

  const baseOptions = {
    to: 'user@example.com',
    subject: 'Test subject',
    text: 'Plain body',
    html: '<p>Hello</p>',
  };

  const settingsUrl = `${env.appUrl}/settings/notifications`;

  /** The parsed JSON body of the nth fetch call. */
  function sentBody(call = 0): Record<string, string> & { Attachments: unknown[] } {
    return JSON.parse(fetchMock.mock.calls[call]?.[1]?.body as string);
  }

  beforeEach(() => {
    savedServerToken = env.postmarkServerToken;
    env.postmarkServerToken = 'test-token';
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: (): Promise<string> => Promise.resolve('') });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    env.postmarkServerToken = savedServerToken;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('logs a dev mock and never calls Postmark when no server token is configured', async () => {
    env.postmarkServerToken = undefined;
    const service = new TransactionalEmailService();
    await service.sendMail({ ...baseOptions });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('omits the notification-settings link by default (account/security mail)', async () => {
    const service = new TransactionalEmailService();
    await service.sendMail({ ...baseOptions });
    const body = sentBody();
    expect(body['HtmlBody']).not.toContain(settingsUrl);
    expect(body['TextBody']).toBe(
      'Plain body\n\n--\nQuestions? Reply to this email and a person at pplCRM will answer.',
    );
  });

  it('adds the notification-settings link to the footer when flagged', async () => {
    const service = new TransactionalEmailService();
    await service.sendMail({ ...baseOptions, notificationSettingsLink: true });
    const body = sentBody();
    expect(body['HtmlBody']).toContain(`<a href="${settingsUrl}"`);
    expect(body['TextBody']).toContain(`\nChoose which emails you get: ${settingsUrl}`);
  });

  it('shows the preheader once, hidden, cut at a whole word', async () => {
    await new TransactionalEmailService().sendMail({ ...baseOptions, preheader: `${'word '.repeat(40)}<b>` });
    const html = String(sentBody()['HtmlBody']);
    expect(html).toMatch(/display:none[^>]*>(word )+word…/);
    expect(html).not.toContain('<b>');
  });

  describe('email from a workspace to its supporters', () => {
    /** The two settings that decide how a workspace appears. */
    function workspaceSettings(name: string, contactEmail: string | null): void {
      const values: Record<string, string | null> = {
        'organization.name': name,
        'organization.contact_email': contactEmail,
      };
      vi.spyOn(BaseRepository, 'dbInstance', 'get').mockImplementation((): any => {
        let key = '';
        const qb: any = {
          select: () => qb,
          where: (column: string, _op: string, value: string) => {
            if (column === 'key') key = value;
            return qb;
          },
          executeTakeFirst: () => Promise.resolve(values[key] ? { value: values[key] } : undefined),
        };
        return { selectFrom: () => qb };
      });
    }

    const supporterMail = { ...baseOptions, tenant_id: '7', audience: 'account', fromOrganization: true } as const;

    it('has their name in From and at the top, and a reply goes to them', async () => {
      workspaceSettings('Friends & Co', 'office@friends.example');
      await new TransactionalEmailService().sendMail(supporterMail);
      const body = sentBody();
      expect(body['From']).toBe(`"Friends & Co via pplCRM" <${env.postmarkFromEmail}>`);
      expect(body['ReplyTo']).toBe('office@friends.example');
      expect(body['HtmlBody']).toContain('>Friends &amp; Co</span>');
      expect(body['HtmlBody']).not.toContain('cid:');
      expect(body.Attachments).toEqual([]);
      expect(body['TextBody']).toContain('Friends & Co sent you this email using pplCRM. Reply to reach them.');
    });

    it('promises no answer when the workspace gave no contact address', async () => {
      workspaceSettings('Friends', null);
      await new TransactionalEmailService().sendMail(supporterMail);
      expect(sentBody()['ReplyTo']).toBeUndefined();
      expect(sentBody()['TextBody']).not.toMatch(/reply/i);
    });

    it('lets neither setting add a header, an address or a recipient', async () => {
      workspaceSettings('Bank" <x@bank.example>\r\nBcc: y', 'a@x.example, b@y.example');
      await new TransactionalEmailService().sendMail(supporterMail);
      expect(sentBody()['From']).toBe(`"Bank x bank.example Bcc: y via pplCRM" <${env.postmarkFromEmail}>`);
      expect(sentBody()['ReplyTo']).toBeUndefined();
    });
  });

  it('sends the Postmark request with an abort timeout so a hung connection cannot stall a worker', async () => {
    const service = new TransactionalEmailService();
    await service.sendMail({ ...baseOptions });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('surfaces a timed-out Postmark call through the existing send-failure path', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('The operation timed out.', 'TimeoutError'));
    const service = new TransactionalEmailService();
    await expect(service.sendMail({ ...baseOptions })).rejects.toThrow('Failed to send transactional email');
  });

  // J1:BG-11: the worker retries a failure of an outside service for hours, any other for a minute.
  it.each([
    { answer: 'a server error', status: 503, audience: 'contact', outage: true },
    { answer: 'a request to slow down', status: 429, audience: 'staff', outage: true },
    { answer: 'a refused address', status: 422, audience: 'contact', outage: false },
    { answer: 'a server error for account mail', status: 503, audience: 'account', outage: false },
  ] as const)('$answer counts as an outage: $outage', async ({ status, audience, outage }) => {
    fetchMock.mockResolvedValue({ ok: false, status, text: (): Promise<string> => Promise.resolve('no') });

    const failure = await new TransactionalEmailService().sendMail({ ...baseOptions, audience }).then(
      () => undefined,
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(Error);
    expect(isOutsideServiceFailure(failure)).toBe(outage);
  });
});
