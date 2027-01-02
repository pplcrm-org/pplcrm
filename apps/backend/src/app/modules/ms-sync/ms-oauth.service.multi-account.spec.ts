import { ConfidentialClientApplication } from '@azure/msal-node';
import type { Kysely, Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';

// Reversible stand-in for the token encryption (the real one is an identity function in tests).
vi.mock('../../lib/secret-crypto', () => ({
  encryptSecret: (plaintext: string): string => (plaintext ? `enc-test(${plaintext})` : plaintext),
  decryptSecret: (stored: string): string =>
    stored.startsWith('enc-test(') && stored.endsWith(')') ? stored.slice('enc-test('.length, -1) : stored,
}));

import { extractRefreshTokenSecret, MsOAuthService, NEEDS_FULL_SYNC } from './ms-oauth.service';

const ENC = (plaintext: string): string => `enc-test(${plaintext})`;

interface SavepointCapable {
  savepoint(name: string): { execute(): Promise<SavepointTransaction> };
}
interface SavepointTransaction extends Transaction<Models> {
  releaseSavepoint(name: string): { execute(): Promise<unknown> };
  rollbackToSavepoint(name: string): { execute(): Promise<unknown> };
}

const SAVEPOINT = 'ms_oauth_multi_spec';
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/** handleCallback calls db.transaction(), which Kysely forbids on a Transaction; wrap it in a savepoint. */
function dbOnTransaction(trx: Transaction<Models>): Kysely<Models> {
  const call = (method: string, table: unknown): unknown =>
    (trx as unknown as Record<string, (t: unknown) => unknown>)[method](table);
  const wrapper = {
    deleteFrom: (table: unknown) => call('deleteFrom', table),
    insertInto: (table: unknown) => call('insertInto', table),
    selectFrom: (table: unknown) => call('selectFrom', table),
    updateTable: (table: unknown) => call('updateTable', table),
    transaction: () => ({
      execute: async <T>(callback: (inner: Transaction<Models>) => Promise<T>): Promise<T> => {
        const sp = await (trx as unknown as SavepointCapable).savepoint(SAVEPOINT).execute();
        try {
          const result = await callback(sp);
          await sp.releaseSavepoint(SAVEPOINT).execute();
          return result;
        } catch (err) {
          await sp.rollbackToSavepoint(SAVEPOINT).execute();
          throw err;
        }
      },
    }),
  };
  return wrapper as unknown as Kysely<Models>;
}

interface CachedAccount {
  homeAccountId: string;
  username: string;
  refreshToken: string;
}

const CONFIG = {
  clientId: '11111111-2222-3333-4444-555555555555',
  clientSecret: 'test-client-secret',
  redirectUri: 'https://api.example.test/auth/ms/callback',
  tenantId: 'common',
};

const ACCOUNT_A: CachedAccount = {
  homeAccountId: 'uid-a.tid-1',
  username: 'first-tenant@example.com',
  refreshToken: 'refresh-of-account-A',
};
const ACCOUNT_B: CachedAccount = {
  homeAccountId: 'uid-b.tid-2',
  username: 'second-tenant@example.com',
  refreshToken: 'refresh-of-account-B',
};

/**
 * A serialized MSAL cache with one RefreshToken entry per account, in the order given. The key and
 * field names are the ones `@azure/msal-node` 7.2.4 writes (Serializer.serializeRefreshTokens).
 */
function serializedCache(accounts: CachedAccount[]): string {
  const refreshTokens: Record<string, unknown> = {};
  for (const a of accounts) {
    refreshTokens[`${a.homeAccountId}-login.microsoftonline.com-refreshtoken-${CONFIG.clientId}--`] = {
      client_id: CONFIG.clientId,
      credential_type: 'RefreshToken',
      environment: 'login.microsoftonline.com',
      home_account_id: a.homeAccountId,
      secret: a.refreshToken,
    };
  }
  return JSON.stringify({ AccessToken: {}, Account: {}, AppMetadata: {}, IdToken: {}, RefreshToken: refreshTokens });
}

function stubCache(accounts: CachedAccount[]): void {
  vi.spyOn(ConfidentialClientApplication.prototype, 'getTokenCache').mockReturnValue({
    serialize: (): string => serializedCache(accounts),
  } as unknown as ReturnType<ConfidentialClientApplication['getTokenCache']>);
}

function authResult(account: CachedAccount, accessToken: string): unknown {
  return {
    accessToken,
    account: { homeAccountId: account.homeAccountId, username: account.username },
    expiresOn: new Date(Date.now() + 3600_000),
  };
}

function stubAuthenticatedAccount(account: CachedAccount, accessToken: string): void {
  vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue(
    authResult(account, accessToken) as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByCode']>>,
  );
}

describe('extractRefreshTokenSecret — selects the refresh token by account, never by position', () => {
  /**
   * Pass the fixture through the installed MSAL library (deserialize, then serialize), so the
   * field names under test are the ones MSAL really writes and not only the ones this spec typed.
   * No network call is made.
   */
  function cacheWrittenByMsal(accounts: CachedAccount[]): unknown {
    const tokenCache = new ConfidentialClientApplication({
      auth: {
        authority: `https://login.microsoftonline.com/${CONFIG.tenantId}`,
        clientId: CONFIG.clientId,
        clientSecret: CONFIG.clientSecret,
      },
    }).getTokenCache();
    tokenCache.deserialize(serializedCache(accounts));
    const parsed: unknown = JSON.parse(tokenCache.serialize());
    return parsed;
  }

  it('returns the refresh token of the requested account when the cache holds two accounts', () => {
    const cache = cacheWrittenByMsal([ACCOUNT_A, ACCOUNT_B]);

    // Setup guard: MSAL kept both entries, with account A first.
    const entries = Object.values((cache as { RefreshToken: Record<string, { secret: string }> }).RefreshToken);
    expect(entries.map((e) => e.secret)).toEqual([ACCOUNT_A.refreshToken, ACCOUNT_B.refreshToken]);

    expect(extractRefreshTokenSecret(cache, ACCOUNT_B.homeAccountId)).toBe(ACCOUNT_B.refreshToken);
    expect(extractRefreshTokenSecret(cache, ACCOUNT_A.homeAccountId)).toBe(ACCOUNT_A.refreshToken);
  });

  it('returns undefined for an account that has no entry, instead of the first entry', () => {
    const cache = cacheWrittenByMsal([ACCOUNT_A, ACCOUNT_B]);

    expect(extractRefreshTokenSecret(cache, 'uid-unknown.tid-9')).toBeUndefined();
  });

  it('returns undefined when no account id is given', () => {
    const cache = cacheWrittenByMsal([ACCOUNT_A]);

    expect(extractRefreshTokenSecret(cache, undefined)).toBeUndefined();
    expect(extractRefreshTokenSecret(cache, '')).toBeUndefined();
  });

  it('does not match an empty account id against an entry whose id is also empty', () => {
    const cache: unknown = { RefreshToken: { 'entry-key': { home_account_id: '', secret: 'refresh-of-nobody' } } };

    expect(extractRefreshTokenSecret(cache, '')).toBeUndefined();
  });

  it('returns undefined for a cache that is not the expected shape', () => {
    expect(extractRefreshTokenSecret(null, ACCOUNT_A.homeAccountId)).toBeUndefined();
    expect(extractRefreshTokenSecret({}, ACCOUNT_A.homeAccountId)).toBeUndefined();
    expect(extractRefreshTokenSecret({ RefreshToken: 'not-an-object' }, ACCOUNT_A.homeAccountId)).toBeUndefined();
    expect(
      extractRefreshTokenSecret(
        { RefreshToken: { 'entry-key': { home_account_id: ACCOUNT_A.homeAccountId, secret: 42 } } },
        ACCOUNT_A.homeAccountId,
      ),
    ).toBeUndefined();
  });
});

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

describe('MsOAuthService — a refresh token is only ever stored for the account it belongs to', () => {
  const ctx = useTestTransaction();

  interface SeededTenant {
    campaignId: string;
    tenantId: string;
    userId: string;
  }

  async function seedTenant(): Promise<SeededTenant> {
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
      .values({ admin_id: u, createdby_id: u, id: c, name: `C ${c}`, tenant_id: t, updatedby_id: u })
      .execute();
    return { campaignId: c, tenantId: t, userId: u };
  }

  let tenantId: string;
  let userId: string;
  let campaignId: string;

  beforeEach(async () => {
    const seeded = await seedTenant();
    tenantId = seeded.tenantId;
    userId = seeded.userId;
    campaignId = seeded.campaignId;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function storedRow(t: string = tenantId, c: string = campaignId) {
    return ctx.trx
      .selectFrom('ms_oauth_tokens')
      .select(['access_token', 'refresh_token', 'ms_email'])
      .where('tenant_id', '=', t)
      .where('campaign_id', '=', c)
      .executeTakeFirst();
  }

  describe('handleCallback', () => {
    it("control: with a one-entry cache the connecting account's refresh token is stored", async () => {
      stubCache([ACCOUNT_A]);
      stubAuthenticatedAccount(ACCOUNT_A, 'access-A');

      await connect(new MsOAuthService(dbOnTransaction(ctx.trx), CONFIG), userId, tenantId, campaignId);

      const row = await storedRow();
      expect(row?.ms_email).toBe(ACCOUNT_A.username);
      expect(row?.refresh_token).toBe(ENC(ACCOUNT_A.refreshToken));
    });

    // Regression test for MAIL-1 (REVIEW10.md): the refresh token used to be taken from the first
    // cache entry, which belonged to whichever account signed in first on the shared MSAL client.
    it('MAIL-1: with two accounts in the cache, the account that just signed in keeps its own refresh token', async () => {
      // The cache holds account A (another tenant) first; account B has just signed in.
      stubCache([ACCOUNT_A, ACCOUNT_B]);
      stubAuthenticatedAccount(ACCOUNT_B, 'access-B');

      await connect(new MsOAuthService(dbOnTransaction(ctx.trx), CONFIG), userId, tenantId, campaignId);

      const row = await storedRow();
      // Setup guard: the row is for account B, so a wrong token below is the defect and not the fixture.
      expect(row?.ms_email).toBe(ACCOUNT_B.username);
      expect(row?.refresh_token).toBe(ENC(ACCOUNT_B.refreshToken));
    });

    it("MAIL-1: refuses the connection when the cache holds only another account's refresh token", async () => {
      stubCache([ACCOUNT_A]);
      stubAuthenticatedAccount(ACCOUNT_B, 'access-B');

      await expect(
        new MsOAuthService(dbOnTransaction(ctx.trx), CONFIG).handleCallback('code', userId, tenantId, campaignId),
      ).rejects.toThrow(/Consent required to obtain refresh token/i);

      expect(await storedRow()).toBeUndefined();
    });

    it('MAIL-1: one long-lived service object uses a new MSAL client, with an empty cache, for each connection', async () => {
      const other = await seedTenant();

      // Stand-in for MSAL's per-client token cache: each client object accumulates every account
      // that signed in through it, and serializes all of them, oldest first.
      const accountsHeldByClient = new Map<ConfidentialClientApplication, CachedAccount[]>();
      const accountForCode: Record<string, CachedAccount> = { 'code-A': ACCOUNT_A, 'code-B': ACCOUNT_B };

      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByCode').mockImplementation(function (
        this: ConfidentialClientApplication,
        request: { code: string },
      ) {
        const account = accountForCode[request.code];
        accountsHeldByClient.set(this, [...(accountsHeldByClient.get(this) ?? []), account]);
        return Promise.resolve(
          authResult(account, `access-for-${request.code}`) as Awaited<
            ReturnType<ConfidentialClientApplication['acquireTokenByCode']>
          >,
        );
      });
      vi.spyOn(ConfidentialClientApplication.prototype, 'getTokenCache').mockImplementation(function (
        this: ConfidentialClientApplication,
      ) {
        const held = accountsHeldByClient.get(this) ?? [];
        return { serialize: (): string => serializedCache(held) } as unknown as ReturnType<
          ConfidentialClientApplication['getTokenCache']
        >;
      });

      // ONE service object for both tenants, as the callback route, the email-send route and the
      // tRPC router hold it.
      const service = new MsOAuthService(dbOnTransaction(ctx.trx), CONFIG);
      await connect(service, userId, tenantId, campaignId, 'code-A');
      await connect(service, other.userId, other.tenantId, other.campaignId, 'code-B');

      // Two connections used two MSAL clients, and neither client ever held two accounts.
      expect([...accountsHeldByClient.values()]).toEqual([[ACCOUNT_A], [ACCOUNT_B]]);

      const first = await storedRow(tenantId, campaignId);
      expect(first?.ms_email).toBe(ACCOUNT_A.username);
      expect(first?.refresh_token).toBe(ENC(ACCOUNT_A.refreshToken));

      const second = await storedRow(other.tenantId, other.campaignId);
      expect(second?.ms_email).toBe(ACCOUNT_B.username);
      expect(second?.refresh_token).toBe(ENC(ACCOUNT_B.refreshToken));
    });
  });

  describe('getValidToken', () => {
    const STORED_REFRESH = 'stored-refresh-of-account-B';
    const ROTATED_B: CachedAccount = { ...ACCOUNT_B, refreshToken: 'rotated-refresh-of-account-B' };

    /** A connected mailbox for account B whose access token has already expired. */
    async function seedExpiredTokenRow(): Promise<void> {
      await ctx.trx
        .insertInto('ms_oauth_tokens')
        .values({
          access_token: ENC('stale-access'),
          campaign_id: campaignId,
          delta_link: NEEDS_FULL_SYNC,
          expires_at: new Date(Date.now() - 1000),
          ms_email: ACCOUNT_B.username,
          refresh_token: ENC(STORED_REFRESH),
          tenant_id: tenantId,
          user_id: userId,
        })
        .execute();
    }

    function stubRefreshedAccount(account: CachedAccount): void {
      vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByRefreshToken').mockResolvedValue(
        authResult(account, 'fresh-access') as Awaited<
          ReturnType<ConfidentialClientApplication['acquireTokenByRefreshToken']>
        >,
      );
    }

    it('MAIL-1: with two accounts in the cache, stores the replacement refresh token of the refreshed account', async () => {
      await seedExpiredTokenRow();
      stubCache([ACCOUNT_A, ROTATED_B]);
      stubRefreshedAccount(ACCOUNT_B);

      const service = new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      expect(await service.getValidToken(tenantId, campaignId)).toBe('fresh-access');

      const row = await storedRow();
      expect(row?.access_token).toBe(ENC('fresh-access'));
      expect(row?.refresh_token).toBe(ENC(ROTATED_B.refreshToken));
    });

    it("MAIL-1: keeps the stored refresh token when the cache holds only another account's refresh token", async () => {
      await seedExpiredTokenRow();
      stubCache([ACCOUNT_A]);
      stubRefreshedAccount(ACCOUNT_B);

      const service = new MsOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      expect(await service.getValidToken(tenantId, campaignId)).toBe('fresh-access');

      const row = await storedRow();
      expect(row?.access_token).toBe(ENC('fresh-access'));
      expect(row?.refresh_token).toBe(ENC(STORED_REFRESH));
    });
  });
});
