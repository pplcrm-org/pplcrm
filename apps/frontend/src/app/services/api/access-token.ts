interface JwtPayload {
  exp?: number;
  /** When the server issued the token, in whole seconds. */
  iat?: number;
  tenant_id?: string;
  user_id?: string;

  [key: string]: unknown;
}

/** The user and workspace a token was issued for, or null when it does not say. */
export function accountOf(token: string | null | undefined): string | null {
  const payload = token ? parseJwt(token) : null;
  return payload?.user_id && payload.tenant_id ? `${payload.tenant_id}:${payload.user_id}` : null;
}

/**
 * True when both tokens belong to the same known account and the server issued `candidate` in a
 * later second than `current`. Each renewal retires the session of an earlier token, so the latest
 * one is the one to keep.
 */
export function isNewerForSameAccount(candidate: string | null, current: string | null): boolean {
  const account = accountOf(candidate);
  if (!account || account !== accountOf(current)) return false;
  return issuedAt(candidate) > issuedAt(current);
}

export function isTokenExpired(token: string | null | undefined, leewaySeconds = 30): boolean {
  if (!token) return true;

  const payload = parseJwt(token);
  if (!payload?.exp) return true;

  const now = Math.floor(Date.now() / 1000);
  return payload.exp < now + leewaySeconds;
}

/**
 * Like {@link isNewerForSameAccount}, but a token from the same second counts too. Issue times are
 * whole seconds, and a token another tab just sent was issued after the one it was sent to replace.
 */
export function isAtLeastAsNewForSameAccount(candidate: string | null, current: string | null): boolean {
  const account = accountOf(candidate);
  if (!account || account !== accountOf(current)) return false;
  return issuedAt(candidate) >= issuedAt(current);
}

function issuedAt(token: string | null): number {
  return (token ? parseJwt(token)?.iat : undefined) ?? 0;
}

function parseJwt(token: string): JwtPayload | null {
  try {
    const [, payload = ''] = token.split('.');
    // JWT payloads are base64url-encoded and unpadded; atob only accepts
    // standard base64, so convert the alphabet and restore padding first.
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    return JSON.parse(atob(padded)) as JwtPayload;
  } catch {
    return null;
  }
}
