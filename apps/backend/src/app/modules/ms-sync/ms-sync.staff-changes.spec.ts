import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { EmailsController } from '../emails/controller';
import { EmailRepo } from '../emails/repositories/email.repo';
import type { MsOAuthService } from './ms-oauth.service';

/** Answers one Graph request by its URL. */
const graphGet = vi.fn();

vi.mock('@microsoft/microsoft-graph-client', () => ({
  Client: {
    init: () => ({
      api: (url: string) => {
        const request = { get: () => graphGet(url), options: () => request, header: () => request };
        return request;
      },
    }),
  },
}));

const { MsSyncService } = await import('./ms-sync.service');

const INBOX = '11';
const SPAM = '4';
const HOUR_MS = 60 * 60 * 1000;
const RESYNC = JSON.stringify({ _needs_full_sync: true });
const FOLDER_NAMES = ['inbox', 'sentitems', 'deleteditems', 'junkemail'] as const;
type FolderName = (typeof FOLDER_NAMES)[number];
/** Which message ids Outlook holds in each folder. An id with an `@` keeps the text before it as its Message-ID. */
type Mailbox = Partial<Record<FolderName, string[]>>;

const deltaLinkOf = (folder: string): string =>
  `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages/delta?$deltatoken=stored`;
const storedPositions = (): Record<string, string> =>
  Object.fromEntries(FOLDER_NAMES.map((name) => [name, deltaLinkOf(name)]));

const graphError = (statusCode: number): Error => Object.assign(new Error(`Graph ${statusCode}`), { statusCode });

/** REVIEW12 S4:INBOX-1 and S4:INBOX-2: an Outlook sync after staff deleted or moved an email in pplCRM only. */
describe('MsSyncService and changes staff made in pplCRM', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const receivedAt = new Date(Math.floor((Date.now() - HOUR_MS) / 1000) * 1000);

  let tenantId: string;
  let userId: string;
  let campaignId: string;

  const message = (id: string) => ({
    id,
    subject: 'Yard sign please',
    from: { emailAddress: { address: 'sender@example.com' } },
    toRecipients: [{ emailAddress: { address: 'office@example.com' } }],
    body: { content: '<p>hello</p>' },
    receivedDateTime: receivedAt.toISOString(),
    internetMessageId: `<${id.split('@')[0]}@example.com>`,
    replyTo: [] as unknown[],
  });

  /** Graph for a mailbox: delta lists `listed` (everything by default), and any message can be read by id. */
  function graphFor(mailbox: Mailbox, listed: Mailbox = mailbox): (url: string) => Promise<unknown> {
    return async (url) => {
      const folder = FOLDER_NAMES.find((name) => url.includes(`/mailFolders/${name}/`));
      if (!folder) return { value: [] }; // the attachment listing
      if (url.includes('/messages/delta')) {
        return { value: (listed[folder] ?? []).map(message), '@odata.deltaLink': deltaLinkOf(folder) };
      }
      const id = decodeURIComponent(/\/messages\/([^?]+)/.exec(url)?.[1] ?? '');
      if (!(mailbox[folder] ?? []).includes(id)) throw graphError(404);
      return message(id);
    };
  }

  /** One sync from the stored position `position`. */
  async function sync(position: string, graph: (url: string) => Promise<unknown>): Promise<void> {
    graphGet.mockReset();
    graphGet.mockImplementation(graph);
    await db
      .updateTable('ms_oauth_tokens')
      .set({ delta_link: position })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .execute();
    const oauth = { getValidToken: async () => 'token', getDeltaLink: async () => position };
    await new MsSyncService(db, oauth as unknown as MsOAuthService).syncTenant(tenantId, campaignId, userId);
  }
  const incremental = (graph: (url: string) => Promise<unknown>) => sync(JSON.stringify(storedPositions()), graph);

  const rows = async () =>
    await db
      .selectFrom('emails')
      .select(['id', 'folder_id', 'detached_at', 'deleted_at', 'status', 'provider_message_id'])
      .where('tenant_id', '=', tenantId)
      .execute();
  const placement = async () =>
    (await rows()).map((r) => ({ folder: String(r.folder_id), hidden: r.detached_at !== null }));

  const onlyId = async (): Promise<string> => {
    const [row] = await rows();
    if (!row) throw new Error('the email was not stored');
    return String(row.id);
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);

    const by = { createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'T' }).execute();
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
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', ...by })
      .execute();
    await db
      .insertInto('ms_oauth_tokens')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        user_id: userId,
        access_token: 'enc-access',
        refresh_token: 'enc-refresh',
        expires_at: new Date(Date.now() + HOUR_MS),
        ms_email: 'office@example.com',
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'email_recipients',
      'email_headers',
      'email_bodies',
      'email_trash',
      'user_activity',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('emails').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('ms_oauth_tokens').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  describe('an email deleted in pplCRM', () => {
    const toTrash = async () => new EmailsController().deleteMany(tenantId, [await onlyId()]);
    const forGood = async () =>
      new EmailsController().deleteMany(tenantId, [await onlyId()], undefined, undefined, { permanent: true });

    it('stays in Trash when Outlook reports a change to its copy (control)', async () => {
      await incremental(graphFor({ inbox: ['MSG'] }));
      await toTrash();

      await incremental(graphFor({ inbox: ['MSG'] }));

      expect((await rows()).filter((r) => r.deleted_at === null)).toEqual([]);
      expect(await rows()).toHaveLength(1);
    });

    it('stays deleted for good when Outlook reports a change to its copy, and when recent mail is re-synced', async () => {
      await incremental(graphFor({ inbox: ['MSG'] }));
      await toTrash();
      await forGood();
      expect(await rows()).toEqual([]);

      // Someone reads or flags the message in Outlook: the delta lists it again under the same id.
      await incremental(graphFor({ inbox: ['MSG'] }));
      expect((await rows()).map((r) => [r.provider_message_id, r.folder_id, r.status])).toEqual([]);

      await sync(RESYNC, graphFor({ inbox: ['MSG'] }));
      expect(await rows()).toEqual([]);
    });

    // Taken for mail that left the mailbox, it would be erased after 90 days.
    it('is left as it is in Trash when recent mail is re-synced after it was archived in Outlook', async () => {
      await incremental(graphFor({ inbox: ['MSG'] }));
      await toTrash();

      await sync(RESYNC, graphFor({}));

      expect((await rows()).map((r) => [r.detached_at, r.deleted_at !== null])).toEqual([[null, true]]);
    });

    it('stays deleted for good when it is moved in Outlook, which gives it a new id', async () => {
      await incremental(graphFor({ inbox: ['MSG'] }));
      await toTrash();
      await forGood();

      await incremental(graphFor({ deleteditems: ['MSG@moved'] }));

      expect((await rows()).map((r) => r.provider_message_id)).toEqual([]);
    });
  });

  describe('an email moved between Inbox and Spam in pplCRM', () => {
    const moveTo = async (folder: string) => new EmailRepo().moveToFolder(tenantId, await onlyId(), folder);

    it('keeps its folder on an ordinary sync that lists it in its Outlook folder (control)', async () => {
      await incremental(graphFor({ junkemail: ['MSG'] }));
      await moveTo(INBOX); // "Not spam"

      await incremental(graphFor({ junkemail: ['MSG'] }));

      expect(await placement()).toEqual([{ folder: INBOX, hidden: false }]);
    });

    it('stays in the Inbox after "Not spam" when recent mail is re-synced', async () => {
      await incremental(graphFor({ junkemail: ['MSG'] }));
      await moveTo(INBOX);

      await sync(RESYNC, graphFor({ junkemail: ['MSG'] }));

      expect(await placement()).toEqual([{ folder: INBOX, hidden: false }]);
    });

    it('stays listed in Spam after "Mark as spam" when recent mail is re-synced', async () => {
      await incremental(graphFor({ inbox: ['MSG'] }));
      await moveTo(SPAM);

      await sync(RESYNC, graphFor({ inbox: ['MSG'] }));

      expect(await placement()).toEqual([{ folder: SPAM, hidden: false }]);
    });

    it('stays in the Inbox when only the Inbox is read again, so the other folders list nothing', async () => {
      await incremental(graphFor({ junkemail: ['MSG'] }));
      await moveTo(INBOX);

      // Outlook no longer accepts the stored position of the Inbox (410), or an earlier run stopped
      // before it saved one. The other three folders only report changes, and there are none.
      const { inbox: _expired, ...others } = storedPositions();
      await sync(JSON.stringify(others), graphFor({ junkemail: ['MSG'] }, {}));

      expect(await placement()).toEqual([{ folder: INBOX, hidden: false }]);
    });

    it('is hidden once it is in none of the synced Outlook folders any more', async () => {
      await incremental(graphFor({ junkemail: ['MSG'] }));
      await moveTo(INBOX);

      await sync(RESYNC, graphFor({}));

      expect(await placement()).toEqual([{ folder: INBOX, hidden: true }]);
    });

    it('is left as it is when Graph cannot say where it is, and the Inbox is read again next time', async () => {
      await incremental(graphFor({ junkemail: ['MSG'] }));
      await moveTo(INBOX);

      const graph = graphFor({ junkemail: ['MSG'] });
      const failing = async (url: string): Promise<unknown> => {
        if (url.includes('/mailFolders/junkemail/')) throw graphError(503);
        return graph(url);
      };
      await expect(sync(RESYNC, failing)).rejects.toThrow('Graph 503');

      expect(await placement()).toEqual([{ folder: INBOX, hidden: false }]);
      const row = await db
        .selectFrom('ms_oauth_tokens')
        .select('delta_link')
        .where('tenant_id', '=', tenantId)
        .executeTakeFirstOrThrow();
      expect(row.delta_link).toBe(RESYNC);
    });

    it('is hidden when Outlook refuses its id, as for mail of the account connected before', async () => {
      await incremental(graphFor({ inbox: ['MSG'] }));

      const graph = graphFor({});
      const refusing = async (url: string): Promise<unknown> => {
        if (url.includes('/messages/MSG')) throw graphError(400);
        return graph(url);
      };
      await sync(RESYNC, refusing);

      expect(await placement()).toEqual([{ folder: INBOX, hidden: true }]);
    });
  });
});
