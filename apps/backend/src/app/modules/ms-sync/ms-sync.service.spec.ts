import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { EmailRepo } from '../emails/repositories/email.repo';
import { SPECIAL_FOLDERS } from '../../../../../../libs/common/src';

// `graphGet` receives the URL that was passed to `client.api(...)`, so a test can answer
// per-folder. Tests that do not care keep using `mockResolvedValue`, which ignores the argument.
const graphGet = vi.fn();
/** Request headers set on each Graph request, in request order. */
const graphHeaders: Array<{ url: string; headers: Record<string, string> }> = [];
const graphApi = vi.fn((url: string) => {
  // `.options()` mirrors GraphRequest's chainable per-request fetch options (the service uses it
  // to set a timeout signal); the fake ignores the value and returns the same request. `.header()`
  // is recorded so a test can check what the service asked for.
  const headers: Record<string, string> = {};
  graphHeaders.push({ url, headers });
  const request = {
    get: () => graphGet(url),
    options: () => request,
    header: (name: string, value: string) => {
      headers[name] = value;
      return request;
    },
  };
  return request;
});

vi.mock('@microsoft/microsoft-graph-client', () => ({
  Client: { init: () => ({ api: graphApi }) },
}));

const { MsSyncService, inReplyToOfGraphMessage } = await import('./ms-sync.service');
const { EmailIngesterService } = await import('../emails/services/email-ingester.service');
const { MAX_SAVE_TRIES, MAX_UNFINISHED_STARTS, MailboxSyncRun } = await import('../emails/services/sync-retry-list');

// The Graph adapter carries the same two invariants as the Gmail one, and the same consequence for
// getting them wrong: an initial sync must be bounded to 48 hours, and the deletion sweep must only
// judge mail inside the window it actually fetched. An expired delta link forces the sweep path on
// an established mailbox, so an unscoped sweep here destroys history without anyone pressing
// anything.
describe('MsSyncService initial window (integration)', () => {
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);

  const INBOX = '11';
  const SENT = '3';
  const HOUR_MS = 60 * 60 * 1000;

  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let savedDeltaLinks: string[];

  const MAILBOX = 'mailbox@example.com';
  const NEEDS_FULL_SYNC = JSON.stringify({ _needs_full_sync: true });

  /**
   * Connect the mailbox with `deltaLink` as its stored position, and return a minimal stand-in for
   * MsOAuthService (only what syncTenant calls). The run reads and writes its position on the real
   * connection row, so the row has to exist.
   */
  async function makeOAuthStub(deltaLink: string | null) {
    await db
      .insertInto('ms_oauth_tokens')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        user_id: userId,
        access_token: 'enc-access',
        refresh_token: 'enc-refresh',
        expires_at: new Date(Date.now() + HOUR_MS),
        ms_email: MAILBOX,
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
      .selectFrom('ms_oauth_tokens')
      .select(['delta_link', 'ms_email'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();

  /** Every URL the service asked Graph for, in order. */
  const requestedUrls = () => graphApi.mock.calls.map((c) => String(c[0]));

  async function seedEmail(
    providerId: string,
    ageHours: number,
    crmState: { assigned_to?: string | null; status?: string; is_favourite?: boolean; folder_id?: string } = {},
  ) {
    const created = await db
      .insertInto('emails')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: crmState.folder_id ?? INBOX,
        from_email: 'sender@example.com',
        to_email: `user-${userId}@example.com`,
        subject: `Message ${providerId}`,
        provider_message_id: `ms:${providerId}`,
        assigned_to: crmState.assigned_to ?? null,
        is_favourite: crmState.is_favourite ?? false,
        status: crmState.status ?? 'open',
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

  async function seedComment(emailId: string, text: string) {
    await db
      .insertInto('email_comments')
      .values({
        tenant_id: tenantId,
        email_id: emailId,
        author_id: userId,
        comment: text,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  }

  /** The stored row for a provider id, or undefined if it was destroyed. */
  const rowFor = async (providerId: string) =>
    await db
      .selectFrom('emails')
      .select(['id', 'detached_at', 'assigned_to', 'status', 'is_favourite'])
      .where('tenant_id', '=', tenantId)
      .where('provider_message_id', '=', `ms:${providerId}`)
      .executeTakeFirst();

  const survives = async (providerId: string) => !!(await rowFor(providerId));

  const isDetached = async (providerId: string) => {
    const row = await rowFor(providerId);
    return !!row && row.detached_at !== null;
  };

  const commentsOn = async (emailId: string) => {
    const rows = await db
      .selectFrom('email_comments')
      .select('comment')
      .where('tenant_id', '=', tenantId)
      .where('email_id', '=', emailId)
      .execute();
    return rows.map((r: { comment: string }) => r.comment);
  };

  /** One Graph message payload, shaped the way the delta endpoint returns it. */
  const graphMessage = (id: string, internetMessageId: string) => ({
    id,
    subject: 'Round trip',
    from: { emailAddress: { address: 'sender@example.com' } },
    toRecipients: [{ emailAddress: { address: `user-${userId}@example.com` } }],
    body: { content: '<p>hello</p>' },
    receivedDateTime: new Date().toISOString(),
    internetMessageId,
    replyTo: [] as unknown[],
  });

  /** Answer `messages` for one folder's delta only; every other folder comes back empty. */
  function respondForFolder(wellKnownName: string, messages: unknown[]) {
    graphGet.mockImplementation(async (url: string) => ({
      value: String(url).includes(`/mailFolders/${wellKnownName}/`) ? messages : [],
      '@odata.deltaLink': 'https://graph/delta-next',
    }));
  }

  const respondForInbox = (messages: unknown[]) => respondForFolder('inbox', messages);

  /**
   * Delta links for all four folders, so no folder takes the initial-sync path (and no folder runs
   * the reconciliation sweep). The URLs keep the real `/mailFolders/<name>/` shape because
   * `respondForInbox` decides what to return by matching on it.
   */
  const storedDelta = (wellKnownName: string) =>
    `https://graph.microsoft.com/v1.0/me/mailFolders/${wellKnownName}/messages/delta?$deltatoken=stored`;

  const storedDeltaMap = () =>
    JSON.stringify({
      inbox: storedDelta('inbox'),
      sentitems: storedDelta('sentitems'),
      deleteditems: storedDelta('deleteditems'),
      junkemail: storedDelta('junkemail'),
    });

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    savedDeltaLinks = [];

    graphApi.mockClear();
    graphHeaders.length = 0;
    // Empty folders: the state in which a badly-scoped sweep concludes the mailbox was emptied.
    graphGet.mockReset();
    graphGet.mockResolvedValue({ value: [], '@odata.deltaLink': 'https://graph/delta-next' });

    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    // Record every position the run managed to store.
    const realCheckpoint = MailboxSyncRun.prototype.checkpoint;
    vi.spyOn(MailboxSyncRun.prototype, 'checkpoint').mockImplementation(async function (
      this: InstanceType<typeof MailboxSyncRun>,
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
    vi.restoreAllMocks();
    for (const table of ['email_comments', 'email_recipients', 'email_attachments', 'email_headers', 'email_bodies']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('emails').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('ms_oauth_tokens').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('bounds a first sync to the last 48 hours', async () => {
    const service = new MsSyncService(db, (await makeOAuthStub(null)) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    const inboxUrl = requestedUrls().find((u) => u.includes('/mailFolders/inbox/')) ?? '';
    const iso = /receivedDateTime ge ([^&]+)/.exec(inboxUrl)?.[1];
    expect(iso).toBeTruthy();

    const hoursBack = (Date.now() - new Date(String(iso)).getTime()) / HOUR_MS;
    expect(hoursBack).toBeGreaterThan(47.5);
    expect(hoursBack).toBeLessThan(48.5);
  });

  it('bounds every initial folder request, so none is unfiltered', async () => {
    const service = new MsSyncService(db, (await makeOAuthStub(null)) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    const deltaUrls = requestedUrls().filter((u) => u.includes('/messages/delta'));
    expect(deltaUrls.length).toBe(4); // inbox, sentitems, deleteditems, junkemail
    for (const url of deltaUrls) {
      expect(url).toContain('receivedDateTime ge ');
    }
  });

  it('resumes from the stored delta link instead of rebuilding a windowed URL', async () => {
    const stored = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=abc';
    const service = new MsSyncService(db, (await makeOAuthStub(JSON.stringify({ inbox: stored }))) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    expect(requestedUrls()).toContain(stored);
  });

  // A13-1. When a message ends the process, no error can be caught: only the start was recorded.
  it('leaves a message out when the process has stopped three times while reading it', async () => {
    const page = [graphMessage('A', '<a@example.com>'), graphMessage('KILLER', '<k@example.com>')];
    let reads = 0;
    graphGet.mockImplementation(async (url: string) => {
      if (String(url).includes('/messages/KILLER/attachments')) {
        reads++;
        return await new Promise(() => undefined); // nothing follows, as when the process is ended
      }
      if (String(url).includes('/attachments')) return { value: [] };
      return {
        value: String(url).includes('/mailFolders/inbox/') ? [...page, graphMessage('B', '<b@example.com>')] : [],
        '@odata.deltaLink': 'https://graph/delta-next',
      };
    });
    const service = new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any);
    const storedState = async () => {
      const row = await db
        .selectFrom('ms_oauth_tokens')
        .select('delta_link')
        .where('tenant_id', '=', tenantId)
        .executeTakeFirst();
      return JSON.parse(row.delta_link);
    };
    for (let restart = 1; restart <= MAX_UNFINISHED_STARTS; restart++) {
      void service.syncTenant(tenantId, campaignId, userId);
      await vi.waitFor(() => expect(reads).toBe(restart), { timeout: 5_000 });
      // The new position arrived with the page, but the page was not finished.
      expect((await storedState()).inbox).toBe(storedDelta('inbox'));
    }

    await service.syncTenant(tenantId, campaignId, userId);

    expect(reads).toBe(MAX_UNFINISHED_STARTS);
    expect([await survives('A'), await survives('KILLER'), await survives('B')]).toEqual([true, false, true]);
    expect((await storedState()).inbox).toBe('https://graph/delta-next');
    expect((await storedState())._started).toBeUndefined();
  });

  it('restarts bounded after a 410 Gone, not unfiltered', async () => {
    // An expired delta link must not become a back door to enumerating the whole mailbox.
    let firstCall = true;
    graphGet.mockImplementation(async () => {
      if (firstCall) {
        firstCall = false;
        const err: any = new Error('Gone');
        err.statusCode = 410;
        throw err;
      }
      return { value: [], '@odata.deltaLink': 'https://graph/delta-next' };
    });

    const stored = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=expired';
    const service = new MsSyncService(db, (await makeOAuthStub(JSON.stringify({ inbox: stored }))) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    const retryUrl = requestedUrls().find((u, i) => i > 0 && u.includes('/mailFolders/inbox/messages/delta'));
    expect(retryUrl).toContain('receivedDateTime ge ');
  });

  it('does not touch mail older than the window when the delta link is cleared', async () => {
    await seedEmail('OLD_MESSAGE', 24 * 30); // a month old
    await seedEmail('RECENT_MESSAGE', 1); // inside the window

    const service = new MsSyncService(db, (await makeOAuthStub(JSON.stringify({ _needs_full_sync: true }))) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    // Outside the fetched window, so the sweep has no opinion about it at all.
    expect(await isDetached('OLD_MESSAGE')).toBe(false);
    // Inside the window and not returned by the server: detached (hidden), never destroyed.
    expect(await survives('RECENT_MESSAGE')).toBe(true);
    expect(await isDetached('RECENT_MESSAGE')).toBe(true);
  });

  it('skips messages older than the window even if Graph ignores the filter', async () => {
    // Graph's $filter support on delta is narrow, so the page loop re-checks each message. If that
    // check regresses, an unfiltered response would ingest the entire mailbox.
    graphGet.mockResolvedValue({
      value: [
        {
          id: 'ANCIENT',
          subject: 'Old news',
          from: { emailAddress: { address: 'sender@example.com' } },
          toRecipients: [],
          body: { content: '<p>old</p>' },
          receivedDateTime: new Date(Date.now() - 24 * 30 * HOUR_MS).toISOString(),
          internetMessageId: '<ancient@example.com>',
        },
      ],
      '@odata.deltaLink': 'https://graph/delta-next',
    });

    const service = new MsSyncService(db, (await makeOAuthStub(null)) as any);
    const result = await service.syncTenant(tenantId, campaignId, userId);

    expect(result.inserted).toBe(0);
    expect(await survives('ANCIENT')).toBe(false);
  });

  it("stores the sender's name", async () => {
    const from = { emailAddress: { name: 'Jane Smith', address: 'js@example.com' } };
    respondForInbox([{ ...graphMessage('NAMED', '<named@example.com>'), from }]);
    const service = new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any);
    await service.syncTenant(tenantId, campaignId, userId);
    const stored = await db
      .selectFrom('emails')
      .select(['from_name', 'from_email'])
      .where('tenant_id', '=', tenantId)
      .where('provider_message_id', '=', 'ms:NAMED')
      .executeTakeFirst();
    expect(stored).toEqual({ from_name: 'Jane Smith', from_email: 'js@example.com' });
  });

  // A folder-scoped Graph delta marks a message `@removed` when it LEAVES the folder — archived,
  // dragged elsewhere, filed by a rule — not only when it is deleted. This used to hard-delete the
  // CRM's copy and every child row with it, so archiving a message in Outlook destroyed the
  // internal comments the team had written on it, who it was assigned to, and its triage status.
  describe('a message that leaves the folder upstream', () => {
    it('keeps the row and everything the CRM added to it', async () => {
      const emailId = await seedEmail('ARCHIVED', 2, {
        assigned_to: userId,
        status: 'closed',
        is_favourite: true,
      });
      await seedComment(emailId, 'Chased this with the volunteer coordinator');

      respondForInbox([{ id: 'ARCHIVED', '@removed': { reason: 'deleted' } }]);
      const service = new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any);

      await service.syncTenant(tenantId, campaignId, userId);

      const row = await rowFor('ARCHIVED');
      expect(row).toBeTruthy();
      expect(row?.detached_at).not.toBeNull();
      expect(String(row?.assigned_to)).toBe(userId);
      expect(row?.status).toBe('closed');
      expect(row?.is_favourite).toBe(true);
      expect(await commentsOn(emailId)).toEqual(['Chased this with the volunteer coordinator']);
    });

    it('stops appearing in the Inbox listing but is still reachable by id', async () => {
      const emailId = await seedEmail('ARCHIVED', 2);

      const repo = new EmailRepo();
      const before = await repo.getByFolderWithAttachmentFlag(userId, tenantId, campaignId, INBOX);
      expect(before.map((e: { id: string }) => String(e.id))).toContain(emailId);

      respondForInbox([{ id: 'ARCHIVED', '@removed': { reason: 'deleted' } }]);
      const service = new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any);
      await service.syncTenant(tenantId, campaignId, userId);

      const after = await repo.getByFolderWithAttachmentFlag(userId, tenantId, campaignId, INBOX);
      expect(after.map((e: { id: string }) => String(e.id))).not.toContain(emailId);

      // A link from a notification, a mention or an activity entry still opens it, so the
      // comments on it are not orphaned somewhere no one can reach.
      expect(await repo.getEmailWithHeadersAndRecipients(tenantId, emailId)).toBeTruthy();
    });

    it('stays on the assignee’s worklist, because someone in the CRM put it there', async () => {
      await seedEmail('ARCHIVED', 2, { assigned_to: userId, status: 'open' });

      respondForInbox([{ id: 'ARCHIVED', '@removed': { reason: 'deleted' } }]);
      const service = new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any);
      await service.syncTenant(tenantId, campaignId, userId);

      const repo = new EmailRepo();
      const assigned = await repo.getByFolderWithAttachmentFlag(
        userId,
        tenantId,
        campaignId,
        SPECIAL_FOLDERS.ASSIGNED_TO_ME,
      );
      expect(assigned.length).toBe(1);

      // …but the Inbox badge (unread count) no longer counts it.
      const counts = await repo.getEmailCountsByFolder(userId, tenantId, campaignId);
      expect(counts[INBOX]).toBe(0);
    });

    it('stops being counted in that folder’s badge', async () => {
      // The Inbox badge is an unread count; every other real folder's badge is the plain per-folder
      // row count, which is a separate query and needs its own guard.
      await seedEmail('ARCHIVED_SENT', 2, { folder_id: SENT });

      const repo = new EmailRepo();
      const before = await repo.getEmailCountsByFolder(userId, tenantId, campaignId);
      expect(before[SENT]).toBe(1);

      respondForFolder('sentitems', [{ id: 'ARCHIVED_SENT', '@removed': { reason: 'deleted' } }]);
      const service = new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any);
      await service.syncTenant(tenantId, campaignId, userId);

      const after = await repo.getEmailCountsByFolder(userId, tenantId, campaignId);
      expect(after[SENT] ?? 0).toBe(0);
    });

    it('re-attaches the original row when the message comes back, under a new provider id', async () => {
      // Moving a message out of the Inbox and back in is ordinary. Graph issues a NEW message id on
      // the way back, so only the stable Message-ID header can recognise it as the same item —
      // without that, the round trip would leave a hidden row behind and insert a duplicate.
      const imid = '<round-trip@example.com>';
      const emailId = await seedEmail('ORIGINAL', 2);
      await db
        .updateTable('email_headers')
        .set({ raw_headers: `Message-ID: ${imid}\r\n` })
        .where('tenant_id', '=', tenantId)
        .where('email_id', '=', emailId)
        .execute();
      await seedComment(emailId, 'Reply drafted, waiting on the candidate');

      respondForInbox([{ id: 'ORIGINAL', '@removed': { reason: 'deleted' } }]);
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );
      expect(await isDetached('ORIGINAL')).toBe(true);

      respondForInbox([graphMessage('MOVED_BACK', imid)]);
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      const inboxRows = await db
        .selectFrom('emails')
        .select(['id', 'detached_at', 'provider_message_id'])
        .where('tenant_id', '=', tenantId)
        .where('folder_id', '=', INBOX)
        .execute();

      expect(inboxRows.length).toBe(1); // re-attached, not duplicated
      expect(String(inboxRows[0].id)).toBe(emailId); // the SAME row, so the comment came back with it
      expect(inboxRows[0].detached_at).toBeNull();
      expect(inboxRows[0].provider_message_id).toBe('ms:MOVED_BACK');
      expect(await commentsOn(emailId)).toEqual(['Reply drafted, waiting on the candidate']);
    });

    it('re-attaches when the message comes back under the same provider id', async () => {
      const emailId = await seedEmail('SAME_ID', 2);
      await seedComment(emailId, 'Ask the treasurer about this');

      respondForInbox([{ id: 'SAME_ID', '@removed': { reason: 'deleted' } }]);
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );
      expect(await isDetached('SAME_ID')).toBe(true);

      respondForInbox([graphMessage('SAME_ID', '<same-id@example.com>')]);
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      expect(await isDetached('SAME_ID')).toBe(false);
      expect(await commentsOn(emailId)).toEqual(['Ask the treasurer about this']);
    });
  });

  it('checkpoints after each folder rather than only at the end', async () => {
    const service = new MsSyncService(db, (await makeOAuthStub(null)) as any);

    await service.syncTenant(tenantId, campaignId, userId);

    expect(savedDeltaLinks.length).toBe(4);
    expect(Object.keys(JSON.parse(savedDeltaLinks[0]))).toEqual(['inbox']);
  });

  // The delta link moves past a message that failed to save, so the message itself has to be
  // remembered: it used to be logged once and never fetched again.
  describe('a message that could not be saved', () => {
    const withRetries = (inbox: Record<string, number>) =>
      JSON.stringify({ ...JSON.parse(storedDeltaMap()), _retry: { inbox } });
    /** Requests for a single message by id; listing a new message's attachments is not one. */
    const byIdUrls = () =>
      requestedUrls().filter((u) => /\/messages\//.test(u) && !/\/messages\/delta|\/attachments\?/.test(u));

    function graphError(statusCode: number) {
      return Object.assign(new Error('Graph refused'), { statusCode });
    }

    /** Empty deltas (or `delta` for the Inbox); `byId` answers a request for a single message. */
    function respond(byId: (url: string) => unknown, delta: unknown[] = []) {
      graphGet.mockImplementation(async (url: string) => {
        if (url.includes('/attachments?')) return { value: [] };
        if (!url.includes('/messages/delta')) return byId(url);
        return {
          value: url.includes('/mailFolders/inbox/') ? delta : [],
          '@odata.deltaLink': `${url.split('?')[0]}?$deltatoken=next`,
        };
      });
    }

    async function run(stored: string | null, requestedBy = userId) {
      const result = await new MsSyncService(db, (await makeOAuthStub(stored)) as any).syncTenant(
        tenantId,
        campaignId,
        requestedBy,
      );
      return { ...result, stored: savedDeltaLinks[savedDeltaLinks.length - 1] as string };
    }

    /** Make saving fail for one message id; everything else is really saved. */
    function failSaving(id: string) {
      const original = EmailIngesterService.prototype.ingestEmail;
      return vi.spyOn(EmailIngesterService.prototype, 'ingestEmail').mockImplementation(async function (
        this: InstanceType<typeof EmailIngesterService>,
        ...args: Parameters<typeof original>
      ) {
        if (args[0].id === id) throw new Error('cannot save');
        return await original.apply(this, args);
      });
    }

    it('is fetched by id and saved by the next sync, while the delta link moves on', async () => {
      const flaky = graphMessage('FLAKY', '<flaky@example.com>');
      respond(() => flaky, [flaky, graphMessage('FINE', '<fine@example.com>')]);
      const failing = failSaving('FLAKY');
      const first = await run(storedDeltaMap());
      expect(first.inserted).toBe(1);
      expect(JSON.parse(first.stored).inbox).toContain('$deltatoken=next');
      expect(JSON.parse(first.stored)._retry).toEqual({ inbox: { FLAKY: 1 } });
      expect(byIdUrls()).toEqual([]); // already tried in this run

      failing.mockRestore();
      respond(() => flaky);
      const second = await run(first.stored);
      expect(second.inserted).toBe(1);
      expect(byIdUrls()[0]).toContain('/me/mailFolders/inbox/messages/FLAKY?');
      expect(await survives('FLAKY')).toBe(true);
      expect(JSON.parse(second.stored)._retry).toBeUndefined();
    });

    it('is given up on after the last allowed try', async () => {
      respond(() => graphMessage('BROKEN', '<broken@example.com>'));
      failSaving('BROKEN');
      const result = await run(withRetries({ BROKEN: MAX_SAVE_TRIES - 1 }));
      expect(byIdUrls()).toHaveLength(1);
      expect(JSON.parse(result.stored)._retry).toBeUndefined();
    });

    it('is dropped when it was moved or deleted upstream', async () => {
      respond(() => {
        throw graphError(404);
      }, [{ id: 'REMOVED', '@removed': { reason: 'deleted' } }]);
      const result = await run(withRetries({ REMOVED: 1, GONE: 1 }));
      expect(byIdUrls()).toHaveLength(1);
      expect(byIdUrls()[0]).toContain('/messages/GONE?');
      expect(JSON.parse(result.stored)._retry).toBeUndefined();
    });

    it('survives an expired delta link, even when it is older than the new window', async () => {
      const old = {
        ...graphMessage('OLD', '<old@example.com>'),
        receivedDateTime: new Date(Date.now() - 72 * HOUR_MS).toISOString(),
      };
      graphGet.mockImplementation(async (url: string) => {
        if (url.includes('deltatoken=stored')) throw graphError(410);
        if (!url.includes('/messages/delta')) return old;
        return { value: [], '@odata.deltaLink': 'https://graph/delta-next' };
      });
      await run(withRetries({ OLD: 1 }));
      expect(await survives('OLD')).toBe(true);
      expect(await isDetached('OLD')).toBe(false);
    });

    it('uses no try when Graph refuses the account', async () => {
      respond(() => {
        throw graphError(401);
      });
      const result = await run(withRetries({ A: 2, B: 3 }));
      // Asked once, then once more after renewing the access token; then left for the next sync.
      expect(byIdUrls()).toHaveLength(2);
      expect(JSON.parse(result.stored)._retry).toEqual({ inbox: { A: 2, B: 3 } });
    });

    it('renews the access token when Graph refuses it, and passes on that the mailbox must be reconnected', async () => {
      graphGet.mockRejectedValue(graphError(401));
      const getValidToken = vi
        .fn()
        .mockResolvedValueOnce('revoked')
        .mockRejectedValueOnce(new Error('must be reconnected'));
      await expect(
        new MsSyncService(db, { ...(await makeOAuthStub(null)), getValidToken } as any).syncTenant(
          tenantId,
          campaignId,
          userId,
        ),
      ).rejects.toThrow('must be reconnected');
      expect(getValidToken).toHaveBeenLastCalledWith(tenantId, campaignId, { forceRefresh: true });
    });

    it('records nothing when the database is unavailable, so the same range is read again', async () => {
      respond(() => null, [graphMessage('A', '<a@example.com>'), graphMessage('B', '<b@example.com>')]);
      const ingest = vi
        .spyOn(EmailIngesterService.prototype, 'ingestEmail')
        .mockRejectedValue(new Error('connection refused'));
      const getDeltaLink = vi.fn().mockRejectedValue(new Error('connection refused'));

      await expect(
        new MsSyncService(db, { ...(await makeOAuthStub(null)), getDeltaLink } as any).syncTenant(
          tenantId,
          campaignId,
          userId,
        ),
      ).rejects.toThrow('connection refused');
      expect(savedDeltaLinks).toEqual([]);
      expect(ingest).toHaveBeenCalledOnce();
    });

    it('can save mail for a scheduled sync, which no user requested', async () => {
      respond(() => null, [graphMessage('SCHEDULED', '<scheduled@example.com>')]);
      expect((await run(storedDeltaMap(), 'system')).inserted).toBe(1);
      expect(await survives('SCHEDULED')).toBe(true);
    });
  });

  it('asks Graph for HTML bodies, and escapes a body Graph still returns as text', async () => {
    respondForInbox([
      {
        ...graphMessage('PLAIN', '<plain@example.com>'),
        body: { contentType: 'text', content: 'Jane <jane@example.org>\nbye' },
      },
    ]);
    await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
      tenantId,
      campaignId,
      userId,
    );

    const deltaRequests = graphHeaders.filter((r) => r.url.includes('/messages/delta'));
    expect(deltaRequests.length).toBeGreaterThan(0);
    for (const r of deltaRequests) expect(r.headers['Prefer']).toBe('outlook.body-content-type="html"');

    const body = await db
      .selectFrom('email_bodies')
      .select(['body_html', 'body_text'])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    expect(body.body_html).toContain('&lt;jane@example.org&gt;');
    expect(body.body_html).toContain('Jane &lt;jane@example.org&gt;\nbye');
    expect(body.body_text).toBe('Jane <jane@example.org> bye');
  });

  // inbox-edge-2: a reply goes to the stored Reply-To, so the sync has to store it.
  describe('Reply-To', () => {
    const address = (value: string) => ({ emailAddress: { address: value } });
    /** As a delta link made before the sync asked for replyTo lists it: without the property. */
    const fromOlderLink = (id: string, messageId: string) => ({ ...graphMessage(id, messageId), replyTo: undefined });
    const replyToRequests = () => requestedUrls().filter((u) => /\/me\/messages\/[^/?]+\?\$select=id,replyTo$/.test(u));
    const headersOf = async (id: string) =>
      (
        await db
          .selectFrom('emails')
          .innerJoin('email_headers', 'email_headers.email_id', 'emails.id')
          .select('email_headers.headers_json as headers_json')
          .where('emails.tenant_id', '=', tenantId)
          .where('emails.provider_message_id', '=', `ms:${id}`)
          .executeTakeFirstOrThrow()
      ).headers_json;
    const sync = async (deltaLink: string | null) =>
      new MsSyncService(db, (await makeOAuthStub(deltaLink)) as any).syncTenant(tenantId, campaignId, userId);

    it('asks for replyTo and stores its addresses, or nothing when the message has none', async () => {
      respondForInbox([
        {
          ...graphMessage('A', '<a@example.com>'),
          replyTo: [address('voter@example.com'), address('team@example.com')],
        },
        { ...graphMessage('B', '<b@example.com>'), replyTo: [] },
      ]);
      await sync(null);

      const initial = requestedUrls().find((u) => u.includes('/mailFolders/inbox/messages/delta'));
      expect(/\$select=([^&]*)/.exec(initial ?? '')?.[1]?.split(',')).toContain('replyTo');
      expect(await headersOf('A')).toEqual({
        internetMessageId: '<a@example.com>',
        'reply-to': 'voter@example.com, team@example.com',
      });
      expect(await headersOf('B')).toEqual({ internetMessageId: '<b@example.com>' });
      expect(replyToRequests()).toEqual([]);
    });

    it('reads replyTo separately for a new message when an older delta link leaves it out', async () => {
      await seedEmail('KNOWN', 1);
      graphGet.mockImplementation(async (url: string) => {
        if (url.startsWith('/me/messages/')) return { id: 'NEW', replyTo: [address('voter@example.com')] };
        return {
          value: url.includes('/mailFolders/inbox/')
            ? [fromOlderLink('NEW', '<new@example.com>'), fromOlderLink('KNOWN', '<KNOWN@example.com>')]
            : [],
          '@odata.deltaLink': 'https://graph/delta-next',
        };
      });
      await sync(storedDeltaMap());

      expect(await headersOf('NEW')).toMatchObject({ 'reply-to': 'voter@example.com' });
      // The stored message costs no extra request.
      expect(replyToRequests()).toEqual(['/me/messages/NEW?$select=id,replyTo']);
    });

    it('does not save the message without its Reply-To when that request fails, and retries it next time', async () => {
      graphGet.mockImplementation(async (url: string) => {
        if (url.startsWith('/me/messages/')) throw Object.assign(new Error('unavailable'), { statusCode: 503 });
        return {
          value: url.includes('/mailFolders/inbox/') ? [fromOlderLink('LATER', '<later@example.com>')] : [],
          '@odata.deltaLink': `${url.split('?')[0]}?$deltatoken=next`,
        };
      });
      await sync(storedDeltaMap());

      expect(await survives('LATER')).toBe(false);
      expect(JSON.parse(String((await storedRow())?.delta_link))._retry).toEqual({ inbox: { LATER: 1 } });
    });
  });

  describe('attachments', () => {
    const withAttachment = (id: string) => ({
      ...graphMessage(id, `<${id}@example.com>`),
      hasAttachments: true,
      body: { contentType: 'html', content: '<p>logo <img src="cid:logo@x"></p>' },
    });
    const attachmentsListed = () => requestedUrls().filter((u) => u.includes('/attachments?'));

    const storedAttachments = async () =>
      await db
        .selectFrom('email_attachments')
        .select(['filename', 'cid', 'file_id'])
        .where('tenant_id', '=', tenantId)
        .execute();

    it('falls back when Graph refuses to $select contentId, and reads it per inline attachment', async () => {
      graphGet.mockImplementation(async (url: string) => {
        if (url.includes('/attachments?') && url.includes('contentId')) {
          throw Object.assign(new Error('Bad request'), { statusCode: 400 });
        }
        if (url.includes('/attachments?')) {
          return { value: [{ id: 'ATT1', name: 'logo.png', contentType: 'image/png', size: 4, isInline: true }] };
        }
        if (url.includes('/attachments/ATT1')) {
          return { id: 'ATT1', contentId: 'logo@x', contentBytes: Buffer.from('logo').toString('base64') };
        }
        return {
          value: url.includes('/mailFolders/inbox/') ? [withAttachment('WITH_LOGO')] : [],
          '@odata.deltaLink': 'https://graph/delta-next',
        };
      });
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      const atts = await storedAttachments();
      expect(atts).toHaveLength(1);
      expect(atts[0].cid).toBe('logo@x');
      expect(atts[0].file_id).not.toBeNull(); // stored from the payload already read
      // The metadata listing never asked for payloads, and the payload was read once.
      for (const url of attachmentsListed()) expect(url).toContain('$select=');
      expect(requestedUrls().filter((u) => u.includes('/attachments/ATT1'))).toHaveLength(1);
    });

    it('does not save a message whose attachments could not be listed, and retries it next time', async () => {
      graphGet.mockImplementation(async (url: string) => {
        if (url.includes('/attachments?')) throw Object.assign(new Error('unavailable'), { statusCode: 503 });
        return {
          value: url.includes('/mailFolders/inbox/') ? [withAttachment('NO_LIST')] : [],
          '@odata.deltaLink': `${url.split('?')[0]}?$deltatoken=next`,
        };
      });
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      expect(await survives('NO_LIST')).toBe(false);
      expect(JSON.parse(String((await storedRow())?.delta_link))._retry).toEqual({ inbox: { NO_LIST: 1 } });
    });

    // shared2-7: Graph says hasAttachments is false when a message has only inline attachments, so a
    // file marked inline that the body does not show was never listed.
    it('stores a file marked inline that the body does not show, though Graph says there are no attachments', async () => {
      graphGet.mockImplementation(async (url: string) => {
        if (url.includes('/attachments?')) {
          return {
            value: [
              {
                id: 'PDF',
                name: 'form.pdf',
                contentType: 'application/pdf',
                size: 9_000_000,
                isInline: true,
                contentId: null,
              },
            ],
          };
        }
        return {
          value: url.includes('/mailFolders/inbox/')
            ? [{ ...graphMessage('INLINE_PDF', '<pdf@example.com>'), hasAttachments: false }]
            : [],
          '@odata.deltaLink': 'https://graph/delta-next',
        };
      });
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      expect(
        await db
          .selectFrom('email_attachments')
          .select(['filename', 'is_inline'])
          .where('tenant_id', '=', tenantId)
          .execute(),
      ).toEqual([{ filename: 'form.pdf', is_inline: false }]);
    });

    it('renews the access token when Graph refuses it while listing attachments', async () => {
      let refused = false;
      graphGet.mockImplementation(async (url: string) => {
        if (url.includes('/attachments?')) {
          if (!refused) {
            refused = true;
            throw Object.assign(new Error('expired'), { statusCode: 401 });
          }
          return { value: [] };
        }
        return {
          value: url.includes('/mailFolders/inbox/') ? [withAttachment('AFTER_RENEWAL')] : [],
          '@odata.deltaLink': 'https://graph/delta-next',
        };
      });
      const oauth = await makeOAuthStub(storedDeltaMap());
      const getValidToken = vi.fn().mockResolvedValue('fresh-token');
      await new MsSyncService(db, { ...oauth, getValidToken } as any).syncTenant(tenantId, campaignId, userId);

      expect(getValidToken).toHaveBeenCalledWith(tenantId, campaignId, { forceRefresh: true });
      expect(await survives('AFTER_RENEWAL')).toBe(true);
    });

    it('does not list attachments again for a message already stored', async () => {
      await seedEmail('KNOWN', 1);
      respondForInbox([withAttachment('KNOWN')]); // e.g. it was marked read in Outlook
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      expect(attachmentsListed()).toEqual([]);
    });
  });

  // A folder with more changes than the page cap used to re-read the same pages on every run:
  // the cut-off walk kept the old position.
  describe('the per-folder page cap', () => {
    const nextPage = (n: number) =>
      `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$skiptoken=p${n}`;

    function endlessInbox() {
      let page = 0;
      graphGet.mockImplementation(async (url: string) => {
        if (!url.includes('/mailFolders/inbox/'))
          return { value: [], '@odata.deltaLink': `${url.split('?')[0]}?$deltatoken=x` };
        page++;
        return { value: [], '@odata.nextLink': nextPage(page) };
      });
    }

    it('stores the next page as the folder position, so the next run continues', async () => {
      endlessInbox();
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      const inbox = JSON.parse(String((await storedRow())?.delta_link)).inbox;
      expect(inbox).toBe(nextPage(200));
    });

    it('continues a cut-off first sync with its window, and without the sweep', async () => {
      await seedEmail('RECENT_LOCAL', 1);
      endlessInbox();
      await new MsSyncService(db, (await makeOAuthStub(null)) as any).syncTenant(tenantId, campaignId, userId);

      const stored = String((await storedRow())?.delta_link);
      const inbox: string = JSON.parse(stored).inbox;
      expect(inbox.startsWith('resume-initial:')).toBe(true);
      expect(inbox.endsWith(nextPage(200))).toBe(true);

      // The continuation reads that page, skips mail older than the original window, and does not
      // treat its partial listing as a full one.
      graphApi.mockClear();
      const old = {
        ...graphMessage('TOO_OLD', '<too-old@example.com>'),
        receivedDateTime: new Date(Date.now() - 72 * HOUR_MS).toISOString(),
      };
      graphGet.mockImplementation(async (url: string) => ({
        value: url === nextPage(200) ? [old] : [],
        '@odata.deltaLink': `${url.split('?')[0]}?$deltatoken=done`,
      }));
      await new MsSyncService(db, (await makeOAuthStub(stored)) as any).syncTenant(tenantId, campaignId, userId);

      expect(requestedUrls()).toContain(nextPage(200));
      expect(await survives('TOO_OLD')).toBe(false);
      expect(await isDetached('RECENT_LOCAL')).toBe(false);
      expect(JSON.parse(String((await storedRow())?.delta_link)).inbox).toContain('$deltatoken=done');
    });
  });

  describe('when the connection changes during a run', () => {
    it('stops and keeps a "Re-sync recent mail" request made meanwhile', async () => {
      graphGet.mockImplementation(async (url: string) => {
        if (url.includes('/mailFolders/sentitems/')) {
          await db
            .updateTable('ms_oauth_tokens')
            .set({ delta_link: NEEDS_FULL_SYNC })
            .where('tenant_id', '=', tenantId)
            .execute();
        }
        return { value: [], '@odata.deltaLink': `${url.split('?')[0]}?$deltatoken=next` };
      });
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      expect(savedDeltaLinks).toHaveLength(1); // the Inbox only
      expect((await storedRow())?.delta_link).toBe(NEEDS_FULL_SYNC);
    });

    it('stops when a different account is connected meanwhile, and files none of the old mail', async () => {
      graphGet.mockImplementation(async (url: string) => {
        const sent = url.includes('/mailFolders/sentitems/');
        if (sent) {
          await db
            .updateTable('ms_oauth_tokens')
            .set({ ms_email: 'other@example.com', delta_link: NEEDS_FULL_SYNC })
            .where('tenant_id', '=', tenantId)
            .execute();
        }
        return {
          value: sent ? [graphMessage('OLD_ACCOUNT', '<old-account@example.com>')] : [],
          '@odata.deltaLink': `${url.split('?')[0]}?$deltatoken=next`,
        };
      });
      await new MsSyncService(db, (await makeOAuthStub(storedDeltaMap())) as any).syncTenant(
        tenantId,
        campaignId,
        userId,
      );

      expect(await survives('OLD_ACCOUNT')).toBe(false);
      expect(await storedRow()).toEqual({ delta_link: NEEDS_FULL_SYNC, ms_email: 'other@example.com' });
    });

    it('a second run that overlaps the first stops instead of overwriting its positions', async () => {
      const oauth = await makeOAuthStub(storedDeltaMap());
      const first = await MailboxSyncRun.start(db, 'ms', tenantId, campaignId);
      const second = await MailboxSyncRun.start(db, 'ms', tenantId, campaignId);

      expect(await first?.checkpoint('{"inbox":"first"}')).toBe(true);
      expect(await second?.isCurrent()).toBe(false);
      expect(await second?.checkpoint('{"inbox":"second"}')).toBe(false);
      expect((await storedRow())?.delta_link).toBe('{"inbox":"first"}');
      expect(oauth).toBeTruthy();
    });
  });
});

describe('inReplyToOfGraphMessage', () => {
  it("reads a reply's In-Reply-To from PidTagInReplyToId", () => {
    expect(
      inReplyToOfGraphMessage({
        id: 'm1',
        singleValueExtendedProperties: [{ id: 'String 0x1042', value: '<orig@example.com>' }],
      }),
    ).toBe('<orig@example.com>');
  });

  it('answers null when the message is not a reply or the answer is not what Graph sends', () => {
    expect(inReplyToOfGraphMessage({ id: 'm1' })).toBeNull();
    expect(
      inReplyToOfGraphMessage({ singleValueExtendedProperties: [{ id: 'String 0x1000', value: 'x' }] }),
    ).toBeNull();
    expect(inReplyToOfGraphMessage({ singleValueExtendedProperties: 'nope' })).toBeNull();
    expect(inReplyToOfGraphMessage(null)).toBeNull();
  });
});
