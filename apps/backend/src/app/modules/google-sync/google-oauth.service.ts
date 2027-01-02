import type { Insertable, Kysely, Selectable, Transaction } from 'kysely';
import type {
  GoogleOauthTokens,
  Models,
  PendingMailboxConnections,
} from '../../../../../../libs/common/src/lib/kysely.models';
import { PreconditionFailedError } from '../../errors/app-errors';
import { decryptSecret, encryptSecret } from '../../lib/secret-crypto';
import { logger } from '../../logger';
import { runAcrossTenants } from '../../lib/tenant-context';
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

const HTTP_SERVER_ERROR_MIN = 500;

/**
 * Whether Google's refusal to renew access is final. `invalid_grant` is the one code that says the
 * refresh token itself no longer works (access removed, password changed, unused for six months).
 * Other codes describe our own client settings, a rate limit or an outage: reconnecting does not
 * repair those, and a wrong client secret would otherwise mark every mailbox at once.
 */
function isGrantRevoked(status: number, body: string): boolean {
  if (status >= HTTP_SERVER_ERROR_MIN) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    return isRecord(parsed) && parsed['error'] === 'invalid_grant';
  } catch {
    return false;
  }
}

const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email',
];

/** Deadline for Google OAuth token/profile HTTP calls — a hung connection must not stall a worker slot. */
const GOOGLE_OAUTH_TIMEOUT_MS = 15_000;
/** Shorter deadline for the revoke call: the user is waiting on the disconnect. */
const GOOGLE_REVOKE_TIMEOUT_MS = 5_000;
const HTTP_BAD_REQUEST = 400;

export class GoogleOAuthService {
  private readonly db: Kysely<Models>;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;

  constructor(db: Kysely<Models>, config: { clientId: string; clientSecret: string; redirectUri: string }) {
    this.db = db;
    this.clientId = config.clientId;
    this.clientSecret = config.clientSecret;
    this.redirectUri = config.redirectUri;
  }

  public getAuthUrl(state: string): string {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent', // force consent to ensure refresh token is returned
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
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
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      signal: AbortSignal.timeout(GOOGLE_OAUTH_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: this.redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(`Failed to acquire token from Google: ${errorText}`);
    }

    const data: unknown = await res.json();
    const tokenData = isRecord(data) ? data : {};
    const accessToken = typeof tokenData['access_token'] === 'string' ? tokenData['access_token'] : '';
    // Google only returns a refresh token on initial consent
    const refreshToken = typeof tokenData['refresh_token'] === 'string' ? tokenData['refresh_token'] : '';
    const expiresIn = typeof tokenData['expires_in'] === 'number' ? tokenData['expires_in'] : 3600;
    const expiresAt = new Date(Date.now() + expiresIn * 1000);

    // Fetch user profile to get Google email
    const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      signal: AbortSignal.timeout(GOOGLE_OAUTH_TIMEOUT_MS),
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    let googleEmail: string | null = null;
    if (profileRes.ok) {
      const profile: unknown = await profileRes.json();
      googleEmail = isRecord(profile) && typeof profile['email'] === 'string' ? profile['email'] : null;
    }

    let refreshTokenPlain: string;
    if (!refreshToken) {
      // Google can leave out the refresh token when the account already granted access. The stored
      // one may be reused only when it belongs to the account that just signed in: otherwise the row
      // would pair this account's address and access token with another account's refresh token, and
      // sync would read the other mailbox once the access token expires. Without a profile address
      // there is no way to tell, so the connection is refused (the stored row is left unchanged).
      const existing = await this.db
        .selectFrom('google_oauth_tokens')
        .select(['refresh_token', 'google_email'])
        .where('tenant_id', '=', tenantId)
        .where('campaign_id', '=', campaignId)
        .executeTakeFirst();
      const sameAccount =
        !!googleEmail && !!existing?.google_email && existing.google_email.toLowerCase() === googleEmail.toLowerCase();
      // Decrypt to plaintext so it is re-encrypted uniformly below (avoids double-encryption).
      refreshTokenPlain = sameAccount && existing?.refresh_token ? decryptSecret(existing.refresh_token) : '';
    } else {
      refreshTokenPlain = refreshToken;
    }

    if (!refreshTokenPlain) {
      throw new Error('Consent required to obtain refresh token. Please disconnect and reconnect.');
    }

    // Encrypt the mailbox tokens at the DB write boundary: both tables hold them encrypted.
    const tokens: PendingMailboxTokens = {
      email: googleEmail,
      access_token: encryptSecret(accessToken),
      refresh_token: encryptSecret(refreshTokenPlain),
      token_expires_at: expiresAt,
    };

    // Signing in again to the mailbox this campaign already has shows the team nothing new.
    const current = await this.db
      .selectFrom('google_oauth_tokens')
      .select('google_email')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();
    if (!isSameMailbox(current?.google_email, googleEmail)) {
      await holdPendingMailbox(this.db, { tenantId, campaignId, userId: connectedBy, provider: 'google' }, tokens);
      return 'pending';
    }

    await this.db
      .transaction()
      .execute(async (trx) => this.storeConnection(trx, { tenantId, campaignId, userId: connectedBy }, tokens));
    return 'connected';
  }

  /** The sign-in this person still has to confirm for the campaign, if any. */
  public async getPending(tenantId: string, campaignId: string, userId: string): Promise<PendingMailbox | null> {
    return findPendingMailbox(this.db, { tenantId, campaignId, userId, provider: 'google' });
  }

  /** Connect the mailbox the person signed in to, and start its first sync. */
  public async confirmPending(tenantId: string, campaignId: string, userId: string, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const pending = await takePendingMailbox(trx, { tenantId, campaignId, userId, provider: 'google' }, id);
      if (!pending) throw pendingMailboxGoneError();
      await this.storeConnection(trx, { tenantId, campaignId, userId }, pending);
    });
  }

  /** Forget the mailbox the person signed in to. Cancelling one that is already gone changes nothing. */
  public async cancelPending(tenantId: string, campaignId: string, userId: string, id: string): Promise<void> {
    const pending = await takePendingMailbox(this.db, { tenantId, campaignId, userId, provider: 'google' }, id);
    if (pending) await this.revokeGrant(pending.refresh_token, pending.email, { tenantId, campaignId, stored: false });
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
      google_email: tokens.email,
      delta_link: NEEDS_FULL_SYNC,
      synced_at: null,
    } satisfies Insertable<GoogleOauthTokens>;

    await trx
      .insertInto('google_oauth_tokens')
      .values(row)
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'campaign_id']).doUpdateSet({
          user_id: row.user_id,
          access_token: row.access_token,
          refresh_token: row.refresh_token,
          expires_at: row.expires_at,
          google_email: row.google_email,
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
          type: 'google_sync',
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
    if (token === null) throw renewalFailedError('google');
    return token;
  }

  private async readOrRefreshToken(
    tenantId: string,
    campaignId: string,
    forceRefresh: boolean,
  ): Promise<string | null> {
    const row = await this.db
      .selectFrom('google_oauth_tokens')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();

    if (!row) {
      // PreconditionFailedError (412), not a plain Error: a plain Error maps to a 500 whose
      // message production replaces with a generic string, so the client could never tell
      // "nothing connected" apart from a real failure (the sync UI's reconnect prompt was dead).
      throw new PreconditionFailedError('No Google account is connected for this campaign.');
    }

    // Decrypt at the DB read boundary so the rest of this method works in plaintext.
    const storedRefreshToken = row.refresh_token;
    row.access_token = decryptSecret(row.access_token);
    row.refresh_token = decryptSecret(row.refresh_token);

    const isExpired = new Date(row.expires_at) < new Date(Date.now() + 60_000); // refresh 1 min early
    if (!isExpired && !forceRefresh) {
      return row.access_token;
    }

    // Refresh token
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      signal: AbortSignal.timeout(GOOGLE_OAUTH_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        refresh_token: row.refresh_token,
        grant_type: 'refresh_token',
      }),
    });

    if (!res.ok) {
      // The raw Google response stays in the server log only: a 412's message reaches the
      // client, so embedding `errorText` here would hand Google's error body to the browser.
      const errorText = await res.text();
      if (isGrantRevoked(res.status, errorText)) {
        await this.markNeedsReconnect(tenantId, campaignId, 'invalid_grant', storedRefreshToken);
        throw new MailboxReconnectRequiredError('google');
      }
      logger.error({ status: res.status, errorText }, 'Google token refresh failed');
      throw renewalFailedError('google');
    }

    const data: unknown = await res.json();
    const tokenData = isRecord(data) ? data : {};
    const newAccessToken = typeof tokenData['access_token'] === 'string' ? tokenData['access_token'] : '';
    const newExpiresIn = typeof tokenData['expires_in'] === 'number' ? tokenData['expires_in'] : 3600;
    const newExpiry = new Date(Date.now() + newExpiresIn * 1000);
    const newRefreshToken =
      typeof tokenData['refresh_token'] === 'string' ? tokenData['refresh_token'] : row.refresh_token;

    const saved = await this.db
      .updateTable('google_oauth_tokens')
      .set({
        access_token: encryptSecret(newAccessToken),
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

    return saved ? newAccessToken : null;
  }

  public async getConnectionStatus(
    tenantId: string,
    campaignId: string,
  ): Promise<{
    connected: boolean;
    googleEmail: string | null;
    syncedAt: Date | null;
    lastSyncError: string | null;
    lastSyncErrorAt: Date | null;
    needsReconnect: boolean;
  }> {
    const row = await this.db
      .selectFrom('google_oauth_tokens')
      .select(['google_email', 'synced_at', 'last_sync_error', 'last_sync_error_at'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();

    return {
      connected: !!row,
      googleEmail: row?.google_email ?? null,
      syncedAt: row?.synced_at ? new Date(row.synced_at) : null,
      lastSyncError: row?.last_sync_error ?? null,
      lastSyncErrorAt: row?.last_sync_error_at ? new Date(row.last_sync_error_at) : null,
      needsReconnect: row?.last_sync_error === RECONNECT_REQUIRED,
    };
  }

  public async disconnect(tenantId: string, campaignId: string): Promise<void> {
    await this.revokeAtGoogle(tenantId, campaignId);
    await this.db
      .deleteFrom('google_oauth_tokens')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .execute();
  }

  /**
   * Ask Google to withdraw pplCRM's access to the mailbox being disconnected, so the permission does
   * not stay in the user's Google account after the tokens are deleted here. Best effort: a failure
   * is logged and the disconnect goes ahead.
   *
   * Google withdraws the whole grant (every token pplCRM holds for that Google account), so nothing
   * is sent while another connection, in any workspace, uses the same address: revoking would break
   * that connection too.
   */
  private async revokeAtGoogle(tenantId: string, campaignId: string): Promise<void> {
    const row = await this.db
      .selectFrom('google_oauth_tokens')
      .select(['refresh_token', 'google_email'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();
    if (row) await this.revokeGrant(row.refresh_token, row.google_email, { tenantId, campaignId, stored: true });
  }

  /** `stored`: the grant is the one of this campaign's connection, which therefore does not count as another use. */
  private async revokeGrant(
    refreshToken: string,
    address: string | null,
    mailbox: { tenantId: string; campaignId: string; stored: boolean },
  ): Promise<void> {
    const { tenantId, campaignId } = mailbox;
    try {
      if (!refreshToken) return;
      if (address && (await this.addressUsedElsewhere(address, mailbox))) return;

      const res = await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        signal: AbortSignal.timeout(GOOGLE_REVOKE_TIMEOUT_MS),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: decryptSecret(refreshToken) }),
      });
      // 400 invalid_token means the grant is already gone, which is the outcome we want.
      if (!res.ok && res.status !== HTTP_BAD_REQUEST) {
        logger.warn({ status: res.status, tenantId, campaignId }, 'Google grant revoke failed');
      }
    } catch (err) {
      logger.warn({ err, tenantId, campaignId }, 'Google grant revoke failed');
    }
  }

  /** Whether another stored connection (any workspace, any campaign) uses `address`. Returns only a yes/no. */
  private async addressUsedElsewhere(
    address: string,
    { tenantId, campaignId, stored }: { tenantId: string; campaignId: string; stored: boolean },
  ): Promise<boolean> {
    const other = await runAcrossTenants(() => {
      // Deliberately across workspaces: the grant Google would withdraw is shared by every connection
      // of this Google account, whichever workspace made it. Only the existence of a row is read.
      // eslint-disable-next-line local/no-unscoped-db-query
      const sameAddress = this.db
        .selectFrom('google_oauth_tokens')
        .select('id')
        .where('google_email', '=', address.toLowerCase());
      if (!stored) return sameAddress.executeTakeFirst();
      return sameAddress
        .where((eb) => eb.or([eb('tenant_id', '!=', tenantId), eb('campaign_id', '!=', campaignId)]))
        .executeTakeFirst();
    });
    return !!other;
  }

  public async saveDeltaLink(tenantId: string, campaignId: string, deltaLink: string): Promise<void> {
    await this.db
      .updateTable('google_oauth_tokens')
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
      .updateTable('google_oauth_tokens')
      .set({ last_sync_error: RECONNECT_REQUIRED, last_sync_error_at: new Date(), updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('last_sync_error', 'is distinct from', RECONNECT_REQUIRED);
    if (refreshToken !== undefined) query = query.where('refresh_token', '=', refreshToken);
    const marked = await query.returning('google_email').executeTakeFirst();
    if (marked) {
      const address = marked.google_email;
      await reportReconnectRequired(this.db, { provider: 'google', tenantId, campaignId, reason, address });
    }
  }

  /** Keeps {@link RECONNECT_REQUIRED}: another failure does not make the mailbox usable again. */
  public async recordSyncError(tenantId: string, campaignId: string, error: string): Promise<void> {
    await this.db
      .updateTable('google_oauth_tokens')
      .set({ last_sync_error: error, last_sync_error_at: new Date(), updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('last_sync_error', 'is distinct from', RECONNECT_REQUIRED)
      .execute();
  }

  public async getDeltaLink(tenantId: string, campaignId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('google_oauth_tokens')
      .select('delta_link')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();
    return row?.delta_link ?? null;
  }

  public async resetDeltaLink(tenantId: string, campaignId: string): Promise<void> {
    await this.db
      .updateTable('google_oauth_tokens')
      .set({ delta_link: NEEDS_FULL_SYNC, updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .execute();
  }
}
