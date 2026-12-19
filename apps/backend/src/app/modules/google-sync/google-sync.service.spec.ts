import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { EmailIngesterService } from '../emails/services/email-ingester.service';
import { MAX_SAVE_TRIES } from '../emails/services/sync-retry-list';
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

  /** Minimal stand-in for GoogleOAuthService: only what syncTenant actually calls. */
  function makeOAuthStub(deltaLink: string | null) {
    return {
      getValidToken: async () => 'test-token',
      getDeltaLink: async () => deltaLink,
      saveDeltaLink: async (_t: string, _c: string, value: string) => {
        savedDeltaLinks.push(value);
      },
    };
  }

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
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('bounds a first sync to the last 48 hours', async () => {
    stubGmail();
    service = new GoogleSyncService(db, makeOAuthStub(null) as any);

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
    service = new GoogleSyncService(db, makeOAuthStub(null) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    expect(issuedQueries.length).toBeGreaterThan(0);
    for (const q of issuedQueries) {
      expect(q).toMatch(/after:\d+/);
    }
  });

  it('resumes from the stored watermark on an incremental sync', async () => {
    const watermark = Math.floor(Date.now() / 1000) - 600; // ten minutes ago
    stubGmail();
    service = new GoogleSyncService(db, makeOAuthStub(JSON.stringify({ INBOX: watermark })) as any);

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
    service = new GoogleSyncService(db, makeOAuthStub(JSON.stringify({ _needs_full_sync: true })) as any);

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
    service = new GoogleSyncService(db, makeOAuthStub(null) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    // One save per synced folder (Inbox, Sent, Trash, Spam), so a late failure cannot discard
    // the progress of the folders that already succeeded.
    expect(savedDeltaLinks.length).toBe(4);
    expect(Object.keys(JSON.parse(savedDeltaLinks[0]))).toEqual(['INBOX']);
  });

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
      const result = await new GoogleSyncService(db, makeOAuthStub(stored) as any).syncTenant(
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
        new GoogleSyncService(db, { ...makeOAuthStub(null), getValidToken } as any).syncTenant(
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
        new GoogleSyncService(db, { ...makeOAuthStub(null), markNeedsReconnect } as any).syncTenant(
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
      const oauth = makeOAuthStub(JSON.stringify(POSITIONS));
      const getDeltaLink = vi
        .fn()
        .mockResolvedValueOnce(JSON.stringify(POSITIONS))
        .mockRejectedValue(new Error('connection refused'));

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
});
