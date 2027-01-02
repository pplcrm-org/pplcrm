import type { AuthorizationCodeRequest } from '@azure/msal-node';
import { ConfidentialClientApplication } from '@azure/msal-node';
import type { Insertable, Kysely, Selectable, Transaction } from 'kysely';
import type {
  Models,
  MsOauthTokens,
  PendingMailboxConnections,
} from '../../../../../../libs/common/src/lib/kysely.models';
import { PreconditionFailedError } from '../../errors/app-errors';
import { decryptSecret, encryptSecret } from '../../lib/secret-crypto';
import {
  MailboxReconnectRequiredError,
  RECONNECT_REQUIRED,
  renewalFailedError,
  reportReconnectRequired,
} from '../emails/services/mailbox-reconnect';
import {
  findPendingMailbox,
  holdPendingMailbox,
  isSameMailbox,
  pendingMailboxGoneError,
  takePendingMailbox,
  type MailboxCallbackResult,
  type PendingMailbox,
  type PendingMailboxTokens,
} from '../emails/services/pending-mailbox';

export const NEEDS_FULL_SYNC = JSON.stringify({ _needs_full_sync: true });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Return the refresh-token secret that belongs to ONE account in a serialized MSAL token cache.
 *
 * `homeAccountId` is `AuthenticationResult.account.homeAccountId` from the MSAL call that was just
 * made. MSAL (`@azure/msal-node` Serializer.serializeRefreshTokens) writes each refresh token as
 * `RefreshToken[<cache key>] = { home_account_id, environment, credential_type, client_id, secret, ... }`
 * and builds both the account and the refresh-token entry from the same id, so an exact match on
 * `home_account_id` identifies the entry of the account that signed in.
 *
 * Returns undefined when no entry matches. It never falls back to another entry: the cache can hold
 * refresh tokens of other accounts, and storing one of those gives a tenant another tenant's
 * mailbox (REVIEW10 MAIL-1).
 */
export function extractRefreshTokenSecret(parsedCache: unknown, homeAccountId: string | undefined): string | undefined {
  // An empty id is what MSAL produces when the response carried no account information; it
  // identifies nobody, so it must not match an entry that also has an empty id.
  if (!homeAccountId) return undefined;
  if (!isRecord(parsedCache)) return undefined;
  const store = parsedCache['RefreshToken'];
  if (!isRecord(store)) return undefined;
  for (const entry of Object.values(store)) {
    if (!isRecord(entry) || entry['home_account_id'] !== homeAccountId) continue;
    const secret = entry['secret'];
    if (typeof secret === 'string' && secret !== '') return secret;
  }
  return undefined;
}

const HTTP_SERVER_ERROR_MIN = 500;

/** AADSTS50196: Microsoft stopped answering because of too many repeated requests. It passes. */
const MS_REQUEST_LOOP_ERROR = '50196';

/**
 * The error code when Microsoft's refusal to renew access is final, otherwise null. Final means the
 * interaction-required family (sign-in, consent or a security check is needed) or `invalid_grant`
 * (the refresh token expired or was revoked). Everything else is our own client settings, a rate
 * limit, an outage or the network, which reconnecting does not repair.
 *
 * Read by field rather than `instanceof`: msal-node and msal-common can each carry a copy of the class.
 */
function permanentRefusalCode(err: unknown): string | null {
  if (!isRecord(err) || typeof err['errorCode'] !== 'string') return null;
  if (typeof err['status'] === 'number' && err['status'] >= HTTP_SERVER_ERROR_MIN) return null;
  if (String(err['errorNo']) === MS_REQUEST_LOOP_ERROR) return null;
  const isFinal = err['name'] === 'InteractionRequiredAuthError' || err['errorCode'] === 'invalid_grant';
  return isFinal ? err['errorCode'] || 'interaction_required' : null;
}

const MS_SCOPES = [
  'https://graph.microsoft.com/Mail.Read',
  'https://graph.microsoft.com/Mail.ReadWrite',
  'https://graph.microsoft.com/Mail.Send',
  'offline_access',
];

interface MsOAuthConfig {
  clientId: string;
  clientSecret: string;
  tenantId: string;
  redirectUri: string;
}

export class MsOAuthService {
  private readonly config: MsOAuthConfig;
  private readonly db: Kysely<Models>;

  constructor(db: Kysely<Models>, config: MsOAuthConfig) {
    this.db = db;
    this.config = config;
  }

  /**
   * Build a new MSAL client for ONE Microsoft call.
   *
   * An MSAL client keeps every account it has signed in or refreshed in an in-memory token cache.
   * This service is held as a long-lived object by several callers and serves every tenant, so a
   * client stored on the service would collect the accounts of many tenants in one cache
   * (REVIEW10 MAIL-1). A client that lives for one call holds at most the one account of that
   * call. Do not store the returned client on `this` or in a module-level variable.
   */
  private createMsalClient(): ConfidentialClientApplication {
    return new ConfidentialClientApplication({
      auth: {
        clientId: this.config.clientId,
        clientSecret: this.config.clientSecret,
        authority: `https://login.microsoftonline.com/${this.config.tenantId}`,
      },
    });
  }

  public async getAuthUrl(state: string): Promise<string> {
    return this.createMsalClient().getAuthCodeUrl({
      scopes: MS_SCOPES,
      redirectUri: this.config.redirectUri,
      state,
      prompt: 'select_account',
    });
  }

  /**
   * Finish a sign-in. A mailbox that is new to this campaign is only held until {@link confirmPending},
   * so that its mail does not reach the team before the person has seen which address it is.
   */
  public async handleCallback(
    code: string,
    connectedBy: string,
    tenantId: string,
    campaignId: string,
  ): Promise<MailboxCallbackResult> {
    const request: AuthorizationCodeRequest = {
      code,
      scopes: MS_SCOPES,
      redirectUri: this.config.redirectUri,
    };

    const msalApp = this.createMsalClient();
    const response = await msalApp.acquireTokenByCode(request);
    if (!response?.accessToken || !response.account) {
      throw new Error('Failed to acquire token from Microsoft');
    }

    const expiresAt = response.expiresOn ?? new Date(Date.now() + 3600 * 1000);

    // MSAL does not return the refresh token on the response; it is only in the client's token
    // cache. Read the entry of the account that just signed in, and no other entry.
    const parsedCache: unknown = JSON.parse(msalApp.getTokenCache().serialize());
    const refreshTokenPlain = extractRefreshTokenSecret(parsedCache, response.account.homeAccountId);

    // No refresh token for this account means the connection is refused. A refresh token already
    // stored for this campaign is NOT reused here: the user may have signed in with a different
    // Microsoft account than the stored one, and the row would then pair this account's address
    // and access token with another account's refresh token. The stored row is left unchanged.
    if (!refreshTokenPlain) {
      throw new Error('Consent required to obtain refresh token. Please disconnect and reconnect.');
    }

    const msEmail = response.account.username || null;
    // Encrypt the mailbox tokens at the DB write boundary: both tables hold them encrypted.
    const tokens: PendingMailboxTokens = {
      email: msEmail,
      access_token: encryptSecret(response.accessToken),
      refresh_token: encryptSecret(refreshTokenPlain),
      token_expires_at: expiresAt,
    };

    // Signing in again to the mailbox this campaign already has shows the team nothing new.
    const current = await this.db
      .selectFrom('ms_oauth_tokens')
      .select('ms_email')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();
    if (!isSameMailbox(current?.ms_email, msEmail)) {
      await holdPendingMailbox(this.db, { tenantId, campaignId, userId: connectedBy, provider: 'ms' }, tokens);
      return 'pending';
    }

    await this.db
      .transaction()
      .execute(async (trx) => this.storeConnection(trx, { tenantId, campaignId, userId: connectedBy }, tokens));
    return 'connected';
  }

  /** The sign-in this person still has to confirm for the campaign, if any. */
  public async getPending(tenantId: string, campaignId: string, userId: string): Promise<PendingMailbox | null> {
    return findPendingMailbox(this.db, { tenantId, campaignId, userId, provider: 'ms' });
  }

  /** Connect the mailbox the person signed in to, and start its first sync. */
  public async confirmPending(tenantId: string, campaignId: string, userId: string, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const pending = await takePendingMailbox(trx, { tenantId, campaignId, userId, provider: 'ms' }, id);
      if (!pending) throw pendingMailboxGoneError();
      await this.storeConnection(trx, { tenantId, campaignId, userId }, pending);
    });
  }

  /** Forget the mailbox the person signed in to. Cancelling one that is already gone changes nothing. */
  public async cancelPending(tenantId: string, campaignId: string, userId: string, id: string): Promise<void> {
    await takePendingMailbox(this.db, { tenantId, campaignId, userId, provider: 'ms' }, id);
  }

  /** Save the connection and queue its first sync, in the caller's transaction (transactional outbox pattern). */
  private async storeConnection(
    trx: Transaction<Models>,
    owner: { tenantId: string; campaignId: string; userId: string },
    tokens: Pick<Selectable<PendingMailboxConnections>, keyof PendingMailboxTokens>,
  ): Promise<void> {
    const row = {
      tenant_id: owner.tenantId,
      campaign_id: owner.campaignId,
      user_id: owner.userId,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_at: tokens.token_expires_at,
      ms_email: tokens.email,
      delta_link: NEEDS_FULL_SYNC,
      synced_at: null,
    } satisfies Insertable<MsOauthTokens>;

    await trx
      .insertInto('ms_oauth_tokens')
      .values(row)
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'campaign_id']).doUpdateSet({
          user_id: row.user_id,
          access_token: row.access_token,
          refresh_token: row.refresh_token,
          expires_at: row.expires_at,
          ms_email: row.ms_email,
          delta_link: NEEDS_FULL_SYNC,
          synced_at: null,
          last_sync_error: null,
          last_sync_error_at: null,
          updated_at: new Date(),
        }),
      )
      .execute();

    await trx
      .insertInto('background_jobs')
      .values({
        tenant_id: row.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'ms_sync',
          tenantId: row.tenant_id,
          campaignId: row.campaign_id,
          requestedBy: row.user_id,
        }),
        run_at: new Date(),
        max_attempts: 3,
      })
      .execute();
  }

  /** `forceRefresh` asks for a new access token even when the stored one has not expired. */
  public async getValidToken(
    tenantId: string,
    campaignId: string,
    options: { forceRefresh?: boolean } = {},
  ): Promise<string> {
    // Null: the row changed while its token was being refreshed (another account was connected, or
    // another refresh of the same account finished first). Then the tokens now stored are the ones
    // to use. A second change within the same moment is reported as a failure that may pass.
    const token =
      (await this.readOrRefreshToken(tenantId, campaignId, options.forceRefresh === true)) ??
      (await this.readOrRefreshToken(tenantId, campaignId, false));
    if (token === null) throw renewalFailedError('ms');
    return token;
  }

  private async readOrRefreshToken(
    tenantId: string,
    campaignId: string,
    forceRefresh: boolean,
  ): Promise<string | null> {
    const row = await this.db
      .selectFrom('ms_oauth_tokens')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();

    if (!row) {
      // PreconditionFailedError (412), not a plain Error: a plain Error maps to a 500 whose
      // message production replaces with a generic string, so the client could never tell
      // "nothing connected" apart from a real failure (the sync UI's reconnect prompt was dead).
      throw new PreconditionFailedError('No Microsoft account is connected for this campaign.');
    }

    // Decrypt at the DB read boundary so the rest of this method works in plaintext.
    const storedRefreshToken = row.refresh_token;
    row.access_token = decryptSecret(row.access_token);
    row.refresh_token = decryptSecret(row.refresh_token);

    const isExpired = new Date(row.expires_at) < new Date(Date.now() + 60_000); // refresh 1 min early
    if (!isExpired && !forceRefresh) {
      return row.access_token;
    }

    // Refresh via MSAL silent flow
    const msalApp = this.createMsalClient();
    const response = await this.refreshOrMark(msalApp, row.refresh_token, async (reason) =>
      this.markNeedsReconnect(tenantId, campaignId, reason, storedRefreshToken),
    );

    if (!response?.accessToken) {
      // An empty answer does not say that the permission is gone, so the mailbox is not marked.
      throw renewalFailedError('ms');
    }

    const newExpiry = response.expiresOn ?? new Date(Date.now() + 3600 * 1000);

    // Microsoft may issue a replacement refresh token; MSAL puts it in the client's token cache.
    // Store it only when the cache entry is for the account this refresh was made for. When there
    // is no such entry, keep the stored token, which Microsoft accepted a moment ago.
    const parsedCache: unknown = JSON.parse(msalApp.getTokenCache().serialize());
    const newRefreshToken =
      extractRefreshTokenSecret(parsedCache, response.account?.homeAccountId) ?? row.refresh_token;

    const saved = await this.db
      .updateTable('ms_oauth_tokens')
      .set({
        access_token: encryptSecret(response.accessToken),
        refresh_token: encryptSecret(newRefreshToken),
        expires_at: newExpiry,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      // Only on the row this refresh was made for; see getValidToken.
      .where('refresh_token', '=', storedRefreshToken)
      .returning('id')
      .executeTakeFirst();

    return saved ? response.accessToken : null;
  }

  private async refreshOrMark(
    msalApp: ConfidentialClientApplication,
    refreshToken: string,
    mark: (reason: string) => Promise<void>,
  ) {
    try {
      return await msalApp.acquireTokenByRefreshToken({ refreshToken, scopes: MS_SCOPES });
    } catch (err) {
      const reason = permanentRefusalCode(err);
      if (reason === null) throw err;
      await mark(reason);
      throw new MailboxReconnectRequiredError('ms', { cause: err });
    }
  }

  public async getConnectionStatus(
    tenantId: string,
    campaignId: string,
  ): Promise<{
    connected: boolean;
    msEmail: string | null;
    syncedAt: Date | null;
    lastSyncError: string | null;
    lastSyncErrorAt: Date | null;
    needsReconnect: boolean;
  }> {
    const row = await this.db
      .selectFrom('ms_oauth_tokens')
      .select(['ms_email', 'synced_at', 'last_sync_error', 'last_sync_error_at'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();

    return {
      connected: !!row,
      msEmail: row?.ms_email ?? null,
      syncedAt: row?.synced_at ? new Date(row.synced_at) : null,
      lastSyncError: row?.last_sync_error ?? null,
      lastSyncErrorAt: row?.last_sync_error_at ? new Date(row.last_sync_error_at) : null,
      needsReconnect: row?.last_sync_error === RECONNECT_REQUIRED,
    };
  }

  public async disconnect(tenantId: string, campaignId: string): Promise<void> {
    await this.db
      .deleteFrom('ms_oauth_tokens')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .execute();
  }

  public async saveDeltaLink(tenantId: string, campaignId: string, deltaLink: string): Promise<void> {
    await this.db
      .updateTable('ms_oauth_tokens')
      .set({
        delta_link: deltaLink,
        synced_at: new Date(),
        last_sync_error: null,
        last_sync_error_at: null,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .execute();
  }

  /**
   * Record that only the user can repair this connection, and report it the first time.
   *
   * `refreshToken` is the stored (encrypted) token the provider refused. The row is left alone when
   * it holds a different one, because the user has then connected the mailbox again meanwhile.
   */
  public async markNeedsReconnect(
    tenantId: string,
    campaignId: string,
    reason: string,
    refreshToken?: string,
  ): Promise<void> {
    let query = this.db
      .updateTable('ms_oauth_tokens')
      .set({ last_sync_error: RECONNECT_REQUIRED, last_sync_error_at: new Date(), updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('last_sync_error', 'is distinct from', RECONNECT_REQUIRED);
    if (refreshToken !== undefined) query = query.where('refresh_token', '=', refreshToken);
    const marked = await query.returning('ms_email').executeTakeFirst();
    if (marked) {
      const address = marked.ms_email;
      await reportReconnectRequired(this.db, { provider: 'ms', tenantId, campaignId, reason, address });
    }
  }

  /** Keeps {@link RECONNECT_REQUIRED}: another failure does not make the mailbox usable again. */
  public async recordSyncError(tenantId: string, campaignId: string, error: string): Promise<void> {
    await this.db
      .updateTable('ms_oauth_tokens')
      .set({ last_sync_error: error, last_sync_error_at: new Date(), updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('last_sync_error', 'is distinct from', RECONNECT_REQUIRED)
      .execute();
  }

  public async getDeltaLink(tenantId: string, campaignId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('ms_oauth_tokens')
      .select('delta_link')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();
    return row?.delta_link ?? null;
  }

  public async resetDeltaLink(tenantId: string, campaignId: string): Promise<void> {
    await this.db
      .updateTable('ms_oauth_tokens')
      .set({ delta_link: NEEDS_FULL_SYNC, updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .execute();
  }
}
