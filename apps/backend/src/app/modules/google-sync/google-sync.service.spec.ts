import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { EmailsController } from '../emails/controller';
import { EmailIngesterService } from '../emails/services/email-ingester.service';
import { MAX_SAVE_TRIES, MAX_UNFINISHED_STARTS, MailboxSyncRun } from '../emails/services/sync-retry-list';
import { GoogleSyncService } from './google-sync.service';

// The initial-sync window and the deletion sweep are coupled, and getting the coupling wrong
// destroys data: the sweep deletes local mail the server did not return, so if it runs over the
// whole archive while the fetch only covers 48 hours, everything older is treated as deleted.
// "Re-sync recent mail" clears the watermark, which is exactly the state these tests cover.
describe('GoogleSyncService initial window (integration)', () => {
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);

  const INBOX = '11';
  const HOUR_MS = 60 * 60 * 1000;

  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let service: GoogleSyncService;
  let savedDeltaLinks: string[];
  let issuedQueries: string[];

  const MAILBOX = 'mailbox@example.com';
  const NEEDS_FULL_SYNC = JSON.stringify({ _needs_full_sync: true });

  /**
   * Connect the mailbox with `deltaLink` as its stored position, and return a minimal stand-in for
   * GoogleOAuthService (only what syncTenant calls). The run reads and writes its position on the
   * real connection row, so the row has to exist.
   */
  async function makeOAuthStub(deltaLink: string | null) {
    await db
      .insertInto('google_oauth_tokens')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        user_id: userId,
        access_token: 'enc-access',
        refresh_token: 'enc-refresh',
        expires_at: new Date(Date.now() + HOUR_MS),
        google_email: MAILBOX,
        delta_link: deltaLink,
      })
      .onConflict((oc: any) => oc.columns(['tenant_id', 'campaign_id']).doUpdateSet({ delta_link: deltaLink }))
      .execute();
    return {
      getValidToken: async () => 'test-token',
      // Only read as a check that the database still answers, after a message failed to save.
      getDeltaLink: async () => deltaLink,
    };
  }

  const storedRow = async () =>
    await db
      .selectFrom('google_oauth_tokens')
      .select(['delta_link', 'google_email'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();

  const changeRow = async (set: Record<string, unknown>) =>
    await db
      .updateTable('google_oauth_tokens')
      .set(set)
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .execute();

  /**
   * Stand in for the Gmail REST API. Records the `q` of every list call and returns no messages,
   * which is the state that makes the sweep dangerous: the server says "nothing here", and a
   * badly-scoped sweep concludes the entire mailbox was deleted.
   */
  function stubGmail(messageIds: string[] = []) {
    issuedQueries = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const parsed = new URL(String(url));
        if (parsed.pathname.endsWith('/messages')) {
          issuedQueries.push(parsed.searchParams.get('q') ?? '');
          return {
            ok: true,
            status: 200,
            json: async () => ({ messages: messageIds.map((id) => ({ id })) }),
          };
        }
        return { ok: false, status: 404, text: async () => 'not found' };
      }),
    );
  }

  async function seedEmail(providerId: string, ageHours: number) {
    const created = await db
      .insertInto('emails')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: INBOX,
        from_email: 'sender@example.com',
        to_email: `user-${userId}@example.com`,
        subject: `Message ${providerId}`,
        provider_message_id: `google:${providerId}`,
        assigned_to: null,
        is_favourite: false,
        status: 'open',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await db
      .insertInto('email_headers')
      .values({
        tenant_id: tenantId,
        email_id: String(created.id),
        headers_json: JSON.stringify({ internetMessageId: `<${providerId}@example.com>` }),
        raw_headers: `Message-ID: <${providerId}@example.com>\r\n`,
        date_sent: new Date(Date.now() - ageHours * HOUR_MS),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    return String(created.id);
  }

  const rowFor = async (providerId: string) =>
    await db
      .selectFrom('emails')
      .select(['id', 'detached_at'])
      .where('tenant_id', '=', tenantId)
      .where('provider_message_id', '=', `google:${providerId}`)
      .executeTakeFirst();

  const survives = async (providerId: string) => !!(await rowFor(providerId));

  const isDetached = async (providerId: string) => {
    const row = await rowFor(providerId);
    return !!row && row.detached_at !== null;
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    savedDeltaLinks = [];

    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    // Record every position the run managed to store.
    const realCheckpoint = MailboxSyncRun.prototype.checkpoint;
    vi.spyOn(MailboxSyncRun.prototype, 'checkpoint').mockImplementation(async function (
      this: MailboxSyncRun,
      value: string,
    ) {
      const saved = await realCheckpoint.call(this, value);
      if (saved) savedDeltaLinks.push(value);
      return saved;
    });

    await db.insertInto('tenants').values({ id: tenantId, name: 'Test Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `user-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Test Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const table of ['email_recipients', 'email_attachments', 'email_headers', 'email_bodies']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('emails').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('google_oauth_tokens').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('bounds a first sync to the last 48 hours', async () => {
    stubGmail();
    service = new GoogleSyncService(db, (await makeOAuthStub(null)) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    const inboxQuery = issuedQueries.find((q) => q.startsWith('label:INBOX')) ?? '';
    const after = Number(/after:(\d+)/.exec(inboxQuery)?.[1]);
    expect(after).toBeGreaterThan(0);

    const hoursBack = (Date.now() / 1000 - after) / 3600;
    expect(hoursBack).toBeGreaterThan(47.5);
    expect(hoursBack).toBeLessThan(48.5);
  });

  it('always carries an after: clause, so no query is unbounded', async () => {
    stubGmail();
    service = new GoogleSyncService(db, (await makeOAuthStub(null)) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    expect(issuedQueries.length).toBeGreaterThan(0);
    for (const q of issuedQueries) {
      expect(q).toMatch(/after:\d+/);
    }
  });

  it('resumes from the stored watermark on an incremental sync', async () => {
    const watermark = Math.floor(Date.now() / 1000) - 600; // ten minutes ago
    stubGmail();
    service = new GoogleSyncService(db, (await makeOAuthStub(JSON.stringify({ INBOX: watermark }))) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    const inboxQuery = issuedQueries.find((q) => q.startsWith('label:INBOX')) ?? '';
    // The watermark minus the 60s overlap buffer, not the 48h window.
    expect(inboxQuery).toContain(`after:${watermark - 60}`);
  });

  it('does not touch mail older than the window when the watermark is cleared', async () => {
    // The regression this guards: pressing "Re-sync recent mail" on an established mailbox.
    await seedEmail('OLD_MESSAGE', 24 * 30); // a month old
    await seedEmail('RECENT_MESSAGE', 1); // within the window

    stubGmail([]); // server returns nothing for the window
    service = new GoogleSyncService(db, (await makeOAuthStub(JSON.stringify({ _needs_full_sync: true }))) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    // Outside the fetched window, so the sweep has no opinion about it at all.
    expect(await survives('OLD_MESSAGE')).toBe(true);
    expect(await isDetached('OLD_MESSAGE')).toBe(false);
    // Inside the window and absent from the server's response: reconciled away by DETACHING it —
    // hidden from the folder, row and everything the CRM added to it kept. This comparison also
    // trusts a sender-supplied `Date:` header, so it can be wrong; destroying on it was unsafe.
    expect(await survives('RECENT_MESSAGE')).toBe(true);
    expect(await isDetached('RECENT_MESSAGE')).toBe(true);
  });

  it('checkpoints after each folder rather than only at the end', async () => {
    stubGmail();
    service = new GoogleSyncService(db, (await makeOAuthStub(null)) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    // One save per synced folder (Inbox, Sent, Trash, Spam), so a late failure cannot discard
    // the progress of the folders that already succeeded.
    expect(savedDeltaLinks.length).toBe(4);
    expect(Object.keys(JSON.parse(savedDeltaLinks[0]))).toEqual(['INBOX']);
  });

  it("stores the sender's name from the From header", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (new URL(url).pathname.endsWith('/messages')) {
          return Response.json({ messages: url.includes('INBOX') ? [{ id: 'NAMED' }] : [] });
        }
        return Response.json({
          id: 'NAMED',
          labelIds: ['INBOX'],
          payload: {
            mimeType: 'text/plain',
            headers: [{ name: 'From', value: '"Smith, Jane" <js@example.com>' }],
            body: { data: Buffer.from('hello').toString('base64url') },
          },
        });
      }),
    );
    await new GoogleSyncService(db, (await makeOAuthStub(null)) as any).syncTenant(tenantId, campaignId, userId);
    const stored = await db
      .selectFrom('emails')
      .select(['from_name', 'from_email'])
      .where('tenant_id', '=', tenantId)
      .where('provider_message_id', '=', 'google:NAMED')
      .executeTakeFirst();
    expect(stored).toEqual({ from_name: 'Smith, Jane', from_email: 'js@example.com' });
  });

  // A13-1: splitting this header needed 8 seconds, and storing the recipients in one statement failed.
  it('stores a message with 10,000 recipients', async () => {
    const to = Array.from({ length: 10_000 }, (_, i) => `"Last${i}, First${i}" <person${i}@example.com>`).join(', ');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (new URL(url).pathname.endsWith('/messages')) {
          return Response.json({ messages: url.includes('INBOX') ? [{ id: 'WIDE' }] : [] });
        }
        return Response.json({
          id: 'WIDE',
          labelIds: ['INBOX'],
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: 'sender@example.com' },
              { name: 'To', value: to },
            ],
            body: { data: Buffer.from('hello').toString('base64url') },
          },
        });
      }),
    );
    const { inserted } = await new GoogleSyncService(db, (await makeOAuthStub(null)) as any).syncTenant(
      tenantId,
      campaignId,
      userId,
    );
    expect(inserted).toBe(1);
    const recipients = await db
      .selectFrom('email_recipients')
      .select(['name', 'email'])
      .where('tenant_id', '=', tenantId)
      .orderBy('pos')
      .execute();
    expect(recipients).toHaveLength(10_000);
    expect(recipients[9_999]).toEqual({ name: 'Last9999, First9999', email: 'person9999@example.com' });
  }, 30_000);

  // The folder position moves past a message that failed to save, so the message itself has to be
  // remembered: it used to be logged once and never fetched again.
  describe('a message that could not be saved', () => {
    const WATERMARK = Math.floor(Date.now() / 1000) - 600;
    const POSITIONS = { INBOX: WATERMARK, SENT: WATERMARK, TRASH: WATERMARK, SPAM: WATERMARK };
    const withRetries = (inbox: Record<string, number>) => JSON.stringify({ ...POSITIONS, _retry: { INBOX: inbox } });

    let detailRequests: string[];

    /** `listed` is what the Inbox query returns; `statusFor` decides each single-message response. */
    function stubMailbox(listed: string[], statusFor: (id: string) => number = () => 200, labelIds = ['INBOX']) {
      detailRequests = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          const parsed = new URL(String(url));
          if (parsed.pathname.endsWith('/messages')) {
            const isInbox = (parsed.searchParams.get('q') ?? '').startsWith('label:INBOX');
            return {
              ok: true,
              status: 200,
              json: async () => ({ messages: (isInbox ? listed : []).map((id) => ({ id })) }),
            };
          }
          const id = parsed.pathname.split('/').pop() ?? '';
          detailRequests.push(id);
          const status = statusFor(id);
          return {
            ok: status === 200,
            status,
            headers: new Headers({ 'Retry-After': '0' }),
            text: async () => 'refused',
            json: async () => ({
              id,
              labelIds,
              payload: {
                mimeType: 'text/plain',
                headers: [
                  { name: 'From', value: 'sender@example.com' },
                  { name: 'Message-ID', value: `<${id}@example.com>` },
                ],
                body: { data: Buffer.from('hello').toString('base64url') },
              },
            }),
          };
        }),
      );
    }

    async function run(stored: string | null, requestedBy = userId) {
      const result = await new GoogleSyncService(db, (await makeOAuthStub(stored)) as any).syncTenant(
        tenantId,
        campaignId,
        requestedBy,
      );
      return { ...result, stored: savedDeltaLinks[savedDeltaLinks.length - 1] as string };
    }

    const inboxRetries = (stored: string) => JSON.parse(stored)._retry?.INBOX;

    it('is saved by the next sync, while newer mail and the position move on', async () => {
      stubMailbox(['FLAKY', 'FINE'], (id) => (id === 'FLAKY' ? 500 : 200));
      const first = await run(JSON.stringify(POSITIONS));
      expect(first.inserted).toBe(1);
      expect(JSON.parse(first.stored).INBOX).toBeGreaterThan(WATERMARK);
      expect(inboxRetries(first.stored)).toEqual({ FLAKY: 1 });

      stubMailbox([]); // the next listing no longer contains it
      const second = await run(first.stored);
      expect(second.inserted).toBe(1);
      expect(detailRequests).toEqual(['FLAKY']);
      expect(await survives('FLAKY')).toBe(true);
      expect(JSON.parse(second.stored)._retry).toBeUndefined();
    });

    // A13-1. When a message ends the process, no error can be caught: only the start was recorded.
    it('is left out when the process has stopped three times while reading it', async () => {
      stubMailbox(['A', 'KILLER', 'B']);
      const oauth = (await makeOAuthStub(JSON.stringify(POSITIONS))) as any;
      const sync = () => new GoogleSyncService(db, oauth).syncTenant(tenantId, campaignId, userId);
      const reads = () => detailRequests.filter((id) => id === 'KILLER').length;
      const answer = globalThis.fetch;
      // The message is fetched and nothing follows, as when the process is ended there.
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          const res = await answer(url);
          return url.includes('/KILLER') ? await new Promise<Response>(() => undefined) : res;
        }),
      );
      for (let restart = 1; restart <= MAX_UNFINISHED_STARTS; restart++) {
        void sync();
        await vi.waitFor(() => expect(reads()).toBe(restart), { timeout: 5_000 });
      }
      expect(JSON.parse((await storedRow()).delta_link).INBOX).toBe(WATERMARK);

      const { inserted } = await sync();

      expect(reads()).toBe(MAX_UNFINISHED_STARTS);
      expect(inserted).toBe(1); // B. A was saved before the first stop.
      expect(await survives('B')).toBe(true);
      const stored = JSON.parse((await storedRow()).delta_link);
      expect(stored.INBOX).toBeGreaterThan(WATERMARK);
      expect(stored._started).toBeUndefined();
    });

    it('is given up on after the last allowed try', async () => {
      stubMailbox([], () => 500);
      const result = await run(withRetries({ BROKEN: MAX_SAVE_TRIES - 1 }));
      expect(detailRequests).toEqual(['BROKEN']);
      expect(JSON.parse(result.stored)._retry).toBeUndefined();
    });

    it('does not save a second copy when the range is read again', async () => {
      stubMailbox(['TWICE']);
      await run(JSON.stringify(POSITIONS));
      expect((await run(JSON.stringify(POSITIONS))).inserted).toBe(0);

      const rows = await db.selectFrom('emails').select('id').where('tenant_id', '=', tenantId).execute();
      expect(rows).toHaveLength(1);
    });

    it('is dropped without being saved once it has left the folder', async () => {
      stubMailbox([], () => 200, ['TRASH']);
      const result = await run(withRetries({ MOVED: 1 }));
      expect(await survives('MOVED')).toBe(false);
      expect(JSON.parse(result.stored)._retry).toBeUndefined();
    });

    it('uses no try when Gmail refuses the account, and stops asking', async () => {
      stubMailbox(['A', 'B', 'C'], (id) => (id === 'A' ? 200 : 401));
      const result = await run(withRetries({ OLD: 4 }));
      expect(detailRequests).toEqual(['A', 'B']);
      expect(inboxRetries(result.stored)).toEqual({ B: 0, C: 0, OLD: 4 });
    });

    it('renews the access token when Gmail refuses it, and passes on that the mailbox must be reconnected', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: false, status: 401, text: async () => 'Invalid Credentials' })),
      );
      const getValidToken = vi
        .fn()
        .mockResolvedValueOnce('revoked')
        .mockRejectedValueOnce(new Error('must be reconnected'));
      await expect(
        new GoogleSyncService(db, { ...(await makeOAuthStub(null)), getValidToken } as any).syncTenant(
          tenantId,
          campaignId,
          userId,
        ),
      ).rejects.toThrow('must be reconnected');
      expect(getValidToken).toHaveBeenLastCalledWith(tenantId, campaignId, { forceRefresh: true });
    });

    it.each([
      ['a missing mail permission', 403, 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 1],
      ['a used-up quota', 403, 'userRateLimitExceeded', 0],
      ['a server error', 500, 'backendError', 0],
    ])('asks for a reconnection only when permission is missing: %s', async (_name, status, body, marks) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: false, status, text: async () => body })),
      );
      const markNeedsReconnect = vi.fn().mockResolvedValue(undefined);
      await expect(
        new GoogleSyncService(db, { ...(await makeOAuthStub(null)), markNeedsReconnect } as any).syncTenant(
          tenantId,
          campaignId,
          userId,
        ),
      ).rejects.toThrow();
      expect(markNeedsReconnect).toHaveBeenCalledTimes(marks);
    });

    it('records nothing when the database is unavailable, so the same range is read again', async () => {
      stubMailbox(['A', 'B']);
      vi.spyOn(EmailIngesterService.prototype, 'ingestEmail').mockRejectedValue(new Error('connection refused'));
      const oauth = await makeOAuthStub(JSON.stringify(POSITIONS));
      const getDeltaLink = vi.fn().mockRejectedValue(new Error('connection refused'));

      await expect(
        new GoogleSyncService(db, { ...oauth, getDeltaLink } as any).syncTenant(tenantId, campaignId, userId),
      ).rejects.toThrow('connection refused');
      expect(savedDeltaLinks).toEqual([]);
      expect(detailRequests).toEqual(['A']);
    });

    it('can save mail for a scheduled sync, which no user requested', async () => {
      stubMailbox(['SCHEDULED']);
      expect((await run(JSON.stringify(POSITIONS), 'system')).inserted).toBe(1);

      const row = await db
        .selectFrom('emails')
        .select('createdby_id')
        .where('tenant_id', '=', tenantId)
        .executeTakeFirstOrThrow();
      expect(String(row.createdby_id)).toBe(userId); // the campaign's admin
    });
  });

  /** Gmail with one listing per label; `details` answers the per-message fetch by id. */
  function stubLabels(
    listed: Record<string, string[]>,
    details: (id: string) => unknown,
    onList?: (label: string) => Promise<void>,
  ) {
    issuedQueries = [];
    const listUrls: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const parsed = new URL(String(url));
        if (parsed.pathname.endsWith('/messages')) {
          listUrls.push(parsed);
          const label = /label:(\w+)/.exec(parsed.searchParams.get('q') ?? '')?.[1] ?? '';
          if (onList) await onList(label);
          return {
            ok: true,
            status: 200,
            json: async () => ({ messages: (listed[label] ?? []).map((id) => ({ id })) }),
          };
        }
        const id = parsed.pathname.split('/').pop() ?? '';
        return { ok: true, status: 200, json: async () => details(id) };
      }),
    );
    return listUrls;
  }

  const textMessage = (id: string, labelIds: string[], body: Buffer, contentType = 'text/plain; charset=UTF-8') => ({
    id,
    labelIds,
    payload: {
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: 'sender@example.com' },
        { name: 'Message-ID', value: `<${id}@example.com>` },
        { name: 'Content-Type', value: contentType },
      ],
      body: { data: body.toString('base64url') },
    },
  });

  const storedBody = async (providerId: string) => {
    const row = await db
      .selectFrom('emails')
      .innerJoin('email_bodies', 'email_bodies.email_id', 'emails.id')
      .select([
        'email_bodies.body_html as body_html',
        'email_bodies.body_text as body_text',
        'emails.folder_id as folder_id',
      ])
      .where('emails.tenant_id', '=', tenantId)
      .where('emails.provider_message_id', '=', `google:${providerId}`)
      .executeTakeFirst();
    return row;
  };

  it('asks Gmail to include Spam and Trash when listing those two folders', async () => {
    const listUrls = stubLabels({}, () => ({}));
    await new GoogleSyncService(db, (await makeOAuthStub(null)) as any).syncTenant(tenantId, campaignId, userId);

    const flag = (label: string) =>
      listUrls
        .find((u) => (u.searchParams.get('q') ?? '').startsWith(`label:${label}`))
        ?.searchParams.get('includeSpamTrash');
    expect(flag('TRASH')).toBe('true');
    expect(flag('SPAM')).toBe('true');
    expect(flag('INBOX')).toBeNull();
    expect(flag('SENT')).toBeNull();
  });

  it('keeps a plain-text body as text: angle brackets and line breaks survive', async () => {
    const text = 'Hi,\nJane Doe <jane@example.org> wrote:\n> see you';
    stubLabels({ INBOX: ['PLAIN'] }, (id) => textMessage(id, ['INBOX'], Buffer.from(text, 'utf8')));
    await new GoogleSyncService(db, (await makeOAuthStub(null)) as any).syncTenant(tenantId, campaignId, userId);

    const body = await storedBody('PLAIN');
    expect(body?.body_html).toContain('&lt;jane@example.org&gt;');
    expect(body?.body_html).toContain('Hi,\nJane Doe');
    expect(body?.body_text).toContain('<jane@example.org>');
  });

  it('saves a message whose attachment has no type', async () => {
    stubLabels({ INBOX: ['UNTYPED'] }, (id) => {
      const { payload } = textMessage(id, ['INBOX'], Buffer.from('hi'));
      const file = { filename: 'notes', body: { attachmentId: 'att-1', size: 3 } };
      return { id, labelIds: ['INBOX'], payload: { ...payload, parts: [payload, file] } };
    });
    await new GoogleSyncService(db, (await makeOAuthStub(null)) as any).syncTenant(tenantId, campaignId, userId);

    const attachment = await db
      .selectFrom('email_attachments')
      .select(['filename', 'content_type'])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    expect(attachment).toEqual({ filename: 'notes', content_type: 'application/octet-stream' });
  });

  it('decodes a body in the charset its part declares', async () => {
    stubLabels({ INBOX: ['LATIN1'] }, (id) =>
      textMessage(id, ['INBOX'], Buffer.from('Caf\xe9 cr\xe8me', 'latin1'), 'text/plain; charset="ISO-8859-1"'),
    );
    await new GoogleSyncService(db, (await makeOAuthStub(null)) as any).syncTenant(tenantId, campaignId, userId);

    expect((await storedBody('LATIN1'))?.body_text).toBe('Café crème');
  });

  // inbox-edge-2: a reply goes to the stored Reply-To, so the sync has to store it.
  it('stores the Reply-To header, and nothing when the message has none', async () => {
    const replyTo = '"Voter, Ann" <voter@example.com>, team@example.com';
    stubLabels({ INBOX: ['WITH_REPLY_TO', 'WITHOUT'] }, (id) => {
      const message = textMessage(id, ['INBOX'], Buffer.from('hi'));
      if (id === 'WITH_REPLY_TO') message.payload.headers.push({ name: 'Reply-To', value: replyTo });
      return message;
    });
    await new GoogleSyncService(db, (await makeOAuthStub(null)) as any).syncTenant(tenantId, campaignId, userId);

    const headersOf = async (id: string) =>
      (
        await db
          .selectFrom('emails')
          .innerJoin('email_headers', 'email_headers.email_id', 'emails.id')
          .select('email_headers.headers_json as headers_json')
          .where('emails.tenant_id', '=', tenantId)
          .where('emails.provider_message_id', '=', `google:${id}`)
          .executeTakeFirstOrThrow()
      ).headers_json;
    expect(await headersOf('WITH_REPLY_TO')).toEqual({
      internetMessageId: '<WITH_REPLY_TO@example.com>',
      'reply-to': replyTo,
    });
    expect(await headersOf('WITHOUT')).toEqual({ internetMessageId: '<WITHOUT@example.com>' });
  });

  it('files a message by its labels, so one sent to yourself is not moved to Sent', async () => {
    stubLabels({ INBOX: ['SELF'], SENT: ['SELF'] }, (id) => textMessage(id, ['INBOX', 'SENT'], Buffer.from('hi')));
    await new GoogleSyncService(db, (await makeOAuthStub(null)) as any).syncTenant(tenantId, campaignId, userId);

    expect(String((await storedBody('SELF'))?.folder_id)).toBe(INBOX);
  });

  it('follows a message trashed in Gmail into the CRM Trash on a re-sync', async () => {
    const TRASH = '5';
    await seedEmail('TRASHED', 1); // filed under Inbox
    stubLabels({ TRASH: ['TRASHED'] }, (id) => textMessage(id, ['TRASH'], Buffer.from('bye')));
    await new GoogleSyncService(db, (await makeOAuthStub(NEEDS_FULL_SYNC)) as any).syncTenant(
      tenantId,
      campaignId,
      userId,
    );

    const row = await db
      .selectFrom('emails')
      .select(['folder_id', 'detached_at'])
      .where('tenant_id', '=', tenantId)
      .where('provider_message_id', '=', 'google:TRASHED')
      .executeTakeFirstOrThrow();
    expect(String(row.folder_id)).toBe(TRASH);
    expect(row.detached_at).toBeNull();
  });

  // Gmail still has it in the Inbox. Taken for mail that left the mailbox, it would be erased after 90 days.
  it('leaves a message that staff put in the Trash of the CRM as it is on a re-sync', async () => {
    const binned = await seedEmail('BINNED', 1);
    await seedEmail('LEFT', 1);
    await new EmailsController().deleteMany(tenantId, [binned]);
    stubLabels({ INBOX: [] }, (id) => textMessage(id, ['INBOX'], Buffer.from('hi')));

    await new GoogleSyncService(db, (await makeOAuthStub(NEEDS_FULL_SYNC)) as any).syncTenant(
      tenantId,
      campaignId,
      userId,
    );

    expect(await isDetached('LEFT')).toBe(true); // control: this message left the mailbox
    expect(await survives('BINNED')).toBe(true);
    expect(await isDetached('BINNED')).toBe(false);
  });

  // REVIEW12, S4:INBOX-1: "Re-sync recent mail" lists the last 48 hours again, deleted messages included.
  it('does not bring back a message staff deleted for good when recent mail is re-synced', async () => {
    const run = async (position: string) =>
      new GoogleSyncService(db, (await makeOAuthStub(position)) as any).syncTenant(tenantId, campaignId, userId);
    stubLabels({ INBOX: ['GONE', 'KEPT'] }, (id) => textMessage(id, ['INBOX'], Buffer.from('hi')));
    await run(NEEDS_FULL_SYNC);
    const emailId = String((await rowFor('GONE'))?.id);
    const controller = new EmailsController();
    await controller.deleteMany(tenantId, [emailId]);
    await controller.deleteMany(tenantId, [emailId], undefined, undefined, { permanent: true });
    expect(await survives('GONE')).toBe(false);

    await run(NEEDS_FULL_SYNC);

    expect(await survives('GONE')).toBe(false);
    expect(await survives('KEPT')).toBe(true);
  });

  // A run takes minutes; the connection can change under it. It used to write its own positions
  // back regardless, over a reset, into another account's connection, or into a removed one.
  describe('when the connection changes during a run', () => {
    const WATERMARK = Math.floor(Date.now() / 1000) - 600;
    const POSITIONS = JSON.stringify({ INBOX: WATERMARK, SENT: WATERMARK, TRASH: WATERMARK, SPAM: WATERMARK });

    it('stops and keeps a "Re-sync recent mail" request made meanwhile', async () => {
      stubLabels(
        {},
        () => ({}),
        async (label) => {
          if (label === 'SENT') await changeRow({ delta_link: NEEDS_FULL_SYNC });
        },
      );
      await new GoogleSyncService(db, (await makeOAuthStub(POSITIONS)) as any).syncTenant(tenantId, campaignId, userId);

      expect(savedDeltaLinks).toHaveLength(1); // the Inbox only
      expect((await storedRow())?.delta_link).toBe(NEEDS_FULL_SYNC);
    });

    it('stops when a different account is connected meanwhile, and saves nothing into it', async () => {
      stubLabels(
        { SENT: ['OLD_ACCOUNT_MAIL'] },
        (id) => textMessage(id, ['SENT'], Buffer.from('hi')),
        async (label) => {
          if (label === 'SENT') await changeRow({ google_email: 'other@example.com', delta_link: NEEDS_FULL_SYNC });
        },
      );
      await new GoogleSyncService(db, (await makeOAuthStub(POSITIONS)) as any).syncTenant(tenantId, campaignId, userId);

      expect(await survives('OLD_ACCOUNT_MAIL')).toBe(false);
      expect(await storedRow()).toEqual({ delta_link: NEEDS_FULL_SYNC, google_email: 'other@example.com' });
    });

    it('stops when the mailbox is disconnected meanwhile', async () => {
      stubLabels(
        { SENT: ['AFTER_DISCONNECT'] },
        (id) => textMessage(id, ['SENT'], Buffer.from('hi')),
        async (label) => {
          if (label === 'SENT') {
            await db.deleteFrom('google_oauth_tokens').where('tenant_id', '=', tenantId).execute();
          }
        },
      );
      const result = await new GoogleSyncService(db, (await makeOAuthStub(POSITIONS)) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      expect(result.inserted).toBe(0);
      expect(await survives('AFTER_DISCONNECT')).toBe(false);
      expect(await storedRow()).toBeUndefined();
    });

    it('does nothing for a mailbox that is no longer connected', async () => {
      stubLabels({}, () => ({}));
      const getValidToken = vi.fn();
      const result = await new GoogleSyncService(db, { getValidToken } as any).syncTenant(tenantId, campaignId, userId);
      expect(result.inserted).toBe(0);
      expect(getValidToken).not.toHaveBeenCalled();
    });
  });
});
