import type { Kysely, Transaction } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { useTestTransaction } from '../../lib/test-utils/db-test-isolation';

// The real OAUTH_TOKEN_ENC_KEY is unset in the test environment, which makes the
// production encryptSecret() an identity function -- so "the token is not stored
// in plaintext" would be unfalsifiable here. This replaces it with a reversible
// marker so the spec can prove the service routes both tokens through the
// encryption boundary on write and back through decryption on read. The real
// AES-GCM implementation is covered by apps/backend/src/app/lib/secret-crypto.spec.ts.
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

import { GoogleOAuthService, NEEDS_FULL_SYNC } from './google-oauth.service';

const ENC = (plaintext: string): string => `enc-test(${plaintext})`;

/** Kysely's ControlledTransaction savepoint API, narrowed to what this spec drives. */
interface SavepointCapable {
  savepoint(name: string): { execute(): Promise<SavepointTransaction> };
}
interface SavepointTransaction extends Transaction<Models> {
  releaseSavepoint(name: string): { execute(): Promise<unknown> };
  rollbackToSavepoint(name: string): { execute(): Promise<unknown> };
}

const SAVEPOINT = 'google_oauth_spec';
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/**
 * GoogleOAuthService.handleCallback calls `db.transaction()`, which Kysely forbids
 * on a Transaction object -- so the rolled-back spec transaction cannot simply be
 * handed to the service. This wrapper hands the service a db-shaped object whose
 * `transaction()` opens a real savepoint on the spec transaction, giving genuine
 * commit/rollback semantics inside the throwaway transaction.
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

interface FetchCall {
  body: string;
  url: string;
}

/** Stand in for Google's token and userinfo endpoints. */
function stubGoogleFetch(options: {
  profileEmail?: string | null;
  tokenError?: string;
  tokenStatus?: number;
  tokenResponse?: Record<string, unknown>;
}): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { body?: unknown }) => {
      calls.push({ body: String(init?.body ?? ''), url: String(url) });
      if (String(url).includes('oauth2.googleapis.com/token')) {
        if (options.tokenError) {
          return {
            ok: false,
            status: options.tokenStatus ?? 400,
            text: async (): Promise<string> => options.tokenError ?? '',
          };
        }
        return { json: async (): Promise<unknown> => options.tokenResponse ?? {}, ok: true, status: 200 };
      }
      return {
        json: async (): Promise<unknown> => ({ email: options.profileEmail ?? null }),
        ok: options.profileEmail !== undefined,
        status: 200,
      };
    }),
  );
  return calls;
}

/** Sign in and confirm the mailbox, as a person does who connects one for the first time. */
async function connect(
  service: GoogleOAuthService,
  userId: string,
  tenantId: string,
  campaignId: string,
  code = 'auth-code',
): Promise<void> {
  expect(await service.handleCallback(code, userId, tenantId, campaignId)).toBe('pending');
  const pending = await service.getPending(tenantId, campaignId, userId);
  await service.confirmPending(tenantId, campaignId, userId, pending?.id ?? '0');
}

describe('GoogleOAuthService (integration)', () => {
  const ctx = useTestTransaction();

  let tenantId: string;
  let userId: string;
  let campaignId: string;

  const CONFIG = {
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
    redirectUri: 'https://api.example.test/auth/google/callback',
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
      .values({
        admin_id: u,
        createdby_id: u,
        id: c,
        name: `Campaign ${c}`,
        tenant_id: t,
        updatedby_id: u,
      })
      .execute();

    return { campaignId: c, tenantId: t, userId: u };
  }

  async function seedTokenRow(args: {
    accessToken: string;
    campaignId: string;
    expiresAt: Date;
    googleEmail?: string | null;
    refreshToken: string;
    tenantId: string;
    userId: string;
  }): Promise<void> {
    await ctx.trx
      .insertInto('google_oauth_tokens')
      .values({
        access_token: ENC(args.accessToken),
        campaign_id: args.campaignId,
        delta_link: NEEDS_FULL_SYNC,
        expires_at: args.expiresAt,
        google_email: args.googleEmail === undefined ? 'existing@example.com' : args.googleEmail,
        refresh_token: ENC(args.refreshToken),
        tenant_id: args.tenantId,
        user_id: args.userId,
      })
      .execute();
  }

  async function readTokenRow(t: string, c: string) {
    return ctx.trx
      .selectFrom('google_oauth_tokens')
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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    captureMessage.mockReset();
  });

  describe('handleCallback', () => {
    it('stores both tokens encrypted and enqueues the initial sync job in one transaction', async () => {
      stubGoogleFetch({
        profileEmail: 'mailbox@example.com',
        tokenResponse: { access_token: 'access-1', expires_in: 3600, refresh_token: 'refresh-1' },
      });
      const { db, transactionCount } = dbOnTransaction(ctx.trx);
      const service = new GoogleOAuthService(db, CONFIG);

      await connect(service, userId, tenantId, campaignId);

      const row = await readTokenRow(tenantId, campaignId);
      expect(row).toBeDefined();
      // Not at rest in plaintext, but recoverable.
      expect(row?.access_token).not.toBe('access-1');
      expect(row?.refresh_token).not.toBe('refresh-1');
      expect(row?.access_token).toBe(ENC('access-1'));
      expect(row?.refresh_token).toBe(ENC('refresh-1'));
      expect(row?.google_email).toBe('mailbox@example.com');
      expect(row?.delta_link).toBe(NEEDS_FULL_SYNC);
      expect(row?.synced_at).toBeNull();

      const jobs = await readSyncJobs(tenantId);
      expect(jobs).toHaveLength(1);
      // background_jobs.payload is jsonb, so the driver hands it back already parsed.
      const payload: unknown = typeof jobs[0].payload === 'string' ? JSON.parse(jobs[0].payload) : jobs[0].payload;
      expect(payload).toMatchObject({
        campaignId,
        requestedBy: userId,
        tenantId,
        type: 'google_sync',
      });
      expect(jobs[0].status).toBe('pending');

      // One transaction holds the sign-in, one connects it: the row and its job are written together.
      expect(transactionCount()).toBe(2);
    });

    it('keeps the previously stored refresh token when Google omits one on re-consent', async () => {
      await seedTokenRow({
        accessToken: 'old-access',
        campaignId,
        expiresAt: new Date(Date.now() + 3600_000),
        refreshToken: 'long-lived-refresh',
        tenantId,
        userId,
      });

      // Google only returns refresh_token on first consent; a re-auth of the SAME account omits it.
      // The address comparison ignores letter case.
      stubGoogleFetch({
        profileEmail: 'Existing@Example.com',
        tokenResponse: { access_token: 'access-2', expires_in: 3600 },
      });
      const { db } = dbOnTransaction(ctx.trx);
      const service = new GoogleOAuthService(db, CONFIG);

      await service.handleCallback('auth-code', userId, tenantId, campaignId);

      const row = await readTokenRow(tenantId, campaignId);
      expect(row?.access_token).toBe(ENC('access-2'));
      // Preserved, and re-encrypted exactly once (not double-wrapped).
      expect(row?.refresh_token).toBe(ENC('long-lived-refresh'));
      expect(row?.refresh_token).not.toContain('enc-test(enc-test(');
    });

    it('refuses, and leaves the stored row alone, when a DIFFERENT account signs in without a refresh token', async () => {
      await seedTokenRow({
        accessToken: 'old-access',
        campaignId,
        expiresAt: new Date(Date.now() + 3600_000),
        refreshToken: 'first-account-refresh',
        tenantId,
        userId,
      });
      stubGoogleFetch({
        profileEmail: 'someone-else@example.com',
        tokenResponse: { access_token: 'second-account-access', expires_in: 3600 },
      });
      const { db } = dbOnTransaction(ctx.trx);
      const service = new GoogleOAuthService(db, CONFIG);

      await expect(service.handleCallback('auth-code', userId, tenantId, campaignId)).rejects.toThrow(
        /Consent required/i,
      );

      // Never this account's access token next to the other account's refresh token.
      const row = await readTokenRow(tenantId, campaignId);
      expect(row?.access_token).toBe(ENC('old-access'));
      expect(row?.refresh_token).toBe(ENC('first-account-refresh'));
      expect(row?.google_email).toBe('existing@example.com');
      expect(await readSyncJobs(tenantId)).toHaveLength(0);
    });

    it('refuses to reuse the stored refresh token when the signed-in address cannot be read', async () => {
      await seedTokenRow({
        accessToken: 'old-access',
        campaignId,
        expiresAt: new Date(Date.now() + 3600_000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      // profileEmail undefined → the userinfo call fails.
      stubGoogleFetch({ tokenResponse: { access_token: 'access-x', expires_in: 3600 } });
      const { db } = dbOnTransaction(ctx.trx);
      const service = new GoogleOAuthService(db, CONFIG);

      await expect(service.handleCallback('auth-code', userId, tenantId, campaignId)).rejects.toThrow(
        /Consent required/i,
      );
      expect((await readTokenRow(tenantId, campaignId))?.access_token).toBe(ENC('old-access'));
    });

    it('refuses the connection when neither the response nor the database has a refresh token', async () => {
      stubGoogleFetch({
        profileEmail: 'mailbox@example.com',
        tokenResponse: { access_token: 'access-3', expires_in: 3600 },
      });
      const { db } = dbOnTransaction(ctx.trx);
      const service = new GoogleOAuthService(db, CONFIG);

      await expect(service.handleCallback('auth-code', userId, tenantId, campaignId)).rejects.toThrow(
        /Consent required/i,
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
        googleEmail: 'mailbox@example.com',
        refreshToken: 'old-refresh',
        tenantId,
        userId,
      });
      stubGoogleFetch({
        profileEmail: 'mailbox@example.com',
        tokenResponse: { access_token: 'access-4', expires_in: 3600, refresh_token: 'refresh-4' },
      });
      // Break only the background_jobs insert inside the service's transaction.
      const { db } = dbOnTransaction(ctx.trx, (inner) => {
        const failing = {
          insertInto: (table: string) =>
            table === 'background_jobs'
              ? { values: () => ({ execute: () => Promise.reject(new Error('job insert failed')) }) }
              : (inner as unknown as Record<string, (t: string) => unknown>)['insertInto'](table),
        };
        return failing as unknown as Transaction<Models>;
      });
      const service = new GoogleOAuthService(db, CONFIG);

      await expect(service.handleCallback('auth-code', userId, tenantId, campaignId)).rejects.toThrow(
        /job insert failed/,
      );

      expect((await readTokenRow(tenantId, campaignId))?.access_token).toBe(ENC('old-access'));
    });

    it('does not write anything when Google rejects the code exchange', async () => {
      stubGoogleFetch({ tokenError: 'invalid_grant' });
      const { db } = dbOnTransaction(ctx.trx);
      const service = new GoogleOAuthService(db, CONFIG);

      await expect(service.handleCallback('bad-code', userId, tenantId, campaignId)).rejects.toThrow(/invalid_grant/);
      expect(await readTokenRow(tenantId, campaignId)).toBeUndefined();
      expect(await readSyncJobs(tenantId)).toHaveLength(0);
    });
  });

  describe('getValidToken', () => {
    it('returns the decrypted stored token without calling Google when it is not near expiry', async () => {
      await seedTokenRow({
        accessToken: 'cached-access',
        campaignId,
        expiresAt: new Date(Date.now() + 5 * 60_000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      const calls = stubGoogleFetch({ tokenResponse: {} });
      const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);

      expect(await service.getValidToken(tenantId, campaignId)).toBe('cached-access');
      expect(calls).toHaveLength(0);
    });

    it('refreshes inside the one-minute early-refresh margin and persists the new token encrypted', async () => {
      // 30s of life left: still valid to Google, but inside the 60s margin.
      await seedTokenRow({
        accessToken: 'stale-access',
        campaignId,
        expiresAt: new Date(Date.now() + 30_000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      const calls = stubGoogleFetch({
        tokenResponse: { access_token: 'fresh-access', expires_in: 3600 },
      });
      const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);

      expect(await service.getValidToken(tenantId, campaignId)).toBe('fresh-access');

      // The refresh call sent the decrypted refresh token, not the stored ciphertext.
      expect(calls).toHaveLength(1);
      expect(calls[0].body).toContain('grant_type=refresh_token');
      expect(calls[0].body).toContain('refresh_token=stored-refresh');

      const row = await readTokenRow(tenantId, campaignId);
      expect(row?.access_token).toBe(ENC('fresh-access'));
      expect(new Date(row?.expires_at ?? 0).getTime()).toBeGreaterThan(Date.now() + 60_000);
    });

    it('keeps the stored refresh token when the refresh response omits a new one', async () => {
      await seedTokenRow({
        accessToken: 'stale-access',
        campaignId,
        expiresAt: new Date(Date.now() - 1000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      stubGoogleFetch({ tokenResponse: { access_token: 'fresh-access', expires_in: 3600 } });
      const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);

      await service.getValidToken(tenantId, campaignId);

      const row = await readTokenRow(tenantId, campaignId);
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
      const service = () => new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      /** Google answers each refresh with new tokens, after `meanwhile` has run. */
      function stubRefresh(meanwhile: (call: number) => Promise<unknown>) {
        let calls = 0;
        const fetchStub = vi.fn(async () => {
          const call = ++calls;
          await meanwhile(call);
          return Response.json({ access_token: `access-${call}`, refresh_token: `refresh-${call}`, expires_in: 3600 });
        });
        vi.stubGlobal('fetch', fetchStub);
        return fetchStub;
      }
      const reconnectAs = (expiresAt: Date) =>
        ctx.trx
          .updateTable('google_oauth_tokens')
          .set({
            access_token: ENC('b-access'),
            refresh_token: ENC('b-refresh'),
            google_email: 'b@example.com',
            expires_at: expiresAt,
          })
          .where('tenant_id', '=', tenantId)
          .execute();

      it('keeps and uses the tokens of the account connected meanwhile', async () => {
        await expired();
        stubRefresh(() => reconnectAs(new Date(Date.now() + 3600_000)));

        expect(await service().getValidToken(tenantId, campaignId)).toBe('b-access');
        expect(await readTokenRow(tenantId, campaignId)).toMatchObject({
          access_token: ENC('b-access'),
          refresh_token: ENC('b-refresh'),
          google_email: 'b@example.com',
        });
      });

      it('refreshes once more when the new row has expired too, and no more than once', async () => {
        await expired();
        const past = new Date(Date.now() - 1000);
        const once = stubRefresh((call) => (call === 1 ? reconnectAs(past) : Promise.resolve()));
        expect(await service().getValidToken(tenantId, campaignId)).toBe('access-2');
        expect(once).toHaveBeenCalledTimes(2);

        await reconnectAs(past);
        const always = stubRefresh((call) =>
          ctx.trx
            .updateTable('google_oauth_tokens')
            .set({ refresh_token: ENC(`changed-${call}`) })
            .where('tenant_id', '=', tenantId)
            .execute(),
        );
        await expect(service().getValidToken(tenantId, campaignId)).rejects.toThrow(/try again/i);
        expect(always).toHaveBeenCalledTimes(2);
      });

      it('lets two refreshes of the same account at once both succeed', async () => {
        await expired();
        // Neither refresh is answered until both have been asked for.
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
        stubRefresh(() => ctx.trx.deleteFrom('google_oauth_tokens').where('tenant_id', '=', tenantId).execute());
        await expect(service().getValidToken(tenantId, campaignId)).rejects.toThrow(/No Google account is connected/i);
      });
    });

    it('throws when the campaign has no connected mailbox', async () => {
      const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow(/No Google account is connected/i);
    });
  });

  describe('a mailbox whose permission is gone', () => {
    const REVOKED = JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });

    async function expiredMailbox(): Promise<GoogleOAuthService> {
      await seedTokenRow({
        accessToken: 'stale-access',
        campaignId,
        expiresAt: new Date(Date.now() - 1000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      return new GoogleOAuthService(dbOnTransaction(ctx.trx).db, CONFIG);
    }

    it('is recorded as needing reconnection and reported once', async () => {
      const service = await expiredMailbox();
      stubGoogleFetch({ tokenError: REVOKED });

      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow(/reconnect/i);
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow(/reconnect/i);

      expect((await service.getConnectionStatus(tenantId, campaignId)).needsReconnect).toBe(true);
      expect(captureMessage).toHaveBeenCalledTimes(1);
    });

    it('tells each Admin and Owner once, and nobody else', async () => {
      const addUser = async (role: string, verified: boolean): Promise<string> => {
        const row = await ctx.trx
          .insertInto('authusers')
          .values({
            tenant_id: tenantId,
            role,
            verified,
            first_name: '<b>Ann</b>',
            last_name: 'Test',
            email: `${role}-${rand()}@example.com`,
            password: 'x',
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return String(row.id);
      };
      await ctx.trx.updateTable('authusers').set({ role: 'user' }).where('id', '=', userId).execute();
      const told = [await addUser('admin', true), await addUser('owner', true)].sort();
      await addUser('viewer', true);
      await addUser('admin', false);
      const service = await expiredMailbox();
      stubGoogleFetch({ tokenError: REVOKED });

      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow(/reconnect/i);
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow(/reconnect/i);

      const bells = await ctx.trx
        .selectFrom('notifications')
        .select(['user_id', 'link'])
        .where('tenant_id', '=', tenantId)
        .execute();
      expect(bells.map((bell) => String(bell.user_id)).sort()).toEqual(told);
      // The campaign of the mailbox: the person who follows the link may have another one selected.
      expect(bells[0]?.link).toBe(`/workspace/email-sync?campaign=${campaignId}`);
      const mails = await ctx.trx
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', tenantId)
        .execute();
      expect(mails).toHaveLength(2);
      expect(JSON.stringify(mails)).toContain('&lt;b&gt;Ann');
      expect(JSON.stringify(mails)).toContain(`/workspace/email-sync?campaign=${campaignId}`);
    });

    it.each([
      ['a server error', JSON.stringify({ error: 'invalid_grant' }), 503],
      ['a rate limit', JSON.stringify({ error: 'rate_limit_exceeded' }), 429],
      ['a wrong client secret', JSON.stringify({ error: 'invalid_client' }), 401],
      ['an answer that is not JSON', '<html>invalid_grant</html>', 400],
    ])('is not assumed after %s', async (_name, body, status) => {
      const service = await expiredMailbox();
      stubGoogleFetch({ tokenError: body, tokenStatus: status });

      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow();

      expect((await service.getConnectionStatus(tenantId, campaignId)).needsReconnect).toBe(false);
      expect(captureMessage).not.toHaveBeenCalled();
    });

    it('is not assumed after a network failure', async () => {
      const service = await expiredMailbox();
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow('fetch failed');
      expect((await service.getConnectionStatus(tenantId, campaignId)).needsReconnect).toBe(false);
    });

    it('is not recorded on a connection renewed while the refused request was running', async () => {
      const service = await expiredMailbox();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          await ctx.trx
            .updateTable('google_oauth_tokens')
            .set({ refresh_token: ENC('new-refresh') })
            .where('tenant_id', '=', tenantId)
            .execute();
          return { ok: false, status: 400, text: async (): Promise<string> => REVOKED };
        }),
      );
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow();
      expect((await service.getConnectionStatus(tenantId, campaignId)).needsReconnect).toBe(false);
    });

    it('keeps the mark when a later sync fails for another reason, and loses it on reconnection', async () => {
      const service = await expiredMailbox();
      stubGoogleFetch({ tokenError: REVOKED });
      await expect(service.getValidToken(tenantId, campaignId)).rejects.toThrow();

      await service.recordSyncError(tenantId, campaignId, 'Sync failed — support code: ABC');
      expect((await service.getConnectionStatus(tenantId, campaignId)).needsReconnect).toBe(true);

      stubGoogleFetch({
        profileEmail: 'existing@example.com',
        tokenResponse: { access_token: 'a', refresh_token: 'r' },
      });
      expect(await service.handleCallback('code', userId, tenantId, campaignId)).toBe('connected');
      expect((await service.getConnectionStatus(tenantId, campaignId)).needsReconnect).toBe(false);
    });

    it('renews an access token that has not expired when asked to', async () => {
      await seedTokenRow({
        accessToken: 'refused-access',
        campaignId,
        expiresAt: new Date(Date.now() + 30 * 60_000),
        refreshToken: 'stored-refresh',
        tenantId,
        userId,
      });
      stubGoogleFetch({ tokenResponse: { access_token: 'fresh-access', expires_in: 3600 } });
      const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      expect(await service.getValidToken(tenantId, campaignId, { forceRefresh: true })).toBe('fresh-access');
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
      await seedTokenRow({
        ...base,
        campaignId: other.campaignId,
        tenantId: other.tenantId,
        userId: other.userId,
      });

      const calls = stubGoogleFetch({});
      const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      await service.disconnect(tenantId, campaignId);

      expect(await readTokenRow(tenantId, campaignId)).toBeUndefined();
      expect(await readTokenRow(tenantId, secondCampaignId)).toBeDefined();
      expect(await readTokenRow(other.tenantId, other.campaignId)).toBeDefined();
      // The same Google address is still connected elsewhere; Google withdraws the whole grant, so
      // revoking would have broken those connections.
      expect(calls.filter((c) => c.url.includes('/revoke'))).toHaveLength(0);
    });

    /** Record calls to Google's revoke endpoint; `respond` decides the outcome. */
    function stubRevoke(respond: () => Promise<{ ok: boolean; status: number }>): FetchCall[] {
      const calls: FetchCall[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: { body?: unknown }) => {
          calls.push({ body: String(init?.body ?? ''), url: String(url) });
          return respond();
        }),
      );
      return calls;
    }

    it('withdraws the grant at Google with the stored refresh token before deleting the row', async () => {
      const unique = `only-here-${rand()}@example.com`;
      await seedTokenRow({
        accessToken: 'a',
        campaignId,
        expiresAt: new Date(Date.now() + 3600_000),
        googleEmail: unique,
        refreshToken: 'refresh-to-revoke',
        tenantId,
        userId,
      });
      const calls = stubRevoke(async () => ({ ok: true, status: 200 }));

      const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      await service.disconnect(tenantId, campaignId);

      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe('https://oauth2.googleapis.com/revoke');
      // Decrypted before sending, not the stored ciphertext.
      expect(new URLSearchParams(calls[0]?.body ?? '').get('token')).toBe('refresh-to-revoke');
      expect(await readTokenRow(tenantId, campaignId)).toBeUndefined();
    });

    it('still disconnects when Google cannot be reached or refuses the revoke', async () => {
      for (const respond of [
        async (): Promise<{ ok: boolean; status: number }> => {
          throw new Error('network down');
        },
        async (): Promise<{ ok: boolean; status: number }> => ({ ok: false, status: 503 }),
      ]) {
        await seedTokenRow({
          accessToken: 'a',
          campaignId,
          expiresAt: new Date(Date.now() + 3600_000),
          googleEmail: `only-here-${rand()}@example.com`,
          refreshToken: 'r',
          tenantId,
          userId,
        });
        stubRevoke(respond);
        const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);

        await expect(service.disconnect(tenantId, campaignId)).resolves.toBeUndefined();
        expect(await readTokenRow(tenantId, campaignId)).toBeUndefined();
        vi.unstubAllGlobals();
      }
    });

    it('does not revoke when another workspace has connected the same Google address', async () => {
      const shared = `shared-${rand()}@example.com`;
      const other = await seedTenant();
      const base = { accessToken: 'a', expiresAt: new Date(Date.now() + 3600_000), refreshToken: 'r' };
      await seedTokenRow({ ...base, campaignId, googleEmail: shared, tenantId, userId });
      await seedTokenRow({
        ...base,
        campaignId: other.campaignId,
        googleEmail: shared.toUpperCase(),
        tenantId: other.tenantId,
        userId: other.userId,
      });
      const calls = stubRevoke(async () => ({ ok: true, status: 200 }));

      const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      await service.disconnect(tenantId, campaignId);

      expect(calls).toHaveLength(0);
      expect(await readTokenRow(tenantId, campaignId)).toBeUndefined();
      expect(await readTokenRow(other.tenantId, other.campaignId)).toBeDefined();
    });
  });

  describe('getAuthUrl', () => {
    it('carries the signed state and asks for offline access', () => {
      const service = new GoogleOAuthService(ctx.trx as unknown as Kysely<Models>, CONFIG);
      const url = new URL(service.getAuthUrl('signed-state-value'));

      expect(url.searchParams.get('state')).toBe('signed-state-value');
      expect(url.searchParams.get('access_type')).toBe('offline');
      expect(url.searchParams.get('prompt')).toBe('consent');
      expect(url.searchParams.get('redirect_uri')).toBe(CONFIG.redirectUri);
    });
  });
});
