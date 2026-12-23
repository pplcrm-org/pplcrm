import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../../../env';
import { BaseRepository } from '../../../lib/base.repo';
import { StorageService } from '../../../lib/storage.service';
import { hashToken } from '../../../lib/token-hash';
import type { GoogleOAuthService } from '../../google-sync/google-oauth.service';
import type { MsOAuthService } from '../../ms-sync/ms-oauth.service';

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

const { GoogleSyncService } = await import('../../google-sync/google-sync.service');
const { GoogleSyncRouter } = await import('../../google-sync/trpc.router');
const { MsSyncService } = await import('../../ms-sync/ms-sync.service');
const { MsSyncRouter } = await import('../../ms-sync/trpc.router');

const HOUR_MS = 60 * 60 * 1000;
const SESSION = 'disconnect-session';
const MESSAGES = ['m1', 'm2', 'm3', 'm4', 'm5'];
/** The message the sync is fetching at the moment the mailbox is disconnected. */
const HELD = 'm3';

/** Lets a test wait until the sync asks for HELD (`reached`), and decide when it is answered (`open`). */
function createGate() {
  let markReached = (): void => undefined;
  let open = (): void => undefined;
  const reached = new Promise<void>((resolve) => (markReached = resolve));
  const opened = new Promise<void>((resolve) => (open = resolve));
  const pass = async (): Promise<void> => {
    markReached();
    await opened;
  };
  return { reached, open, pass };
}

/** REVIEW12 D2:5 and S4:INBOX-4: a mailbox is disconnected while a sync of it is running. */
describe.each(['google', 'ms'] as const)('disconnecting a %s mailbox during a sync', (provider) => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const credentials = { ...env };
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let gate: ReturnType<typeof createGate>;

  const storedMessages = async (): Promise<string[]> => {
    const rows = await db
      .selectFrom('emails')
      .select('provider_message_id')
      .where('tenant_id', '=', tenantId)
      .orderBy('provider_message_id')
      .execute();
    return rows.map((r) => String(r.provider_message_id));
  };

  function answerGmail(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const parsed = new URL(String(url));
        if (parsed.hostname === 'oauth2.googleapis.com') return Response.json({}); // the revoke call
        if (parsed.pathname.endsWith('/messages')) {
          const inInbox = (parsed.searchParams.get('q') ?? '').startsWith('label:INBOX');
          return Response.json({ messages: inInbox ? MESSAGES.map((id) => ({ id })) : [] });
        }
        const id = parsed.pathname.split('/').pop() ?? '';
        if (id === HELD) await gate.pass();
        return Response.json({
          id,
          labelIds: ['INBOX'],
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: 'sender@example.com' },
              { name: 'Message-ID', value: `<${id}@example.com>` },
            ],
            body: { data: Buffer.from('hello').toString('base64url') },
          },
        });
      }),
    );
  }

  function answerGraph(): void {
    graphGet.mockImplementation(async (url: string) => {
      if (url.includes('/messages/delta')) {
        const value = url.includes('/mailFolders/inbox/')
          ? MESSAGES.map((id) => ({
              id,
              subject: 'Hello',
              from: { emailAddress: { address: 'sender@example.com' } },
              toRecipients: [],
              body: { content: '<p>hello</p>' },
              receivedDateTime: new Date().toISOString(),
              internetMessageId: `<${id}@example.com>`,
              replyTo: [],
            }))
          : [];
        return { value, '@odata.deltaLink': `${url.split('?')[0]}?$deltatoken=next` };
      }
      if (url.includes(`/messages/${HELD}/attachments`)) await gate.pass();
      return { value: [] };
    });
  }

  const sync = async (): Promise<unknown> => {
    const oauth = { getValidToken: async () => 'token', getDeltaLink: async () => null };
    return provider === 'google'
      ? new GoogleSyncService(db, oauth as unknown as GoogleOAuthService).syncTenant(tenantId, campaignId, userId)
      : new MsSyncService(db, oauth as unknown as MsOAuthService).syncTenant(tenantId, campaignId, userId);
  };

  const disconnect = async (removeLocalEmails: boolean): Promise<unknown> => {
    const ctx = { auth: { tenant_id: tenantId, user_id: userId, session_id: SESSION + tenantId } };
    const input = { campaignId, removeLocalEmails };
    return provider === 'google'
      ? GoogleSyncRouter.createCaller(ctx as unknown as Parameters<typeof GoogleSyncRouter.createCaller>[0]).disconnect(
          input,
        )
      : MsSyncRouter.createCaller(ctx as unknown as Parameters<typeof MsSyncRouter.createCaller>[0]).disconnect(input);
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    gate = createGate();
    Object.assign(env, {
      googleClientId: 'test-id',
      googleClientSecret: 'test-secret',
      msClientId: 'test-id',
      msClientSecret: 'test-secret',
    });
    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    answerGmail();
    answerGraph();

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
        role: 'owner',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('sessions')
      .values({
        id: rand(),
        session_id: hashToken(SESSION + tenantId),
        user_id: userId,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + HOUR_MS),
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', ...by })
      .execute();
    const connection = {
      tenant_id: tenantId,
      campaign_id: campaignId,
      user_id: userId,
      access_token: 'enc-access',
      refresh_token: '',
      expires_at: new Date(Date.now() + HOUR_MS),
    };
    if (provider === 'google') {
      await db
        .insertInto('google_oauth_tokens')
        .values({ ...connection, google_email: 'office@example.com' })
        .execute();
    } else {
      await db
        .insertInto('ms_oauth_tokens')
        .values({ ...connection, ms_email: 'office@example.com' })
        .execute();
    }
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Object.assign(env, credentials);
    for (const table of ['email_recipients', 'email_headers', 'email_bodies', 'emails'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('google_oauth_tokens').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('ms_oauth_tokens').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('removes the synced emails when no sync is running (control)', async () => {
    gate.open();
    await sync();
    expect(await storedMessages()).toHaveLength(MESSAGES.length);

    await disconnect(true);

    expect(await storedMessages()).toEqual([]);
  });

  it('with "remove emails", leaves no email behind and none is saved afterwards', async () => {
    const running = sync();
    await gate.reached;

    await disconnect(true);
    gate.open();
    await running;

    expect(await storedMessages()).toEqual([]);
  });

  it('without it, keeps what was synced and saves nothing afterwards', async () => {
    const running = sync();
    await gate.reached;

    await disconnect(false);
    gate.open();
    await running;

    expect(await storedMessages()).toEqual([`${provider}:m1`, `${provider}:m2`]);
  });

  it('with "remove emails", also removes a message saved between the removal and the end of the connection', async () => {
    const running = sync();
    await gate.reached;

    // Withdrawing access at Google can take seconds, and the sync goes on meanwhile.
    const { GoogleOAuthService: Google } = await import('../../google-sync/google-oauth.service');
    const { MsOAuthService: Ms } = await import('../../ms-sync/ms-oauth.service');
    const service: { prototype: { disconnect: (tenant: string, campaign: string) => Promise<void> } } =
      provider === 'google' ? Google : Ms;
    const realDisconnect = service.prototype.disconnect;
    vi.spyOn(service.prototype, 'disconnect').mockImplementation(async function (this: unknown, tenant, campaign) {
      gate.open();
      await running;
      await realDisconnect.call(this, tenant, campaign);
    });
    await disconnect(true);

    expect(await storedMessages()).toEqual([]);
  });

  it('files nothing of the old connection after the mailbox was disconnected and connected again', async () => {
    const running = sync();
    await gate.reached;

    await disconnect(true);
    const again = {
      tenant_id: tenantId,
      campaign_id: campaignId,
      user_id: userId,
      access_token: 'enc-access',
      refresh_token: '',
      expires_at: new Date(Date.now() + HOUR_MS),
    };
    if (provider === 'google') {
      await db
        .insertInto('google_oauth_tokens')
        .values({ ...again, google_email: 'other@example.com' })
        .execute();
    } else {
      await db
        .insertInto('ms_oauth_tokens')
        .values({ ...again, ms_email: 'other@example.com' })
        .execute();
    }
    gate.open();
    await running;

    expect(await storedMessages()).toEqual([]);
  });
});
