import { Service, signal } from '@angular/core';

import type {
  CompanionAccessKind,
  CompanionAccessPayload,
  CompanionApprovalPayload,
  CompanionJoinAttachResult,
  CompanionJoinStartResult,
  CompanionJoinStartType,
  CompanionOrganizerPayload,
  CompanionVerifyChannel,
  CompanionVerifyConfirmResult,
  CompanionVerifyKind,
  CompanionVerifyStartResult,
} from '@common/companion';

import { SIGN_OFF_TIMEOUT_MS, request } from '../offline/request';
import { deleteTurfCopy, purgeTurfCopy } from '../offline/turf-copy';

/**
 * The companion device session + access-gate API client. All calls are
 * relative `/api` REST (dev proxy / same-domain prod) — this app never uses
 * tRPC. The session token lives in localStorage so the volunteer stays
 * verified across visits on the same phone; it is sent on every companion
 * data request via the X-Companion-Session header.
 */

const SESSION_KEY = 'pc-companion-session';

export class CompanionApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

/** Answers that are about the link itself. Anything else that is not a 200 says nothing about it. */
const LINK_REFUSED_STATUSES: readonly number[] = [403, 404, 410];

/** True when a decision was refused because the link stopped working after the page was opened. */
export function isLinkRefused(err: unknown): boolean {
  return err instanceof CompanionApiError && LINK_REFUSED_STATUSES.includes(err.status);
}

/** Read a link page. A failure that says nothing about the link is 'unreachable', never 'dead'. */
async function readLink<T>(path: string): Promise<T | { state: 'dead' } | CompanionAccessUnreachable> {
  try {
    const res = await request(path);
    if (res.ok) return res.body as T;
    return { state: LINK_REFUSED_STATUSES.includes(res.status) ? 'dead' : 'unreachable' };
  } catch {
    return { state: 'unreachable' };
  }
}

/**
 * Client-side marker for "couldn't reach the server". Distinct from the
 * backend's authoritative 'dead': the access endpoint answers 200 for every
 * resolved outcome (including `{ state: 'dead' }`), so a non-ok response (edge
 * 503 during a deploy, 429 rate limit, proxy 5xx) or a network throw is a
 * transient failure on a phone with poor signal, never proof the link is dead.
 */
export interface CompanionAccessUnreachable {
  state: 'unreachable';
}

export type CompanionAccessResult = CompanionAccessPayload | CompanionAccessUnreachable;

interface StoredSession {
  token: string;
  expiresAt: string;
}

function readStoredSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (typeof parsed.token !== 'string' || typeof parsed.expiresAt !== 'string') return null;
    if (new Date(parsed.expiresAt) <= new Date()) return null;
    return { token: parsed.token, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = res.body;
  if (!res.ok) {
    const message =
      payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : 'Something went wrong. Try again.';
    throw new CompanionApiError(message, res.status);
  }
  return payload as T;
}

@Service()
export class CompanionSessionService {
  /** Current device-session token (null until verified on this device). */
  public readonly sessionToken = signal<string | null>(readStoredSession()?.token ?? null);

  constructor() {
    // Runs whenever the app opens, on any of its pages: a turf copy never outlives its session
    // or its 24 hours just because nobody reopened the turf itself.
    if (this.sessionToken() == null) deleteTurfCopy();
    else purgeTurfCopy();
  }

  /**
   * Forget the session on THIS browser, and the turf copy that came with it. Unsent results
   * stay. Does not revoke the session — see `endSession`.
   *
   * This is the right call when the server has already told us the session is dead
   * (a 401/403 on a data request), where asking it to revoke would be noise.
   */
  public clearSession(): void {
    deleteTurfCopy();
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch {
      // Storage is blocked, so the session was never stored.
    }
    this.sessionToken.set(null);
  }

  /**
   * End the shift on this device: forget the session here, then revoke it server-side.
   *
   * Both halves matter. Dropping the localStorage key alone leaves the token valid for its
   * full 30-day life, so a copied token — or a restored browser profile — is back inside the
   * turf. The local half comes first, because a volunteer handing a phone back cannot wait on
   * a weak signal.
   *
   * `first` is anything that still needs the session on the server; it is revoked after that.
   */
  public async endSession(first?: Promise<unknown>): Promise<void> {
    const token = this.sessionToken();
    const headers = this.headers();
    this.clearSession();
    if (!token) return;
    try {
      await first;
      await request('/api/companion/session/end', { method: 'POST', headers }, SIGN_OFF_TIMEOUT_MS);
    } catch {
      // Offline or unreachable — the session still expires on its own, and the local clear
      // above is what this device can honestly promise right now.
    }
  }

  /**
   * Resolve what the gate should render for this link. Only a 200 body may
   * declare a link dead; any non-ok response or network failure comes back as
   * the transient 'unreachable' state so the gate can retry instead of showing
   * the dead-link screen.
   */
  public async getAccess(kind: CompanionAccessKind, token: string | null): Promise<CompanionAccessResult> {
    // 'session' carries no token — the X-Companion-Session header is the whole request.
    const params = new URLSearchParams(token ? { kind, token } : { kind });
    try {
      const res = await request(`/api/companion/access?${params}`, { headers: this.headers() });
      if (!res.ok) return { state: 'unreachable' };
      return res.body as CompanionAccessPayload;
    } catch {
      return { state: 'unreachable' };
    }
  }

  /**
   * Introduce yourself after scanning a join QR.
   *
   * Returns a one-shot `claim` that stands in for the capability link this path never
   * had — the code names an organization, the claim names the person we just matched or
   * created. Verification then runs exactly as it does for a link.
   */
  public joinStart(input: CompanionJoinStartType): Promise<CompanionJoinStartResult> {
    return post<CompanionJoinStartResult>('/api/companion/join/start', input);
  }

  /**
   * An approved volunteer opened a join link: ask the server to place them on the
   * turf the code names (a no-op if they're already on it) and say which turf to
   * open. Every failure resolves to null — the caller falls back to the session-first
   * shell, whose picker explains itself.
   */
  public async joinAttach(code: string): Promise<string | null> {
    return (await this.joinAttachResult(code))?.turf_id ?? null;
  }

  /** The same request, with everything the server said: an event's check-in code names no turf. */
  public async joinAttachResult(code: string): Promise<CompanionJoinAttachResult | null> {
    try {
      const res = await request('/api/companion/join/attach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.headers() },
        body: JSON.stringify({ code }),
      });
      return res.ok ? (res.body as CompanionJoinAttachResult) : null;
    } catch {
      return null;
    }
  }

  /** What an admin sees before tapping approve, straight from an SMS with no session. */
  public getApproval(token: string): Promise<CompanionApprovalPayload | CompanionAccessUnreachable> {
    return readLink<CompanionApprovalPayload>(`/api/companion/approve/${encodeURIComponent(token)}`);
  }

  public actOnApproval(token: string, decision: 'approve' | 'decline'): Promise<CompanionApprovalPayload> {
    return post<CompanionApprovalPayload>(`/api/companion/approve/${encodeURIComponent(token)}`, { decision });
  }

  /**
   * The organizer's launch page — the join QR plus everyone who has scanned it.
   */
  public getOrganizerPage(token: string): Promise<CompanionOrganizerPayload | CompanionAccessUnreachable> {
    return readLink<CompanionOrganizerPayload>(`/api/companion/organizer/${encodeURIComponent(token)}`);
  }

  public decideOnOrganizerPage(
    token: string,
    volunteerId: string,
    decision: 'approve' | 'decline',
  ): Promise<CompanionOrganizerPayload> {
    return post<CompanionOrganizerPayload>(`/api/companion/organizer/${encodeURIComponent(token)}/decide`, {
      volunteer_id: volunteerId,
      decision,
    });
  }

  /** Headers to attach to every companion data request. */
  public headers(): Record<string, string> {
    const token = this.sessionToken();
    return token ? { 'X-Companion-Session': token } : {};
  }

  public saveSession(token: string, expiresAt: string): void {
    // A copy saved under an earlier session belongs to whoever held that one.
    if (token !== this.sessionToken()) deleteTurfCopy();
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ token, expiresAt } satisfies StoredSession));
    } catch {
      // Full or blocked storage: the volunteer is signed in until this page closes.
    }
    this.sessionToken.set(token);
  }

  public async verifyConfirm(
    kind: CompanionVerifyKind,
    token: string,
    code: string,
  ): Promise<CompanionVerifyConfirmResult> {
    const result = await post<CompanionVerifyConfirmResult>('/api/companion/verify/confirm', { kind, token, code });
    this.saveSession(result.sessionToken, result.expiresAt);
    return result;
  }

  public async verifyStart(
    kind: CompanionVerifyKind,
    token: string,
    channel: CompanionVerifyChannel,
  ): Promise<CompanionVerifyStartResult> {
    return post<CompanionVerifyStartResult>('/api/companion/verify/start', { kind, token, channel });
  }
}
