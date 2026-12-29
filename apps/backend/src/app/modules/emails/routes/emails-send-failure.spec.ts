import multipart from '@fastify/multipart';
import { Readable } from 'stream';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../libs/common/src/lib/emails';
import { PreconditionFailedError } from '../../../errors/app-errors';
import { BaseRepository } from '../../../lib/base.repo';
import { StorageService } from '../../../lib/storage.service';
import jsendPlugin from '../../../plugins/jsend-error-handler.plugin';
import { GoogleOAuthService } from '../../google-sync/google-oauth.service';
import { MsOAuthService } from '../../ms-sync/ms-oauth.service';
import emailsApiRoute from './emails-api.route';
import { ATTACHMENT_TOO_LARGE_MESSAGE, MAX_MATERIALIZED_ATTACHMENT_BYTES } from '../services/attachment-materializer';
import { EmailDraftsRepo, answeringOfDraftMeta } from '../repositories/email-drafts.repo';
import { trackRequestScope } from '../../../lib/request-scope';
import { bindRequestTenant } from '../../../lib/tenant-context';

const { caller } = vi.hoisted(() => ({ caller: { tenant_id: '', user_id: '', role: 'admin', campaign_pin: null } }));
vi.mock('../../../lib/rest-auth', () => ({
  authenticateRest: () => {
    // Like the real one, limit the request to the caller's workspace.
    bindRequestTenant(caller.tenant_id);
    return Promise.resolve({ ok: true, auth: caller });
  },
}));

/** What the composer shows when a message could not be sent. */
describe('POST /api/emails/send failures', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only: plain inserts of fixture rows
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let app: FastifyInstance;
  let campaignId: string;

  beforeEach(async () => {
    const tenant_id = (caller.tenant_id = rand());
    const id = (caller.user_id = rand());
    const audit = { createdby_id: id, updatedby_id: id };
    campaignId = rand();
    await db.insertInto('tenants').values({ id: tenant_id, name: 'Send', subscription_plan: 'movement' }).execute();
    await db
      .insertInto('authusers')
      .values({ ...audit, id, tenant_id, email: `s-${id}@example.com`, password: 'x', first_name: 'S', last_name: 'T' })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...audit, id: campaignId, tenant_id, admin_id: id, name: 'Office' })
      .execute();
    await db
      .insertInto('google_oauth_tokens')
      .values({
        tenant_id,
        campaign_id: campaignId,
        access_token: 'a',
        refresh_token: 'r',
        expires_at: new Date(),
        google_email: 's@example.com',
      })
      .execute();
    app = Fastify();
    trackRequestScope(app);
    await app.register(multipart);
    await app.register(jsendPlugin);
    await app.register(emailsApiRoute, { prefix: '/api/emails' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    for (const table of [
      'background_jobs',
      'email_drafts',
      'email_attachments',
      'ms_oauth_tokens',
      'google_oauth_tokens',
      'email_recipients',
      'email_headers',
      'email_bodies',
      'emails',
      'files',
      'user_activity',
      'campaigns',
      'authusers',
    ])
      await db.deleteFrom(table).where('tenant_id', '=', caller.tenant_id).execute();
    await db.deleteFrom('tenants').where('id', '=', caller.tenant_id).execute();
  });

  interface TestFile {
    name: string;
    type: string;
    content: Buffer;
  }

  async function post(opts: { files?: TestFile[]; extra?: Record<string, string> } = {}) {
    const fields = { campaignId, to: '["a@example.com"]', subject: 'Hello', html: '<p>Hi</p>', ...opts.extra };
    const parts: Buffer[] = Object.entries(fields).map(([name, value]) =>
      Buffer.from(`--b\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`),
    );
    for (const f of opts.files ?? []) {
      parts.push(
        Buffer.from(
          `--b\r\nContent-Disposition: form-data; name="attachments"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`,
        ),
        f.content,
        Buffer.from('\r\n'),
      );
    }
    parts.push(Buffer.from('--b--\r\n'));
    return app.inject({
      method: 'POST',
      url: '/api/emails/send',
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      payload: Buffer.concat(parts),
    });
  }

  const pdf = (bytes = 64): TestFile => ({ name: 'doc.pdf', type: 'application/pdf', content: Buffer.alloc(bytes, 7) });

  const drafts = () =>
    db
      .selectFrom('email_drafts')
      .select(['id', 'subject', 'body_html', 'to_list', 'campaign_id', 'user_id'])
      .where('tenant_id', '=', caller.tenant_id)
      .execute();
  const localEmails = () => db.selectFrom('emails').select('id').where('tenant_id', '=', caller.tenant_id).execute();

  async function send(failure: Error): Promise<string> {
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockRejectedValue(failure);
    const res = await post();
    expect(res.statusCode).toBe(400);
    return res.payload;
  }

  it('shows plain text for a database error', async () => {
    const answer = await send(new Error('relation "google_oauth_tokens" does not exist'));
    expect(answer).toContain('Your email could not be sent through Google.');
    expect(answer).toContain('saved to Drafts');
    expect(answer).not.toContain('relation');
  });

  it.each(['user', 'viewer', null])('role %s cannot send from the mailbox of another campaign', async (role) => {
    const mailbox = vi.spyOn(GoogleOAuthService.prototype, 'getValidToken');
    const restricted = { role, campaign_pin: rand() };
    const before = { role: caller.role, campaign_pin: caller.campaign_pin };
    Object.assign(caller, restricted);
    const res = await post();
    Object.assign(caller, before);
    expect([res.statusCode, res.json().message]).toEqual([403, 'You can only send from your assigned campaign.']);
    expect(mailbox).not.toHaveBeenCalled();
    expect([await drafts(), await localEmails()]).toEqual([[], []]);
  });

  it('keeps the text in Drafts — the table the Drafts folder lists — and removes the local copy', async () => {
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockRejectedValue(new Error('refused'));
    const res = await post();
    expect(res.statusCode).toBe(400);
    const [draft] = await drafts();
    expect(draft).toMatchObject({ subject: 'Hello', body_html: '<p>Hi</p>', to_list: ['a@example.com'] });
    expect(String(draft.campaign_id)).toBe(campaignId);
    expect(String(draft.user_id)).toBe(caller.user_id);
    expect(JSON.parse(res.payload).data).toEqual({ draftId: String(draft.id) });
    expect(await localEmails()).toEqual([]);
  });

  it("updates the composer's own draft instead of adding a second one", async () => {
    const existing = await db
      .insertInto('email_drafts')
      .values({
        tenant_id: caller.tenant_id,
        campaign_id: campaignId,
        user_id: caller.user_id,
        to_list: JSON.stringify([]),
        subject: 'old',
        is_locked: false,
        createdby_id: caller.user_id,
        updatedby_id: caller.user_id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockRejectedValue(new Error('refused'));
    await post({ extra: { draftId: String(existing.id) } });
    const rows = await drafts();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subject: 'Hello' });
    expect(String(rows[0].id)).toBe(String(existing.id));
  });

  it('tells the person to add attachments again, and removes the stored attachment', async () => {
    const upload = vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    const remove = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockRejectedValue(new Error('refused'));
    const res = await post({ files: [pdf()] });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toContain('attachments were not');
    expect(upload).toHaveBeenCalledTimes(1);
    const key = upload.mock.calls[0]?.[0];
    // The files row is deleted first, then its blob.
    expect(remove).toHaveBeenCalledWith(key);
    expect(await db.selectFrom('files').select('id').where('tenant_id', '=', caller.tenant_id).execute()).toEqual([]);
  });

  it('stores nothing when no mailbox is connected', async () => {
    await db.deleteFrom('google_oauth_tokens').where('tenant_id', '=', caller.tenant_id).execute();
    const upload = vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    const res = await post({ files: [pdf()] });
    expect(res.statusCode).toBe(400);
    expect(upload).not.toHaveBeenCalled();
  });

  it('deletes the uploaded blob when saving the email fails', async () => {
    const upload = vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    const remove = vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(db, 'transaction').mockImplementationOnce(() => {
      throw new Error('Connection terminated');
    });
    const res = await post({ files: [pdf()] });
    expect(res.statusCode).toBe(500);
    expect(remove).toHaveBeenCalledWith(upload.mock.calls[0]?.[0]);
  });

  it('does not upload bytes that are already stored as an email attachment', async () => {
    const upload = vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(Response.json({ id: 'g-1' })));
    expect((await post({ files: [pdf()] })).statusCode).toBe(200);
    expect((await post({ files: [pdf()] })).statusCode).toBe(200);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('refuses attachments over the total limit with a 413', async () => {
    const upload = vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    const res = await post({ files: [pdf(25 * 1024 * 1024 + 1)] });
    expect(res.statusCode).toBe(413);
    expect(upload).not.toHaveBeenCalled();
    expect(await localEmails()).toEqual([]);
  });

  // The form parser cuts a text field at its limit and carries on, so a message with a pasted
  // picture used to go out with its end missing.
  it('sends a message over 1 MB whole', async () => {
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
    let raw = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      raw = Buffer.from(JSON.parse(String(init?.body)).raw, 'base64url').toString('utf-8');
      return Promise.resolve(Response.json({ id: 'g-3' }));
    });
    const html = `<p>${'a'.repeat(2 * 1024 * 1024)}</p><p>END-OF-MESSAGE</p>`;
    expect((await post({ extra: { html } })).statusCode).toBe(200);
    const encoded = /Content-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=]+)/.exec(raw)?.[1] ?? '';
    expect(Buffer.from(encoded, 'base64').toString('utf-8').endsWith('END-OF-MESSAGE</p>')).toBe(true);
  });

  it('refuses a message over the text limit with a 413 instead of cutting it', async () => {
    const res = await post({ extra: { html: 'a'.repeat(10 * 1024 * 1024 + 1) } });
    expect(res.statusCode).toBe(413);
    expect(res.payload).toContain('10 MB limit');
    expect(await localEmails()).toEqual([]);
  });

  it('puts the stored Message-ID on the message Gmail sends', async () => {
    vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
    let raw = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      raw = Buffer.from(JSON.parse(String(init?.body)).raw, 'base64url').toString('utf-8');
      return Promise.resolve(Response.json({ id: 'g-2' }));
    });
    expect((await post()).statusCode).toBe(200);
    const header = await db
      .selectFrom('email_headers')
      .select('headers_json')
      .where('tenant_id', '=', caller.tenant_id)
      .executeTakeFirstOrThrow();
    const stored = (header.headers_json as { internetMessageId?: string }).internetMessageId;
    expect(stored).toMatch(/^<.+@example\.com>$/);
    expect(raw).toContain(`Message-ID: ${stored}\r\n`);
  });

  it('keeps a message written for people', async () => {
    expect(await send(new PreconditionFailedError('Please reconnect it under Workspace → Email sync.'))).toContain(
      'Please reconnect it',
    );
  });

  describe('replies join the original conversation', () => {
    /** An Inbox email in `campaign` with the given provider id, Message-ID and References. */
    async function original(opts: { providerId: string; messageId: string; references?: string; campaign?: string }) {
      const audit = { createdby_id: caller.user_id, updatedby_id: caller.user_id };
      const email = await db
        .insertInto('emails')
        .values({
          ...audit,
          tenant_id: caller.tenant_id,
          campaign_id: opts.campaign ?? campaignId,
          folder_id: ALL_FOLDERS.INBOX,
          from_email: 'voter@example.com',
          to_email: 's@example.com',
          subject: 'Question',
          provider_message_id: opts.providerId,
          is_favourite: false,
          status: 'open',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const refs = opts.references ? `References: ${opts.references}\r\n` : '';
      await db
        .insertInto('email_headers')
        .values({
          ...audit,
          tenant_id: caller.tenant_id,
          email_id: String(email.id),
          raw_headers: `Message-ID: ${opts.messageId}\r\n${refs}Subject: Question\r\n`,
        })
        .execute();
      return String(email.id);
    }

    async function useMicrosoft(): Promise<void> {
      await db.deleteFrom('google_oauth_tokens').where('tenant_id', '=', caller.tenant_id).execute();
      await db
        .insertInto('ms_oauth_tokens')
        .values({
          tenant_id: caller.tenant_id,
          campaign_id: campaignId,
          access_token: 'a',
          refresh_token: 'r',
          expires_at: new Date(),
          ms_email: 's@example.com',
        })
        .execute();
      vi.spyOn(MsOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
    }

    type Call = { method: string; url: string; body: string };
    /** Records every provider call; `answer` returns the response for one, or undefined for the default. */
    function stubFetch(answer: (c: Call) => Response | undefined): Call[] {
      const calls: Call[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        const call = {
          method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
          url,
          body: typeof init?.body === 'string' ? init.body : '',
        };
        calls.push(call);
        return Promise.resolve(
          answer(call) ?? Response.json({ id: 'draft-1', internetMessageId: '<m@example.com>' }, { status: 201 }),
        );
      });
      return calls;
    }

    const storedHeaders = async () =>
      (await db
        .selectFrom('email_headers')
        .innerJoin('emails', 'emails.id', 'email_headers.email_id')
        .select(['email_headers.raw_headers as raw', 'email_headers.internet_message_id as mid'])
        .where('email_headers.tenant_id', '=', caller.tenant_id)
        .where('emails.folder_id', '=', ALL_FOLDERS.SENT)
        .executeTakeFirstOrThrow()) as { raw: string; mid: string };

    it('Gmail: sends In-Reply-To, References and the thread id, and stores them after the Message-ID', async () => {
      const id = await original({ providerId: 'google:orig1', messageId: '<orig@example.com>' });
      vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      const calls = stubFetch((c) => {
        if (c.url.includes('/messages/orig1?format=metadata')) {
          return Response.json({
            id: 'orig1',
            threadId: 'thread-9',
            payload: {
              headers: [
                { name: 'Message-ID', value: '<orig@example.com>' },
                { name: 'References', value: '<root@example.com> <mid@example.com>' },
              ],
            },
          });
        }
        if (c.url.endsWith('/messages/send')) return Response.json({ id: 'g-3' });
        return undefined;
      });
      expect((await post({ extra: { inReplyToEmailId: id, subject: 'Re: Question' } })).statusCode).toBe(200);
      const send = JSON.parse(calls.find((c) => c.url.endsWith('/messages/send'))?.body ?? '{}');
      expect(send.threadId).toBe('thread-9');
      const raw = Buffer.from(send.raw, 'base64url').toString('utf-8');
      expect(raw).toContain('In-Reply-To: <orig@example.com>\r\n');
      expect(raw).toContain('References: <root@example.com>\r\n <mid@example.com>\r\n <orig@example.com>\r\n');
      const stored = await storedHeaders();
      expect(stored.raw.split('\r\n').slice(1, 3)).toEqual([
        'In-Reply-To: <orig@example.com>',
        'References: <root@example.com> <mid@example.com> <orig@example.com>',
      ]);
      // The Message-ID is still read from the first line.
      expect(stored.mid).toMatch(/^<.+@example\.com>$/);
      expect(stored.mid).not.toBe('<orig@example.com>');
    });

    it('Gmail: still threads by header with what we stored when the Gmail lookup fails', async () => {
      const id = await original({
        providerId: 'google:orig2',
        messageId: '<orig2@example.com>',
        references: '<root@example.com>',
      });
      vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      const calls = stubFetch((c) =>
        c.url.endsWith('/messages/send') ? Response.json({ id: 'g-4' }) : new Response('gone', { status: 404 }),
      );
      expect((await post({ extra: { inReplyToEmailId: id } })).statusCode).toBe(200);
      const send = JSON.parse(calls.find((c) => c.url.endsWith('/messages/send'))?.body ?? '{}');
      expect(send.threadId).toBeUndefined();
      const raw = Buffer.from(send.raw, 'base64url').toString('utf-8');
      expect(raw).toContain('In-Reply-To: <orig2@example.com>\r\n');
      expect(raw).toContain('References: <root@example.com>\r\n <orig2@example.com>\r\n');
    });

    /** A second campaign of the workspace; `mailbox` connects one to it. */
    async function otherCampaign(mailbox?: 'google' | 'ms'): Promise<string> {
      const id = rand();
      const row = {
        tenant_id: caller.tenant_id,
        campaign_id: id,
        access_token: 'a',
        refresh_token: 'r',
        expires_at: new Date(),
      };
      await db
        .insertInto('campaigns')
        .values({
          createdby_id: caller.user_id,
          updatedby_id: caller.user_id,
          id,
          tenant_id: caller.tenant_id,
          admin_id: caller.user_id,
          name: 'Other',
        })
        .execute();
      if (mailbox === 'google') {
        await db
          .insertInto('google_oauth_tokens')
          .values({ ...row, google_email: 'other@example.com' })
          .execute();
      }
      if (mailbox === 'ms') {
        await db
          .insertInto('ms_oauth_tokens')
          .values({ ...row, ms_email: 'other@example.com' })
          .execute();
      }
      return id;
    }

    /** The campaign and folder of our own copy of the email that was sent. */
    const sentCopies = () =>
      db
        .selectFrom('emails')
        .select(['campaign_id', 'folder_id'])
        .where('tenant_id', '=', caller.tenant_id)
        .where('folder_id', '!=', ALL_FOLDERS.INBOX)
        .execute();

    // A04-1: an Admin can open an email of a campaign that is not the selected one.
    it.each([
      ['a reply', 'inReplyToEmailId'],
      ['a forward', 'forwardOfEmailId'],
    ])('Gmail: %s leaves through the mailbox of the campaign of the original', async (_what, field) => {
      const other = await otherCampaign('google');
      const id = await original({ providerId: 'google:orig3', messageId: '<orig3@example.com>', campaign: other });
      const token = vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      const calls = stubFetch((c) =>
        c.url.endsWith('/messages/send')
          ? Response.json({ id: 'g-5' })
          : Response.json({ threadId: 'thread-3', payload: { headers: [] } }),
      );
      const res = await post({ extra: { [field]: id } });
      expect(res.statusCode).toBe(200);
      expect(token.mock.calls.map(([, campaign]) => String(campaign))).toEqual([other]);
      expect((await sentCopies()).map((e: { campaign_id: unknown }) => String(e.campaign_id))).toEqual([other]);
      expect(res.json().data.answered_original).toMatchObject({ email_id: id });
      const send = JSON.parse(calls.find((c) => c.url.endsWith('/messages/send'))?.body ?? '{}');
      expect(send.threadId).toBe(field === 'inReplyToEmailId' ? 'thread-3' : undefined);
    });

    it('Graph: a reply leaves through the mailbox of the campaign of the original', async () => {
      const other = await otherCampaign('ms');
      const id = await original({ providerId: 'ms:orig4', messageId: '<orig4@example.com>', campaign: other });
      const token = vi.spyOn(MsOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      const calls = stubFetch((c) => (c.url.endsWith('/send') ? new Response(null, { status: 202 }) : undefined));
      expect((await post({ extra: { inReplyToEmailId: id } })).statusCode).toBe(200);
      expect(token.mock.calls.map(([, campaign]) => String(campaign))).toEqual([other]);
      expect(calls[0]?.url).toContain('/me/messages/orig4/createReply');
      expect((await sentCopies()).map((e: { campaign_id: unknown }) => String(e.campaign_id))).toEqual([other]);
    });

    it('keeps the text of a refused reply in the drafts of the campaign of the original', async () => {
      const other = await otherCampaign('google');
      const id = await original({ providerId: 'google:orig5', messageId: '<orig5@example.com>', campaign: other });
      vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockRejectedValue(new Error('refused'));
      expect((await post({ extra: { inReplyToEmailId: id } })).statusCode).toBe(400);
      expect((await drafts()).map((d: { campaign_id: unknown }) => String(d.campaign_id))).toEqual([other]);
    });

    it('says that the campaign of the original has no mailbox, and uses no other', async () => {
      const id = await original({
        providerId: 'google:orig7',
        messageId: '<orig7@example.com>',
        campaign: await otherCampaign(),
      });
      const token = vi.spyOn(GoogleOAuthService.prototype, 'getValidToken');
      const res = await post({ extra: { inReplyToEmailId: id } });
      expect(res.statusCode).toBe(400);
      expect(res.json().message).toContain('The campaign that this email belongs to has no connected mailbox');
      expect(token).not.toHaveBeenCalled();
      expect(await sentCopies()).toEqual([]);
    });

    it('refuses a member of one campaign who answers an email of another', async () => {
      const other = await otherCampaign('google');
      const id = await original({ providerId: 'google:orig6', messageId: '<orig6@example.com>', campaign: other });
      const token = vi.spyOn(GoogleOAuthService.prototype, 'getValidToken');
      const before = { role: caller.role, campaign_pin: caller.campaign_pin };
      Object.assign(caller, { role: 'user', campaign_pin: campaignId });
      const res = await post({ extra: { inReplyToEmailId: id } });
      Object.assign(caller, before);
      expect([res.statusCode, res.json().message]).toEqual([403, 'You can only send from your assigned campaign.']);
      expect(token).not.toHaveBeenCalled();
      expect([await drafts(), await sentCopies()]).toEqual([[], []]);
    });

    it('sends without threading when the original no longer exists', async () => {
      const token = vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      const calls = stubFetch(() => Response.json({ id: 'g-5' }));
      expect((await post({ extra: { inReplyToEmailId: rand() } })).statusCode).toBe(200);
      expect(token.mock.calls.map(([, campaign]) => String(campaign))).toEqual([campaignId]);
      expect(calls.map((c) => c.url)).toEqual(['https://gmail.googleapis.com/gmail/v1/users/me/messages/send']);
      const send = JSON.parse(calls[0]?.body ?? '{}');
      expect(send.threadId).toBeUndefined();
      expect(Buffer.from(send.raw, 'base64url').toString('utf-8')).not.toContain('In-Reply-To');
      expect((await storedHeaders()).raw).not.toContain('In-Reply-To');
    });

    it('ignores a malformed reply id', async () => {
      vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      const calls = stubFetch(() => Response.json({ id: 'g-6' }));
      expect((await post({ extra: { inReplyToEmailId: '1 OR 1=1' } })).statusCode).toBe(200);
      expect(calls).toHaveLength(1);
    });

    it('Graph: replies to all through createReplyAll and replaces the reply draft with our message', async () => {
      await useMicrosoft();
      const id = await original({ providerId: 'ms:orig-ms', messageId: '<orig-ms@example.com>' });
      const calls = stubFetch((c) => {
        if (c.url.endsWith('/me/messages/orig-ms/createReplyAll')) {
          return Response.json({ id: 'reply-1', internetMessageId: '<reply@example.com>' }, { status: 201 });
        }
        if (c.method === 'PATCH') return Response.json({ id: 'reply-1', internetMessageId: '<reply@example.com>' });
        if (c.url.endsWith('/send')) return new Response(null, { status: 202 });
        return undefined;
      });
      const res = await post({ extra: { inReplyToEmailId: id, replyAll: 'true', subject: 'Re: Question' } });
      expect(res.statusCode).toBe(200);
      expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
        'POST /v1.0/me/messages/orig-ms/createReplyAll',
        'PATCH /v1.0/me/messages/reply-1',
        'POST /v1.0/me/messages/reply-1/send',
      ]);
      const patch = JSON.parse(calls[1]?.body ?? '{}');
      expect(patch).toMatchObject({
        subject: 'Re: Question',
        body: { contentType: 'html', content: '<p>Hi</p>' },
        toRecipients: [{ emailAddress: { address: 'a@example.com' } }],
        ccRecipients: [],
        bccRecipients: [],
      });
      const stored = await storedHeaders();
      expect(stored.mid).toBe('<reply@example.com>');
      expect(stored.raw).toContain('In-Reply-To: <orig-ms@example.com>\r\n');
    });

    it('Graph: sends unthreaded when the original is gone (createReply answers 404)', async () => {
      await useMicrosoft();
      const id = await original({ providerId: 'ms:moved', messageId: '<moved@example.com>' });
      const calls = stubFetch((c) => {
        if (c.url.endsWith('/createReply')) {
          return Response.json({ error: { code: 'ErrorItemNotFound', message: 'not found' } }, { status: 404 });
        }
        if (c.url.endsWith('/send')) return new Response(null, { status: 202 });
        return undefined;
      });
      expect((await post({ extra: { inReplyToEmailId: id } })).statusCode).toBe(200);
      expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
        'POST /v1.0/me/messages/moved/createReply',
        'POST /v1.0/me/messages',
        'POST /v1.0/me/messages/draft-1/send',
      ]);
      expect((await storedHeaders()).raw).not.toContain('In-Reply-To');
    });

    describe('the replied / forwarded marker on the original', () => {
      const marker = async (id: string) =>
        db
          .selectFrom('emails')
          .select(['replied_at', 'replied_by_id', 'forwarded_at', 'forwarded_by_id'])
          .where('tenant_id', '=', caller.tenant_id)
          .where('id', '=', id)
          .executeTakeFirstOrThrow();
      const activity = () =>
        db
          .selectFrom('user_activity')
          .select(['activity', 'entity_id', 'metadata', 'user_id'])
          .where('tenant_id', '=', caller.tenant_id)
          .where('entity', '=', 'email')
          .execute();

      it('Gmail: an accepted reply marks the original replied by the sender and logs it on the original', async () => {
        const id = await original({ providerId: 'google:m1', messageId: '<m1@example.com>' });
        vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
        stubFetch((c) => (c.url.includes('/messages/send') ? Response.json({ id: 'g-m1' }) : Response.json({})));
        const before = Date.now();
        const res = await post({ extra: { inReplyToEmailId: id } });
        expect(res.statusCode).toBe(200);

        const m = await marker(id);
        expect(String(m.replied_by_id)).toBe(caller.user_id);
        expect(new Date(m.replied_at).getTime()).toBeGreaterThanOrEqual(before - 1000);
        expect(m.forwarded_at).toBeNull();
        expect(JSON.parse(res.payload).data.answered_original).toMatchObject({
          email_id: id,
          kind: 'reply',
          by_id: caller.user_id,
          by_name: 'S T',
        });
        expect(await activity()).toEqual([
          { activity: 'update', entity_id: id, metadata: { action: 'reply' }, user_id: caller.user_id },
        ]);
      });

      it('Graph: an accepted forward marks the original forwarded, not replied', async () => {
        await useMicrosoft();
        const id = await original({ providerId: 'ms:fw1', messageId: '<fw1@example.com>' });
        stubFetch((c) => (c.url.endsWith('/send') ? new Response(null, { status: 202 }) : undefined));
        const res = await post({ extra: { forwardOfEmailId: id, subject: 'Fwd: Question' } });
        expect(res.statusCode).toBe(200);

        const m = await marker(id);
        expect(String(m.forwarded_by_id)).toBe(caller.user_id);
        expect(m.forwarded_at).not.toBeNull();
        expect(m.replied_at).toBeNull();
        expect(await activity()).toMatchObject([{ entity_id: id, metadata: { action: 'forward' } }]);
      });

      it('a refused send marks nothing, and its draft keeps the link to the original', async () => {
        const id = await original({ providerId: 'google:m2', messageId: '<m2@example.com>' });
        vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
        stubFetch((c) =>
          c.url.includes('/messages/send')
            ? Response.json({ error: { message: 'no' } }, { status: 400 })
            : Response.json({}),
        );
        const res = await post({ extra: { inReplyToEmailId: id, replyAll: 'true' } });
        expect(res.statusCode).toBe(400);

        expect(await marker(id)).toMatchObject({ replied_at: null, replied_by_id: null });
        expect(await activity()).toEqual([]);
        const [draft] = await db
          .selectFrom('email_drafts')
          .select('meta')
          .where('tenant_id', '=', caller.tenant_id)
          .execute();
        expect(answeringOfDraftMeta(draft?.meta)).toEqual({ emailId: id, kind: 'reply-all' });
      });

      it('an unconfirmed send (the connection dropped) marks nothing', async () => {
        const id = await original({ providerId: 'google:m3', messageId: '<m3@example.com>' });
        vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
        vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
          const url = input instanceof Request ? input.url : String(input);
          if (url.includes('/messages/send')) return Promise.reject(new TypeError('fetch failed'));
          return Promise.resolve(Response.json({}));
        });
        const res = await post({ extra: { forwardOfEmailId: id } });
        expect(res.statusCode).toBe(400);
        expect(res.payload).toContain('Check your Sent folder');
        expect(await marker(id)).toMatchObject({ forwarded_at: null, forwarded_by_id: null });
      });
    });

    describe('everyone the message names receives it, with its attachments', () => {
      const EXTRA = { cc: '["copy@example.com"]', bcc: '["hidden@example.com"]' };

      beforeEach(() => {
        vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
        vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
      });

      it('Gmail', async () => {
        vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
        const calls = stubFetch((c) => (c.url.endsWith('/messages/send') ? Response.json({ id: 'g-9' }) : undefined));
        expect((await post({ extra: EXTRA, files: [pdf()] })).statusCode).toBe(200);
        const sent = calls.filter((c) => c.url.endsWith('/messages/send'));
        expect(sent).toHaveLength(1);
        const raw = Buffer.from(JSON.parse(sent[0]?.body ?? '{}').raw, 'base64url').toString('utf-8');
        expect(raw).toContain('\r\nTo: a@example.com\r\nCc: copy@example.com\r\nBcc: hidden@example.com\r\n');
        expect(raw).toContain('filename="doc.pdf"');
        expect(raw).toContain(pdf().content.toString('base64'));
      });

      it('Graph, which gets the attachment before it is told to send', async () => {
        await useMicrosoft();
        const calls = stubFetch((c) => (c.url.endsWith('/send') ? new Response(null, { status: 202 }) : undefined));
        expect((await post({ extra: EXTRA, files: [pdf()] })).statusCode).toBe(200);
        expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
          'POST /v1.0/me/messages',
          'POST /v1.0/me/messages/draft-1/attachments',
          'POST /v1.0/me/messages/draft-1/send',
        ]);
        expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({
          toRecipients: [{ emailAddress: { address: 'a@example.com' } }],
          ccRecipients: [{ emailAddress: { address: 'copy@example.com' } }],
          bccRecipients: [{ emailAddress: { address: 'hidden@example.com' } }],
        });
        expect(JSON.parse(calls[1]?.body ?? '{}')).toMatchObject({
          name: 'doc.pdf',
          contentBytes: pdf().content.toString('base64'),
        });
      });
    });

    it('Graph: deletes the reply draft when Graph refuses the send', async () => {
      await useMicrosoft();
      const id = await original({ providerId: 'ms:orig-ms2', messageId: '<orig-ms2@example.com>' });
      const calls = stubFetch((c) => {
        if (c.url.endsWith('/createReply')) return Response.json({ id: 'reply-2' }, { status: 201 });
        if (c.method === 'PATCH') return Response.json({ id: 'reply-2' });
        if (c.url.endsWith('/send'))
          return Response.json({ error: { code: 'Refused', message: 'no' } }, { status: 400 });
        return new Response(null, { status: 204 });
      });
      const res = await post({ extra: { inReplyToEmailId: id } });
      expect(res.statusCode).toBe(400);
      expect(res.payload).toContain('could not be sent');
      expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/me/messages/reply-2'))).toBe(true);
      expect(await drafts()).toHaveLength(1);
    });
  });

  describe('a draft keeps the email it answers', () => {
    it('saves, keeps on an update that does not mention it, and clears it on null', async () => {
      const repo = new EmailDraftsRepo();
      const t = caller.tenant_id;
      const u = caller.user_id;
      const link = { emailId: '123', kind: 'forward' as const };
      const created = await repo.saveDraft(t, campaignId, u, { to_list: ['a@example.com'], answering: link });
      const id = String(created?.id);
      expect(answeringOfDraftMeta((await repo.getOwnDraft(t, u, id))?.meta)).toEqual(link);

      await repo.saveDraft(t, campaignId, u, { id, to_list: ['a@example.com'], subject: 'Later' });
      expect(answeringOfDraftMeta((await repo.getOwnDraft(t, u, id))?.meta)).toEqual(link);

      await repo.saveDraft(t, campaignId, u, { id, to_list: [], answering: null });
      expect((await repo.getOwnDraft(t, u, id))?.meta).toBeNull();
    });

    it('reads nothing from a meta value it did not write', () => {
      expect(answeringOfDraftMeta(null)).toBeUndefined();
      expect(answeringOfDraftMeta({ answering: { emailId: '1 OR 1=1', kind: 'reply' } })).toBeUndefined();
      expect(answeringOfDraftMeta({ answering: { emailId: '5', kind: 'delete' } })).toBeUndefined();
      expect(answeringOfDraftMeta('{"answering":{"emailId":"5","kind":"reply"}}')).toEqual({
        emailId: '5',
        kind: 'reply',
      });
    });
  });

  describe('attachment downloads', () => {
    /** An Inbox email with one attachment whose shared `files` row carries a different name and type. */
    async function seed(attachment: { filename: string; content_type: string; cid?: string }) {
      const audit = { createdby_id: caller.user_id, updatedby_id: caller.user_id };
      const email = await db
        .insertInto('emails')
        .values({
          ...audit,
          tenant_id: caller.tenant_id,
          campaign_id: campaignId,
          folder_id: ALL_FOLDERS.INBOX,
          from_email: 'x@example.com',
          to_email: 'y@example.com',
          subject: 'Files',
          is_favourite: false,
          status: 'open',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const file = await db
        .insertInto('files')
        .values({
          tenant_id: caller.tenant_id,
          filename: 'someone-elses-name.pdf',
          mime_type: 'text/html',
          size_bytes: 3,
          storage_key: `emails/attachments/${rand()}`,
          sha256_hex: rand(),
          uploaded_by: caller.user_id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const att = await db
        .insertInto('email_attachments')
        .values({
          ...audit,
          tenant_id: caller.tenant_id,
          email_id: String(email.id),
          filename: attachment.filename,
          content_type: attachment.content_type,
          size_bytes: 3,
          cid: attachment.cid ?? null,
          is_inline: attachment.cid != null,
          pos: 1,
          file_id: String(file.id),
          remote_ref: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      // The routes must stream: `download` holds the whole file in memory, so a call to it fails the test.
      vi.spyOn(StorageService.prototype, 'download').mockRejectedValue(new Error('the route buffered the file'));
      vi.spyOn(StorageService.prototype, 'downloadStream').mockResolvedValue({
        stream: Readable.from([Buffer.from('ab'), Buffer.from('c')]),
        contentLength: 3,
      });
      return { emailId: String(email.id), attachmentId: String(att.id) };
    }

    it("serves the attachment's own name and type, not the shared file's", async () => {
      const { emailId, attachmentId } = await seed({ filename: 'mine.pdf', content_type: 'application/pdf' });
      const res = await app.inject({ method: 'GET', url: `/api/emails/${emailId}/attachments/${attachmentId}` });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(String(res.headers['content-disposition'])).toContain('mine.pdf');
      expect(String(res.headers['content-disposition'])).not.toContain('someone-elses-name');
    });

    it('streams the stored file instead of reading it whole', async () => {
      const { emailId, attachmentId } = await seed({ filename: 'mine.pdf', content_type: 'application/pdf' });
      const res = await app.inject({ method: 'GET', url: `/api/emails/${emailId}/attachments/${attachmentId}` });
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('abc');
      expect(res.headers['content-length']).toBe('3');
      expect(StorageService.prototype.download).not.toHaveBeenCalled();
    });

    it('streams an inline image too', async () => {
      const { emailId } = await seed({ filename: 'logo.png', content_type: 'image/png', cid: 'logo1' });
      const res = await app.inject({ method: 'GET', url: `/api/emails/${emailId}/attachments/cid/logo1` });
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('abc');
      expect(StorageService.prototype.download).not.toHaveBeenCalled();
    });

    it('refuses to fetch an attachment above the size limit, and says why', async () => {
      const { emailId, attachmentId } = await seed({ filename: 'huge.zip', content_type: 'application/zip' });
      await db
        .updateTable('emails')
        .set({ provider_message_id: `google:${rand()}` })
        .where('tenant_id', '=', caller.tenant_id)
        .where('id', '=', emailId)
        .execute();
      await db
        .updateTable('email_attachments')
        .set({ file_id: null, size_bytes: MAX_MATERIALIZED_ATTACHMENT_BYTES + 1 })
        .where('tenant_id', '=', caller.tenant_id)
        .where('id', '=', attachmentId)
        .execute();
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const res = await app.inject({ method: 'GET', url: `/api/emails/${emailId}/attachments/${attachmentId}` });

      expect(res.statusCode).toBe(413);
      expect(res.json().error).toBe(ATTACHMENT_TOO_LARGE_MESSAGE);
      expect(fetchSpy).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it('renders an inline image inline', async () => {
      const { emailId } = await seed({ filename: 'logo.png', content_type: 'image/png', cid: 'logo1' });
      const res = await app.inject({ method: 'GET', url: `/api/emails/${emailId}/attachments/cid/logo1` });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('image/png');
      expect(res.headers['content-disposition']).toBeUndefined();
    });

    it.each(['text/html', 'image/svg+xml'])('downloads an inline %s part instead of rendering it', async (type) => {
      const { emailId } = await seed({ filename: 'x', content_type: type, cid: 'part1' });
      const res = await app.inject({ method: 'GET', url: `/api/emails/${emailId}/attachments/cid/part1` });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('application/octet-stream');
      expect(String(res.headers['content-disposition'])).toMatch(/^attachment/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });
  });

  describe.each(['Microsoft', 'Gmail'] as const)('once %s has the send request', (provider) => {
    let sends: number;
    let calls: Array<{ method: string; url: string }>;

    /** Answers every provider call; `answerSend` answers the one that sends the email. */
    async function provide(answerSend: () => Response): Promise<void> {
      sends = 0;
      if (provider === 'Microsoft') {
        await db.deleteFrom('google_oauth_tokens').where('tenant_id', '=', caller.tenant_id).execute();
        await db
          .insertInto('ms_oauth_tokens')
          .values({
            tenant_id: caller.tenant_id,
            campaign_id: campaignId,
            access_token: 'a',
            refresh_token: 'r',
            expires_at: new Date(),
            ms_email: 's@example.com',
          })
          .execute();
      }
      vi.spyOn(MsOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      vi.spyOn(GoogleOAuthService.prototype, 'getValidToken').mockResolvedValue('token');
      calls = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        calls.push({ method: init?.method ?? (input instanceof Request ? input.method : 'GET'), url });
        if (!url.endsWith('/send')) {
          return Promise.resolve(
            Response.json({ id: 'draft-1', internetMessageId: '<m@example.com>' }, { status: 201 }),
          );
        }
        sends++;
        return Promise.resolve().then(answerSend);
      });
    }
    const accepted = () =>
      provider === 'Microsoft' ? new Response(null, { status: 202 }) : Response.json({ id: 'gmail-1' });
    /** Makes the next `times` updates of `emails` fail, starting when the email is accepted. */
    function failUpdates(times: number): void {
      const real = db.updateTable.bind(db);
      let left = times;
      vi.spyOn(db, 'updateTable').mockImplementation((table: unknown) => {
        if (table === 'emails' && sends > 0 && left-- > 0) throw new Error('Connection terminated');
        return real(table);
      });
    }
    const saved = () =>
      db.selectFrom('emails').select(['folder_id']).where('tenant_id', '=', caller.tenant_id).execute();

    it('records the email as sent after a database failure', async () => {
      await provide(accepted);
      failUpdates(1);
      expect((await post()).statusCode).toBe(200);
      expect(sends).toBe(1);
      expect(await saved()).toEqual([{ folder_id: ALL_FOLDERS.SENT }]);
    });

    it('still answers "sent" and keeps the copy when the database stays unavailable', async () => {
      await provide(accepted);
      failUpdates(Infinity);
      expect((await post()).statusCode).toBe(200);
      expect(await saved()).toHaveLength(1);
    });

    it('says the outcome is unknown when the connection drops', async () => {
      await provide(() => {
        throw new TypeError('fetch failed');
      });
      const res = await post();
      expect(res.statusCode).toBe(400);
      expect(res.payload).toContain('Check your Sent folder before trying again');
      expect(res.payload).toContain('saved to Drafts');
      // The text is in Drafts; the local row is gone (it used to sit in a folder nothing lists).
      expect(await drafts()).toHaveLength(1);
      expect(await saved()).toEqual([]);
      // Graph may have sent it, so its draft is left alone.
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    });

    it('says it was not sent when the provider refuses it', async () => {
      await provide(() => Response.json({ error: { code: 'Refused', message: 'no' } }, { status: 400 }));
      const res = await post();
      expect(res.statusCode).toBe(400);
      expect(res.payload).toContain('could not be sent');
      expect(res.payload).not.toContain('Check your Sent folder');
      expect(await drafts()).toHaveLength(1);
      expect(await saved()).toEqual([]);
      // A refused Graph send does not leave its draft in the person's Outlook Drafts.
      expect(calls.some((c) => c.method === 'DELETE' && c.url.includes('/me/messages/draft-1'))).toBe(
        provider === 'Microsoft',
      );
    });
  });
});
