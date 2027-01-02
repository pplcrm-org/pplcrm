import { ConfidentialClientApplication, InteractionRequiredAuthError, ServerError } from '@azure/msal-node';
import type { Kysely, Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';

// OAUTH_TOKEN_ENC_KEY is unset in the test environment, which makes the real
// encryptSecret() an identity function -- "the token is not stored in plaintext"
// would then be unfalsifiable. This reversible stand-in proves the service sends
// both tokens through the encryption boundary on write and back through
// decryption on read. The real AES-GCM code is covered by
// apps/backend/src/app/lib/secret-crypto.spec.ts.
vi.mock('../../lib/secret-crypto', () => ({
  encryptSecret: (plaintext: string): string => (plaintext ? `enc-test(${plaintext})` : plaintext),
  decryptSecret: (stored: string): string =>
    stored.startsWith('enc-test(') && stored.endsWith(')') ? stored.slice('enc-test('.length, -1) : stored,
}));

const captureMessage = vi.hoisted(() => vi.fn());
vi.mock('@sentry/node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/node')>()),
  captureMessage,
}));

import { MsOAuthService, NEEDS_FULL_SYNC } from './ms-oauth.service';

const ENC = (plaintext: string): string => `enc-test(${plaintext})`;

/** Kysely's ControlledTransaction savepoint API, narrowed to what this spec drives. */
interface SavepointCapable {
  savepoint(name: string): { execute(): Promise<SavepointTransaction> };
}
interface SavepointTransaction extends Transaction<Models> {
  releaseSavepoint(name: string): { execute(): Promise<unknown> };
  rollbackToSavepoint(name: string): { execute(): Promise<unknown> };
}

const SAVEPOINT = 'ms_oauth_spec';
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/**
 * MsOAuthService.handleCallback calls `db.transaction()`, which Kysely forbids on a
 * Transaction object -- so the rolled-back spec transaction cannot simply be handed
 * to the service. This wrapper gives the service a db-shaped object whose
 * `transaction()` opens a real savepoint inside the spec transaction, preserving
 * commit/rollback semantics.
 */
function dbOnTransaction(
  trx: Transaction<Models>,
  overrideTrx?: (inner: Transaction<Models>) => Transaction<Models>,
): { db: Kysely<Models>; transactionCount: () => number } {
  let transactions = 0;

  const wrapper = {
    deleteFrom: (table: unknown) => (trx as unknown as Record<string, (t: unknown) => unknown>)['deleteFrom'](table),
    insertInto: (table: unknown) => (trx as unknown as Record<string, (t: unknown) => unknown>)['insertInto'](table),
    selectFrom: (table: unknown) => (trx as unknown as Record<string, (t: unknown) => unknown>)['selectFrom'](table),
    transaction: () => ({
      execute: async <T>(callback: (inner: Transaction<Models>) => Promise<T>): Promise<T> => {
        transactions += 1;
        const sp = await (trx as unknown as SavepointCapable).savepoint(SAVEPOINT).execute();
        try {
          const result = await callback(overrideTrx ? overrideTrx(sp) : sp);
          await sp.releaseSavepoint(SAVEPOINT).execute();
          return result;
        } catch (err) {
          await sp.rollbackToSavepoint(SAVEPOINT).execute();
          throw err;
        }
      },
    }),
    updateTable: (table: unknown) => (trx as unknown as Record<string, (t: unknown) => unknown>)['updateTable'](table),
  };

  return { db: wrapper as unknown as Kysely<Models>, transactionCount: () => transactions };
}

/** The Microsoft account every MSAL response in this spec is for, unless a test says otherwise. */
const MAILBOX = { homeAccountId: 'uid-mailbox.tid-mailbox', username: 'mailbox@example.com' };

/**
 * Serialized MSAL token cache shape the service reads the refresh token out of. The service
 * selects the entry by `home_account_id`, so the entry carries the id of the account it is for.
 */
function msalCache(refreshTokenSecret: string | null, homeAccountId: string): string {
  if (refreshTokenSecret === null) return JSON.stringify({ RefreshToken: {} });
  return JSON.stringify({
    RefreshToken: {
      'entry-key': { credential_type: 'RefreshToken', home_account_id: homeAccountId, secret: refreshTokenSecret },
    },
  });
}

function stubTokenCache(refreshTokenSecret: string | null, homeAccountId: string = MAILBOX.homeAccountId): void {
  vi.spyOn(ConfidentialClientApplication.prototype, 'getTokenCache').mockReturnValue({
    serialize: (): string => msalCache(refreshTokenSecret, homeAccountId),
  } as unknown as ReturnType<ConfidentialClientApplication['getTokenCache']>);
}

/** Sign in and confirm the mailbox, as a person does who connects one for the first time. */
async function connect(
  service: MsOAuthService,
  userId: string,
  tenantId: string,
  campaignId: string,
  code = 'auth-code',
): Promise<void> {
  expect(await service.handleCallback(code, userId, tenantId, campaignId)).toBe('pending');
  const pending = await service.getPending(tenantId, campaignId, userId);
  await service.confirmPending(tenantId, campaignId, userId, pending?.id ?? '0');
}

describe('MsOAuthService (integration)', () => {
  const ctx = useTestTransaction();

  let tenantId: string;
  let userId: string;
  let campaignId: string;

  const CONFIG = {
    clientId: '11111111-2222-3333-4444-555555555555',
    clientSecret: 'test-client-secret',
    redirectUri: 'https://api.example.test/auth/ms/callback',
    tenantId: 'common',
  };

  async function seedTenant(): Promise<{ campaignId: string; tenantId: string; userId: string }> {
    const t = rand();
    const u = rand();
    const c = rand();

    await ctx.trx
      .insertInto('tenants')
      .values({ id: t, name: `Tenant ${t}` })
      .execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        createdby_id: u,
        email: `user-${u}@example.com`,
        first_name: 'Test',
        id: u,
        last_name: 'User',
        password: 'not-a-real-hash',
        tenant_id: t,
        updatedby_id: u,
        verified: true,
      })
      .execute();
    await ctx.trx
      .insertInto('campaigns')
      .values({ admin_id: u, createdby_id: u, id: c, name: `Campaign ${c}`, tenant_id: t, updatedby_id: u })
      .execute();

    return { campaignId: c, tenantId: t, userId: u };
  }

  async function seedTokenRow(args: {
    accessToken: string;
    campaignId: string;
    expiresAt: Date;
    msEmail?: string;
    refreshToken: string;
    tenantId: string;
    userId: string;
  }): Promise<void> {
    await ctx.trx
      .insertInto('ms_oauth_tokens')
      .values({
        access_token: ENC(args.accessToken),
        campaign_id: args.campaignId,
        delta_link: NEEDS_FULL_SYNC,
        expires_at: args.expiresAt,
        ms_email: args.msEmail ?? 'existing@example.com',
        refresh_token: ENC(args.refreshToken),
        tenant_id: args.tenantId,
        user_id: args.userId,
      })
      .execute();
  }

  async function readTokenRow(t: string, c: string) {
    return ctx.trx
      .selectFrom('ms_oauth_tokens')
      .selectAll()
      .where('tenant_id', '=', t)
      .where('campaign_id', '=', c)
      .executeTakeFirst();
  }

  async function readSyncJobs(t: string) {
    return ctx.trx.selectFrom('background_jobs').selectAll().where('tenant_id', '=', t).execute();
  }

  beforeEach(async () => {
    const seeded = await seedTenant();
    tenantId = seeded.tenantId;
    userId = seeded.userId;
    campaignId = seeded.campaignId;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    captureMessage.mockReset();
  });

  describe('handleCallback', () => {
    it('stores both tokens encrypted and enqueues the initial sync job in one transaction', async () => {
      const expiresOn = new Date(Date.now() + 3600_000);
      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue({
        accessToken: 'ms-access-1',
        account: MAILBOX,
        expiresOn,
      } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByCode']>>);
      stubTokenCache('ms-refresh-1');

      const { db, transactionCount } = dbOnTransaction(ctx.trx);
      const service = new MsOAuthService(db, CONFIG);

      await connect(service, userId, tenantId, campaignId);

      const row = await readTokenRow(tenantId, campaignId);
      expect(row).toBeDefined();
      expect(row?.access_token).not.toBe('ms-access-1');
      expect(row?.refresh_token).not.toBe('ms-refresh-1');
      expect(row?.access_token).toBe(ENC('ms-access-1'));
      expect(row?.refresh_token).toBe(ENC('ms-refresh-1'));
      expect(row?.ms_email).toBe('mailbox@example.com');
      expect(row?.delta_link).toBe(NEEDS_FULL_SYNC);
      expect(row?.synced_at).toBeNull();

      const jobs = await readSyncJobs(tenantId);
      expect(jobs).toHaveLength(1);
      // background_jobs.payload is jsonb, so the driver hands it back already parsed.
      const payload: unknown = typeof jobs[0].payload === 'string' ? JSON.parse(jobs[0].payload) : jobs[0].payload;
      expect(payload).toMatchObject({ campaignId, requestedBy: userId, tenantId, type: 'ms_sync' });
      expect(jobs[0].status).toBe('pending');

      expect(transactionCount()).toBe(2);
    });

    it('refuses a reconnection and leaves the stored row unchanged when the MSAL cache has no refresh token', async () => {
      await seedTokenRow({
        accessToken: 'old-access',
        campaignId,
        expiresAt: new Date(Date.now() + 3600_000),
        refreshToken: 'long-lived-refresh',
        tenantId,
        userId,
      });

      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue({
        accessToken: 'ms-access-2',
        account: MAILBOX,
        expiresOn: new Date(Date.now() + 3600_000),
      } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByCode']>>);
      stubTokenCache(null);

      const { db } = dbOnTransaction(ctx.trx);
      const service = new MsOAuthService(db, CONFIG);

      // The stored refresh token may belong to a different Microsoft account than the one that
      // just signed in, so it is not paired with the new account's access token and address.
      await expect(service.handleCallback('auth-code', userId, tenantId, campaignId)).rejects.toThrow(
        /Consent required to obtain refresh token/i,
      );

      const row = await readTokenRow(tenantId, campaignId);
      expect(row?.access_token).toBe(ENC('old-access'));
      expect(row?.refresh_token).toBe(ENC('long-lived-refresh'));
      expect(row?.ms_email).toBe('existing@example.com');
      expect(await readSyncJobs(tenantId)).toHaveLength(0);
    });

    it('refuses a first connection when the MSAL cache has no refresh token', async () => {
      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue({
        accessToken: 'ms-access-4',
        account: MAILBOX,
        expiresOn: new Date(Date.now() + 3600_000),
      } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByCode']>>);
      stubTokenCache(null);

      const { db } = dbOnTransaction(ctx.trx);
      const service = new MsOAuthService(db, CONFIG);

      await expect(service.handleCallback('auth-code', userId, tenantId, campaignId)).rejects.toThrow(
        /Consent required to obtain refresh token/i,
      );
      expect(await readTokenRow(tenantId, campaignId)).toBeUndefined();
      expect(await readSyncJobs(tenantId)).toHaveLength(0);
    });

    it('writes nothing when Microsoft returns no access token', async () => {
      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue({
        accessToken: '',
        account: null,
      } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByCode']>>);
      stubTokenCache('ms-refresh-x');

      const { db } = dbOnTransaction(ctx.trx);
      const service = new MsOAuthService(db, CONFIG);

      await expect(service.handleCallback('auth-code', userId, tenantId, campaignId)).rejects.toThrow(
        /Failed to acquire token from Microsoft/i,
      );
      expect(await readTokenRow(tenantId, campaignId)).toBeUndefined();
      expect(await readSyncJobs(tenantId)).toHaveLength(0);
    });

    it('rolls the token upsert back when the sync-job enqueue fails', async () => {
      // A reconnect: the address the campaign already has is stored without asking.
      await seedTokenRow({
        accessToken: 'old-access',
        campaignId,
        expiresAt: new Date(Date.now() + 3600_000),
        msEmail: 'mailbox@example.com',
        refreshToken: 'old-refresh',
        tenantId,
        userId,
      });
      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue({
        accessToken: 'ms-access-3',
        account: MAILBOX,
        expiresOn: new Date(Date.now() + 3600_000),
      } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByCode']>>);
      stubTokenCache('ms-refresh-3');

      const { db } = dbOnTransaction(ctx.trx, (inner) => {
        const failing = {
          insertInto: (table: string) =>
            table === 'background_jobs'
              ? { values: () => ({ execute: () => Promise.reject(new Error('job insert failed')) }) }
              : (inner as unknown as Record<string, (t: string) => unknown>)['insertInto'](table),
        };
        return failing as unknown as Transaction<Models>;
      });
      const service = new MsOAuthService(db, CONFIG);

      await expect(service.handleCallback('auth-code', userId, tenantId, campaignId)).rejects.toThrow(
        /job insert failed/,
      );
      expect((await readTokenRow(tenantId, campaignId))?.access_token).toBe(ENC('old-access'));
    });
  });

  describe('getValidToken', () => {
    it('returns the decrypted stored token without contacting Microsoft when it is not near expiry', async () => {
      await seedTokenRow({
        accessToken: 'cached-access',
        campaignId,
        expiresAt: new Date(Date.now() + 5 * 60_000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      const refresh = vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByRefreshToken');
      const service = new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);

      expect(await service.getValidToken(tenantId, campaignId)).toBe('cached-access');
      expect(refresh).not.toHaveBeenCalled();
    });

    it('refreshes inside the one-minute early-refresh margin and persists the new tokens encrypted', async () => {
      // 30s of life left: still valid to Microsoft, but inside the 60s margin.
      await seedTokenRow({
        accessToken: 'stale-access',
        campaignId,
        expiresAt: new Date(Date.now() + 30_000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      const refresh = vi
        .spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByRefreshToken')
        .mockResolvedValue({
          accessToken: 'fresh-access',
          account: MAILBOX,
          expiresOn: new Date(Date.now() + 3600_000),
        } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByRefreshToken']>>);
      stubTokenCache('rotated-refresh');

      const service = new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      expect(await service.getValidToken(tenantId, campaignId)).toBe('fresh-access');

      // The refresh request used the decrypted token, not the stored ciphertext.
      expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ refreshToken: 'stored-refresh' }));

      const row = await readTokenRow(tenantId, campaignId);
      expect(row?.access_token).toBe(ENC('fresh-access'));
      expect(row?.refresh_token).toBe(ENC('rotated-refresh'));
      expect(new Date(row?.expires_at ?? 0).getTime()).toBeGreaterThan(Date.now() + 60_000);
    });

    it('keeps the stored refresh token when the refreshed MSAL cache has none', async () => {
      await seedTokenRow({
        accessToken: 'stale-access',
        campaignId,
        expiresAt: new Date(Date.now() - 1000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByRefreshToken').mockResolvedValue({
        accessToken: 'fresh-access',
        account: MAILBOX,
        expiresOn: new Date(Date.now() + 3600_000),
      } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByRefreshToken']>>);
      stubTokenCache(null);

      const service = new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      await service.getValidToken(tenantId, campaignId);

      const row = await readTokenRow(tenantId, campaignId);
      expect(row?.refresh_token).toBe(ENC('stored-refresh'));
    });

    it('keeps the stored refresh token when the refresh response names no account', async () => {
      await seedTokenRow({
        accessToken: 'stale-access',
        campaignId,
        expiresAt: new Date(Date.now() - 1000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      // No `account` on the response: the service cannot tell whose entry the cache holds.
      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByRefreshToken').mockResolvedValue({
        accessToken: 'fresh-access',
        account: null,
        expiresOn: new Date(Date.now() + 3600_000),
      } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByRefreshToken']>>);
      stubTokenCache('refresh-of-unknown-owner');

      const service = new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      expect(await service.getValidToken(tenantId, campaignId)).toBe('fresh-access');

      const row = await readTokenRow(tenantId, campaignId);
      expect(row?.access_token).toBe(ENC('fresh-access'));
      expect(row?.refresh_token).toBe(ENC('stored-refresh'));
    });

    // inbox-edge-9: the refresh used to be stored by tenant and campaign alone, so one that was
    // running during a reconnect wrote the old account's tokens under the new account's address.
    describe('when the row changes while the refresh is running', () => {
      const expired = () =>
        seedTokenRow({
          accessToken: 'stale-access',
          campaignId,
          expiresAt: new Date(Date.now() - 1000),
          refreshToken: 'stored-refresh',
          tenantId,
          userId,
        });
      const service = () => new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      /** Microsoft answers each refresh with new tokens, after `meanwhile` has run. */
      function stubRefresh(meanwhile: (call: number) => Promise<unknown>) {
        let calls = 0;
        stubTokenCache('rotated-refresh');
        return vi
          .spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByRefreshToken')
          .mockImplementation(async () => {
            const call = ++calls;
            await meanwhile(call);
            return {
              accessToken: `access-${call}`,
              account: MAILBOX,
              expiresOn: new Date(Date.now() + 3600_000),
            } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByRefreshToken']>>;
          });
      }

      it('keeps and uses the tokens of the account connected meanwhile', async () => {
        await expired();
        stubRefresh(() =>
          ctx.trx
            .updateTable('ms_oauth_tokens')
            .set({
              access_token: ENC('b-access'),
              refresh_token: ENC('b-refresh'),
              ms_email: 'b@example.com',
              expires_at: new Date(Date.now() + 3600_000),
            })
            .where('tenant_id', '=', tenantId)
            .execute(),
        );

        expect(await service().getValidToken(tenantId, campaignId)).toBe('b-access');
        expect(await readTokenRow(tenantId, campaignId)).toMatchObject({
          access_token: ENC('b-access'),
          refresh_token: ENC('b-refresh'),
          ms_email: 'b@example.com',
        });
      });

      it('refreshes at most once more', async () => {
        await expired();
        const refresh = stubRefresh((call) =>
          ctx.trx
            .updateTable('ms_oauth_tokens')
            .set({ refresh_token: ENC(`changed-${call}`) })
            .where('tenant_id', '=', tenantId)
            .execute(),
        );
        await expect(service().getValidToken(tenantId, campaignId)).rejects.toThrow(/try again/i);
        expect(refresh).toHaveBeenCalledTimes(2);
      });

      it('lets two refreshes of the same account at once both succeed', async () => {
        await expired();
        let release: () => void = () => undefined;
        const both = new Promise<void>((resolve) => (release = resolve));
        stubRefresh((call) => {
          if (call === 2) release();
          return both;
        });

        const tokens = await Promise.all([
          service().getValidToken(tenantId, campaignId),
          service().getValidToken(tenantId, campaignId),
        ]);
        const stored = (await readTokenRow(tenantId, campaignId))?.access_token;
        expect(tokens.map(ENC)).toEqual([stored, stored]);
      });

      it('says nothing is connected when the mailbox was disconnected meanwhile', async () => {
        await expired();
        stubRefresh(() => ctx.trx.deleteFrom('ms_oauth_tokens').where('tenant_id', '=', tenantId).execute());
        await expect(service().getValidToken(tenantId, campaignId)).rejects.toThrow(
          /No Microsoft account is connected/i,
        );
      });
    });

    it('throws when the campaign has no connected mailbox', async () => {
      const service = new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow(/No Microsoft account is connected/i);
    });
  });

  describe('a mailbox whose permission is gone', () => {
    async function refusedWith(error: Error): Promise<MsOAuthService> {
      await seedTokenRow({
        accessToken: 'stale-access',
        campaignId,
        expiresAt: new Date(Date.now() - 1000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByRefreshToken').mockRejectedValue(error);
      return new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
    }

    it.each([
      ['interaction_required', new InteractionRequiredAuthError('interaction_required', 'c', 'AADSTS50076')],
      ['consent_required', new InteractionRequiredAuthError('invalid_grant', 'c', 'AADSTS65001', 'consent_required')],
      ['invalid_grant', new ServerError('invalid_grant', 'c', 'AADSTS700082', undefined, '700082', 400)],
    ])('is recorded as needing reconnection and reported once after %s', async (_name, error) => {
      const service = await refusedWith(error);
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow(/reconnect/i);
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow(/reconnect/i);
      expect((await service.getConnectionStatus(tenantId, campaignId)).needsReconnect).toBe(true);
      expect(captureMessage).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['an expired client secret', new ServerError('invalid_client', 'c', 'AADSTS7000222', undefined, '7000222', 401)],
      ['a service outage', new ServerError('temporarily_unavailable', 'c', 'AADSTS90033', undefined, '90033', 503)],
      ['a 5xx answer', new ServerError('invalid_grant', 'c', 'unavailable', undefined, undefined, 500)],
      ['too many repeated requests', new ServerError('invalid_grant', 'c', 'AADSTS50196', undefined, '50196', 400)],
      ['a network failure', new Error('network_error')],
    ])('is not assumed after %s', async (_name, error) => {
      const service = await refusedWith(error);
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow();
      expect((await service.getConnectionStatus(tenantId, campaignId)).needsReconnect).toBe(false);
      expect(captureMessage).not.toHaveBeenCalled();
    });
  });

  describe('disconnect', () => {
    it('deletes only the calling tenant and campaign row', async () => {
      const other = await seedTenant();
      const secondCampaignId = rand();
      await ctx.trx
        .insertInto('campaigns')
        .values({
          admin_id: userId,
          createdby_id: userId,
          id: secondCampaignId,
          name: 'Second campaign',
          tenant_id: tenantId,
          updatedby_id: userId,
        })
        .execute();

      const base = { accessToken: 'a', expiresAt: new Date(Date.now() + 3600_000), refreshToken: 'r' };
      await seedTokenRow({ ...base, campaignId, tenantId, userId });
      await seedTokenRow({ ...base, campaignId: secondCampaignId, tenantId, userId });
      await seedTokenRow({ ...base, campaignId: other.campaignId, tenantId: other.tenantId, userId: other.userId });

      const service = new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      await service.disconnect(tenantId, campaignId);

      expect(await readTokenRow(tenantId, campaignId)).toBeUndefined();
      expect(await readTokenRow(tenantId, secondCampaignId)).toBeDefined();
      expect(await readTokenRow(other.tenantId, other.campaignId)).toBeDefined();
    });
  });
});
