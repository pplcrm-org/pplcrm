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

import { MsOAuthService } from './ms-oauth.service';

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

/** A serialized MSAL cache shaped like the real one: one RefreshToken entry per signed-in account. */
function stubCache(accounts: CachedAccount[]): void {
  const refreshTokens: Record<string, unknown> = {};
  for (const a of accounts) {
    refreshTokens[`${a.homeAccountId}-login.windows.net-refreshtoken-client--`] = {
      credential_type: 'RefreshToken',
      home_account_id: a.homeAccountId,
      secret: a.refreshToken,
    };
  }
  vi.spyOn(ConfidentialClientApplication.prototype, 'getTokenCache').mockReturnValue({
    serialize: (): string => JSON.stringify({ RefreshToken: refreshTokens }),
  } as unknown as ReturnType<ConfidentialClientApplication['getTokenCache']>);
}

function stubAuthenticatedAccount(account: CachedAccount, accessToken: string): void {
  vi.spyOn(ConfidentialClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue({
    accessToken,
    account: { homeAccountId: account.homeAccountId, username: account.username },
    expiresOn: new Date(Date.now() + 3600_000),
  } as unknown as Awaited<ReturnType<ConfidentialClientApplication['acquireTokenByCode']>>);
}

describe('MsOAuthService.handleCallback — refresh token belongs to the account that just signed in', () => {
  const ctx = useTestTransaction();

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
    homeAccountId: 'uid-b.tid-1',
    username: 'second-tenant@example.com',
    refreshToken: 'refresh-of-account-B',
  };

  let tenantId: string;
  let userId: string;
  let campaignId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    await ctx.trx
      .insertInto('tenants')
      .values({ id: tenantId, name: `Tenant ${tenantId}` })
      .execute();
    await ctx.trx
      .insertInto('authusers')
      .values({
        createdby_id: userId,
        email: `user-${userId}@example.com`,
        first_name: 'Test',
        id: userId,
        last_name: 'User',
        password: 'not-a-real-hash',
        tenant_id: tenantId,
        updatedby_id: userId,
        verified: true,
      })
      .execute();
    await ctx.trx
      .insertInto('campaigns')
      .values({
        admin_id: userId,
        createdby_id: userId,
        id: campaignId,
        name: `C ${campaignId}`,
        tenant_id: tenantId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function storedRow() {
    return ctx.trx
      .selectFrom('ms_oauth_tokens')
      .select(['refresh_token', 'ms_email'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();
  }

  it("control: with a one-entry cache the connecting account's refresh token is stored", async () => {
    stubCache([ACCOUNT_A]);
    stubAuthenticatedAccount(ACCOUNT_A, 'access-A');

    await new MsOAuthService(dbOnTransaction(ctx.trx), CONFIG).handleCallback('code', userId, tenantId, campaignId);

    const row = await storedRow();
    expect(row?.ms_email).toBe(ACCOUNT_A.username);
    expect(row?.refresh_token).toBe(ENC(ACCOUNT_A.refreshToken));
  });

  // KNOWN DEFECT MAIL-1 (REVIEW9.md / REVIEW10.md) — the refresh token is taken from the first cache entry, not the account that just signed in.
  // This test asserts the correct behaviour and is expected to fail until the defect is fixed.
  // When it starts "failing" because the code now passes, change it.fails to it.
  it.fails(
    'MAIL-1: with two accounts in the cache, the account that just signed in keeps its own refresh token',
    async () => {
      // The shared MSAL client already holds account A (another tenant); account B has just signed in.
      stubCache([ACCOUNT_A, ACCOUNT_B]);
      stubAuthenticatedAccount(ACCOUNT_B, 'access-B');

      await new MsOAuthService(dbOnTransaction(ctx.trx), CONFIG).handleCallback('code', userId, tenantId, campaignId);

      const row = await storedRow();
      // Setup guard: the row is for account B, so a wrong token below is the defect and not the fixture.
      expect(row?.ms_email).toBe(ACCOUNT_B.username);
      expect(row?.refresh_token).toBe(ENC(ACCOUNT_B.refreshToken));
    },
  );
});
