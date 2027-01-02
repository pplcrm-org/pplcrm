import type { Kysely, Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { useTestTransaction } from '../../../lib/test-utils/db-test-isolation';
import { GoogleOAuthService } from '../../google-sync/google-oauth.service';
import { MsOAuthService } from '../../ms-sync/ms-oauth.service';
import { PENDING_MAILBOX_TTL_MS, holdPendingMailbox } from './pending-mailbox';

/**
 * Everyone with access to the inbox reads a connected mailbox. So a sign-in must sync nothing until
 * the person who signed in has confirmed the address, and nobody else may confirm or even see it.
 */
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

/** The services open their own transaction, which Kysely forbids on a transaction: run it on the same one. */
function dbOn(trx: Transaction<Models>): Kysely<Models> {
  return new Proxy(trx, {
    get: (target, name): unknown => {
      if (name === 'transaction') {
        return () => ({ execute: (run: (inner: Transaction<Models>) => Promise<unknown>) => run(trx) });
      }
      const value: unknown = Reflect.get(target, name);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as unknown as Kysely<Models>;
}

const PROVIDERS = [
  {
    provider: 'google',
    table: 'google_oauth_tokens',
    address: 'google_email',
    service: (db: Kysely<Models>) => new GoogleOAuthService(db, { clientId: 'x', clientSecret: 'x', redirectUri: 'x' }),
  },
  {
    provider: 'ms',
    table: 'ms_oauth_tokens',
    address: 'ms_email',
    service: (db: Kysely<Models>) =>
      new MsOAuthService(db, { clientId: 'x', clientSecret: 'x', redirectUri: 'x', tenantId: 'x' }),
  },
] as const;

describe.each(PROVIDERS)('a $provider mailbox that waits to be confirmed', ({ provider, table, address, service }) => {
  const ctx = useTestTransaction();
  const fetchMock = vi.fn();
  let tenantId: string;
  let campaignId: string;
  let userId: string;

  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = () => ctx.trx as any;
  const svc = () => service(dbOn(ctx.trx));

  async function addUser(tenant: string): Promise<string> {
    const id = rand();
    const row = { id, tenant_id: tenant, createdby_id: id, updatedby_id: id };
    await db()
      .insertInto('authusers')
      .values({ ...row, email: `u${id}@example.com`, password: 'x', first_name: 'S', role: 'owner' })
      .execute();
    return id;
  }

  async function addCampaign(tenant: string, user: string): Promise<string> {
    const id = rand();
    await db()
      .insertInto('campaigns')
      .values({ id, tenant_id: tenant, admin_id: user, createdby_id: user, updatedby_id: user, name: `C ${id}` })
      .execute();
    return id;
  }

  async function addWorkspace(): Promise<{ tenantId: string; userId: string; campaignId: string }> {
    const id = rand();
    await db().insertInto('tenants').values({ id, name: 'Mailboxes' }).execute();
    const user = await addUser(id);
    return { tenantId: id, userId: user, campaignId: await addCampaign(id, user) };
  }

  const hold = (email: string | null) =>
    holdPendingMailbox(
      dbOn(ctx.trx),
      { tenantId, campaignId, userId, provider },
      { email, access_token: 'a', refresh_token: 'r', token_expires_at: new Date(Date.now() + 1000) },
    );

  /** The id of the sign-in on screen; fails the test when there is none. */
  async function pendingId(): Promise<string> {
    const pending = await svc().getPending(tenantId, campaignId, userId);
    if (!pending) throw new Error('Expected a mailbox that waits to be confirmed.');
    return pending.id;
  }

  const connections = () => db().selectFrom(table).selectAll().where('tenant_id', '=', tenantId).execute();
  const jobs = () => db().selectFrom('background_jobs').select('id').where('tenant_id', '=', tenantId).execute();

  beforeEach(async () => {
    ({ tenantId, userId, campaignId } = await addWorkspace());
    fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is not connected and syncs nothing until it is confirmed, then does both once', async () => {
    await hold('casework@example.com');
    expect(await connections()).toHaveLength(0);
    expect(await jobs()).toHaveLength(0);

    const id = await pendingId();
    await svc().confirmPending(tenantId, campaignId, userId, id);
    expect(await connections()).toMatchObject([
      { [address]: 'casework@example.com', access_token: 'a', refresh_token: 'r', synced_at: null },
    ]);
    expect(await jobs()).toHaveLength(1);
    expect(await svc().getPending(tenantId, campaignId, userId)).toBeNull();

    await expect(svc().confirmPending(tenantId, campaignId, userId, id)).rejects.toThrow(/expired or was replaced/);
    expect(await jobs()).toHaveLength(1);
  });

  it('says whether the address is the own login of the person, whatever the letter case', async () => {
    await hold(`U${userId}@Example.com`);
    expect(await svc().getPending(tenantId, campaignId, userId)).toMatchObject({ isOwnLogin: true });
    await hold('casework@example.com');
    expect(await svc().getPending(tenantId, campaignId, userId)).toMatchObject({ isOwnLogin: false });
    await hold(null);
    expect(await svc().getPending(tenantId, campaignId, userId)).toMatchObject({ email: null, isOwnLogin: false });
  });

  it('cannot be seen, confirmed or cancelled by a colleague, another campaign or another workspace', async () => {
    await hold('personal@example.com');
    const id = await pendingId();
    const other = await addWorkspace();
    const strangers: [string, string, string][] = [
      [tenantId, campaignId, await addUser(tenantId)],
      [tenantId, await addCampaign(tenantId, userId), userId],
      [other.tenantId, other.campaignId, other.userId],
      [other.tenantId, campaignId, userId],
    ];
    for (const who of strangers) {
      expect(await svc().getPending(...who)).toBeNull();
      await expect(svc().confirmPending(...who, id)).rejects.toThrow(/expired or was replaced/);
      await svc().cancelPending(...who, id);
    }
    expect(await pendingId()).toBe(id);
    expect(await connections()).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a page that shows an earlier sign-in cannot confirm a newer one', async () => {
    await hold('casework@example.com');
    const earlier = await pendingId();
    await hold('personal@example.com');
    await expect(svc().confirmPending(tenantId, campaignId, userId, earlier)).rejects.toThrow(/replaced/);
    expect(await connections()).toHaveLength(0);
    expect(await svc().getPending(tenantId, campaignId, userId)).toMatchObject({ email: 'personal@example.com' });
  });

  it('can be confirmed for an hour and not after it', async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start - PENDING_MAILBOX_TTL_MS + 60_000);
    await hold('casework@example.com');
    clock.mockRestore();
    expect(await pendingId()).toBeTruthy();

    const late = vi.spyOn(Date, 'now').mockReturnValue(start - PENDING_MAILBOX_TTL_MS - 1000);
    await hold('casework@example.com');
    late.mockRestore();
    expect(await svc().getPending(tenantId, campaignId, userId)).toBeNull();
    const row = await db().selectFrom('pending_mailbox_connections').select('id').where('tenant_id', '=', tenantId);
    const { id } = await row.executeTakeFirstOrThrow();
    await expect(svc().confirmPending(tenantId, campaignId, userId, String(id))).rejects.toThrow(/expired/);
    expect(await connections()).toHaveLength(0);
  });

  it('cancelling keeps the mailbox that is connected now', async () => {
    await hold('casework@example.com');
    await svc().confirmPending(tenantId, campaignId, userId, await pendingId());
    await hold('personal@example.com');
    await svc().cancelPending(tenantId, campaignId, userId, await pendingId());
    expect(await svc().getPending(tenantId, campaignId, userId)).toBeNull();
    expect(await connections()).toMatchObject([{ [address]: 'casework@example.com' }]);
    // Google is asked to withdraw the access just given; Microsoft has no such request.
    expect(fetchMock).toHaveBeenCalledTimes(provider === 'google' ? 1 : 0);
  });

  it('cancelling does not withdraw access that a connection of another campaign uses', async () => {
    await hold('casework@example.com');
    await svc().confirmPending(tenantId, campaignId, userId, await pendingId());
    campaignId = await addCampaign(tenantId, userId);
    await hold('casework@example.com');
    await svc().cancelPending(tenantId, campaignId, userId, await pendingId());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
