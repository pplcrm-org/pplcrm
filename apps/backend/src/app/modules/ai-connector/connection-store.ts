import { createHash, timingSafeEqual } from 'crypto';

import { generateToken, hashToken } from '../../lib/token-hash';

/**
 * Sign-in requests, codes and tokens of the AI connector.
 *
 * SPIKE ONLY: they live in this process, so a restart disconnects everyone and a second API process
 * does not know them. The real version stores the same records in the database
 * (docs/spec/ai-connector.md, "Data"). Codes and tokens are kept only as hashes, as they will be there.
 */

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const REQUEST_TTL_MS = 10 * MINUTE_MS;
const CODE_TTL_MS = MINUTE_MS;
export const ACCESS_TTL_MS = 30 * MINUTE_MS;
const REFRESH_TTL_MS = 30 * DAY_MS;
/** A client whose refresh answer was lost sends the old token again. After this it counts as stolen. */
const REFRESH_REUSE_GRACE_MS = MINUTE_MS;
const MAX_ENTRIES = 1000;

export interface AuthorizationRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | undefined;
  codeChallenge: string;
}

export interface ConnectionOwner {
  tenantId: string;
  userId: string;
}

interface StoredCode {
  request: AuthorizationRequest;
  owner: ConnectionOwner;
  /** Set once the code was exchanged. A second exchange ends that connection. */
  connectionId: string | null;
}

interface Connection extends ConnectionOwner {
  id: string;
  clientId: string;
}

interface StoredRefresh {
  connectionId: string;
  replacedAt: number | null;
}

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
}

/** A map whose entries end by themselves. When it is full, the oldest entry makes room. */
class ExpiringMap<T> {
  private readonly entries = new Map<string, { value: T; until: number }>();

  constructor(private readonly ttlMs: number) {}

  public set(key: string, value: T): void {
    const now = Date.now();
    for (const [stored, entry] of this.entries) {
      if (entry.until <= now || this.entries.size >= MAX_ENTRIES) this.entries.delete(stored);
    }
    this.entries.set(key, { value, until: now + this.ttlMs });
  }

  public get(key: string): T | null {
    const entry = this.entries.get(key);
    return entry && entry.until > Date.now() ? entry.value : null;
  }

  public delete(key: string): void {
    this.entries.delete(key);
  }

  public clear(): void {
    this.entries.clear();
  }
}

export class ConnectionStore {
  private readonly requests = new ExpiringMap<AuthorizationRequest>(REQUEST_TTL_MS);
  private readonly codes = new ExpiringMap<StoredCode>(CODE_TTL_MS);
  private readonly connections = new ExpiringMap<Connection>(REFRESH_TTL_MS);
  private readonly accessTokens = new ExpiringMap<string>(ACCESS_TTL_MS);
  private readonly refreshTokens = new ExpiringMap<StoredRefresh>(REFRESH_TTL_MS);

  /** Keeps what the app asked for while the person decides. Returns the id for the approval page. */
  public addRequest(request: AuthorizationRequest): string {
    const id = generateToken();
    this.requests.set(id, request);
    return id;
  }

  public getRequest(id: string): AuthorizationRequest | null {
    return this.requests.get(id);
  }

  /** Reads a request and ends it, so one approval cannot be used twice. */
  public takeRequest(id: string): AuthorizationRequest | null {
    const request = this.requests.get(id);
    this.requests.delete(id);
    return request;
  }

  public issueCode(request: AuthorizationRequest, owner: ConnectionOwner): string {
    const code = generateToken();
    this.codes.set(hashToken(code), { request, owner, connectionId: null });
    return code;
  }

  /** Exchanges a code for tokens, or returns null when any part of the proof is wrong. */
  public redeemCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  }): IssuedTokens | null {
    const stored = this.codes.get(hashToken(input.code));
    if (!stored) return null;
    if (stored.connectionId !== null) {
      this.disconnect(stored.connectionId);
      return null;
    }
    const { request, owner } = stored;
    if (request.clientId !== input.clientId || request.redirectUri !== input.redirectUri) return null;
    if (!matchesChallenge(input.codeVerifier, request.codeChallenge)) return null;

    const connection: Connection = { id: generateToken(), clientId: request.clientId, ...owner };
    stored.connectionId = connection.id;
    this.connections.set(connection.id, connection);
    return this.issueTokens(connection.id);
  }

  /** Replaces a refresh token. An old one that comes back late ends the whole connection. */
  public refresh(input: { refreshToken: string; clientId: string }): IssuedTokens | null {
    const stored = this.refreshTokens.get(hashToken(input.refreshToken));
    if (!stored) return null;
    const connection = this.connections.get(stored.connectionId);
    if (connection?.clientId !== input.clientId) return null;
    if (stored.replacedAt !== null && Date.now() - stored.replacedAt > REFRESH_REUSE_GRACE_MS) {
      this.disconnect(connection.id);
      return null;
    }
    stored.replacedAt ??= Date.now();
    // Set again, so a connection lasts 30 days from its last use.
    this.connections.set(connection.id, connection);
    return this.issueTokens(connection.id);
  }

  public findByAccessToken(accessToken: string): Connection | null {
    const connectionId = this.accessTokens.get(hashToken(accessToken));
    return connectionId === null ? null : this.connections.get(connectionId);
  }

  /** Ends the connection that an access or refresh token belongs to. Unknown tokens are ignored. */
  public revokeToken(token: string, clientId: string): void {
    const hash = hashToken(token);
    const connectionId = this.accessTokens.get(hash) ?? this.refreshTokens.get(hash)?.connectionId ?? null;
    if (connectionId === null || this.connections.get(connectionId)?.clientId !== clientId) return;
    this.disconnect(connectionId);
  }

  /** Every token is checked against its connection, so removing that is enough. */
  public disconnect(connectionId: string): void {
    this.connections.delete(connectionId);
  }

  public clear(): void {
    this.requests.clear();
    this.codes.clear();
    this.connections.clear();
    this.accessTokens.clear();
    this.refreshTokens.clear();
  }

  private issueTokens(connectionId: string): IssuedTokens {
    const accessToken = generateToken();
    const refreshToken = generateToken();
    this.accessTokens.set(hashToken(accessToken), connectionId);
    this.refreshTokens.set(hashToken(refreshToken), { connectionId, replacedAt: null });
    return { accessToken, refreshToken };
  }
}

/** PKCE with S256: only the app that started the sign-in knows the verifier. */
function matchesChallenge(verifier: string, challenge: string): boolean {
  const expected = Buffer.from(challenge);
  const actual = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export const connectionStore = new ConnectionStore();
