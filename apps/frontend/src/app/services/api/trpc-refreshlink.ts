import type { Router } from '@angular/router';
import type { TRPCLink } from '@trpc/client';
import { type Operation, TRPCClientError, createTRPCClient, httpLink } from '@trpc/client';
import { type Observer, type Unsubscribable, observable } from '@trpc/server/observable';
import superjson from 'superjson';

import type { TRPCRouter } from '../../../../../backend/src/app/modules/trpc';
import { environment } from '../../../environments/environment';
import { isCurrentRoutePublic } from '../../routing/public-routes';
import { leaveForSignIn } from '../../routing/session-end';
import { discardSignedInUser } from '../error.service';
import { accountOf, isNewerForSameAccount, isTokenExpired } from './access-token';
import type { TokenService } from './token-service';

type NextLink = (op: Operation) => ObservableLike;

/* ------------------------------------------------------------------ */
/* Local helper types                                                 */
/* ------------------------------------------------------------------ */
type ObservableLike<T = unknown, E = unknown> = {
  subscribe(args: Observer<T, E>): Unsubscribable;
};

/* ------------------------------------------------------------------ */
/* Core helpers                                                       */
/* ------------------------------------------------------------------ */

function forwardOp(op: Operation, next: NextLink, observer: Observer<unknown, unknown>): void {
  next(op).subscribe({
    next: (value) => observer.next(value),
    error: (err) => observer.error(err),
    complete: () => observer.complete(),
  });
}

let activeRefreshPromise: Promise<string> | null = null;

/**
 * Mint a fresh access token from the HttpOnly refresh cookie (SECURITY-REVIEW.md 2.1). No token is
 * read from JS/storage — the browser attaches the cookie because the refresh client sends
 * credentials. Concurrent callers share one in-flight request. Rejects if the cookie is missing or
 * the session is gone.
 *
 * The cookie is shared by every tab, so after another tab signs in as somebody else it mints a
 * token for that account. This page still shows the previous account, so the token is refused and
 * reported the way a dead session is: for the account on screen, that is what happened.
 */
function performRefresh(tokenSvc: TokenService): Promise<string> {
  if (activeRefreshPromise) return activeRefreshPromise;

  const startingToken = tokenSvc.getAuthToken();
  const currentAccount = accountOf(startingToken);

  activeRefreshPromise = (async () => {
    try {
      const payload = await trpcRetryClient.auth.renewAuthToken.mutate().catch((err: unknown) => {
        // Another tab may have sent a newer token while this renewal was failing.
        const received = tokenSvc.getAuthToken();
        if (received && isNewerForSameAccount(received, startingToken)) return { auth_token: received };
        throw err;
      });
      const renewedAccount = accountOf(payload.auth_token);
      if (currentAccount && renewedAccount && currentAccount !== renewedAccount) throw accountChangedError();
      // Or a token newer than the one this renewal returned.
      const held = tokenSvc.getAuthToken();
      if (held && isNewerForSameAccount(held, payload.auth_token)) return held;
      tokenSvc.setAuthToken(payload.auth_token);
      return payload.auth_token;
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

/**
 * Attempt a silent re-auth on a cold page load: the in-memory access token is gone but the refresh
 * cookie may still be valid. Returns the new token, or null for a genuine guest. Never throws:
 * `onError` receives the failure, for a caller that must tell "no session" from "no answer".
 */
export async function silentRefresh(tokenSvc: TokenService, onError?: (err: unknown) => void): Promise<string | null> {
  try {
    return await performRefresh(tokenSvc);
  } catch (err) {
    onError?.(err);
    tokenSvc.clearAll();
    return null;
  }
}

/**
 * For a request sent outside the tRPC client whose token the server refused: the token to send it
 * with once more. That is the token another request or tab renewed meanwhile, otherwise one renewed
 * now. Null when no token could be had. The next tRPC call finds out whether the session is gone.
 */
export async function tokenAfterRefusal(tokenSvc: TokenService, refused: string): Promise<string | null> {
  const held = tokenSvc.getAuthToken();
  if (held && held !== refused && accountOf(held) === accountOf(refused)) return held;
  return performRefresh(tokenSvc).catch(() => null);
}

async function getValidAuthToken(tokenSvc: TokenService): Promise<string | null> {
  const authToken = tokenSvc.getAuthToken();
  // No in-memory token → treat as guest. Startup already ran silentRefresh, so we don't re-probe the
  // refresh endpoint on every guest request.
  if (!authToken) return null;

  // Still valid → use it. Expired → swap it for a fresh one via the refresh cookie.
  return isTokenExpired(authToken) ? performRefresh(tokenSvc) : authToken;
}

function handleRefreshFailure(
  err: unknown,
  tokenSvc: TokenService,
  router: Router,
  observer: Observer<unknown, unknown>,
): void {
  // Only an UNAUTHORIZED from the refresh endpoint proves the session is gone (real sign-out /
  // revocation). Anything else — backend down, offline, edge 503, a storage hiccup — says nothing
  // about the session, so keep the tokens and let the next request retry the refresh; signing the
  // user out during an outage would strand them on a sign-in form that can't work either.
  if (isUnauthorizedError(err)) {
    tokenSvc.clearAll();
    // The refresh endpoint itself said the session is gone, so the signed-in user this app is
    // still holding is stale. Clearing it is what lets /signin actually show: left set, the login
    // guard treats the dead session as a live one and redirects back into the app.
    discardSignedInUser();
    // Don't evict a guest from a legitimately public page (reset link, public form, etc.) just
    // because a stale token's refresh failed — surface the error instead.
    if (!isCurrentRoutePublic(router.url)) {
      leaveForSignIn('expired');
    }
  }
  observer.error(err instanceof TRPCClientError ? err : new TRPCClientError(String(err)));
}

function isUnauthorizedError(err: unknown): boolean {
  if (!(err instanceof TRPCClientError)) return false;
  const data = err.data as { code?: string } | null | undefined;
  return data?.code === 'UNAUTHORIZED';
}

/** Sign-in must never be transparently retried — a failed attempt bumps rate-limit counters. */
function isSignInPath(path: string): boolean {
  return path === 'signIn' || path.endsWith('.signIn');
}

function accountChangedError(): TRPCClientError<TRPCRouter> {
  const message = 'Another account signed in from this browser.';
  return TRPCClientError.from<TRPCRouter>({
    error: { message, code: -32001, data: { code: 'UNAUTHORIZED', httpStatus: 401 } },
  });
}

/**
 * Send an authenticated call. If the server rejects the token with UNAUTHORIZED, the session behind
 * it is usually gone because another tab's renewal rotated it away:
 * - a different token for the same account is held by now (from another tab, or from a renewal by
 *   another call): retry with that one;
 * - otherwise renew once from the shared refresh cookie and retry.
 * Only when that renewal itself comes back UNAUTHORIZED (real sign-out / revocation) do we clear
 * tokens and leave for /signin. Retrying is safe: the auth gate rejects before the resolver runs,
 * so the original call never executed.
 */
function sendWithRetry(
  op: Operation,
  next: NextLink,
  observer: Observer<unknown, unknown>,
  tokenSvc: TokenService,
  router: Router,
  renewed = false,
): void {
  const usedToken = tokenSvc.getAuthToken();
  next(op).subscribe({
    next: (value) => observer.next(value),
    complete: () => observer.complete(),
    error: (err) => {
      if (!isUnauthorizedError(err) || isSignInPath(op.path)) {
        observer.error(err);
        return;
      }
      const held = tokenSvc.getAuthToken();
      if (held && held !== usedToken && accountOf(held) === accountOf(usedToken)) {
        sendWithRetry(op, next, observer, tokenSvc, router, renewed);
        return;
      }
      if (renewed) {
        observer.error(err);
        return;
      }
      performRefresh(tokenSvc)
        .then(() => sendWithRetry(op, next, observer, tokenSvc, router, true))
        // Judge by the refresh's own failure, not the original UNAUTHORIZED: a refresh
        // that died on the network must not sign the user out.
        .catch((refreshErr: unknown) => handleRefreshFailure(refreshErr, tokenSvc, router, observer));
    },
  });
}

/* ------------------------------------------------------------------ */
/* Public TRPC link                                                   */
/* ------------------------------------------------------------------ */

export function refreshLink(tokenSvc: TokenService, router: Router): TRPCLink<TRPCRouter> {
  return () => {
    return ({ op, next }: { op: Operation; next: NextLink }) =>
      observable<unknown, unknown>((observer) => {
        void (async () => {
          try {
            const authToken = await getValidAuthToken(tokenSvc);

            // Guest user — just forward.
            if (!authToken) {
              forwardOp(op, next, observer);
              return;
            }

            // Authenticated user — forward with the (possibly renewed) token.
            sendWithRetry(op, next, observer, tokenSvc, router);
          } catch (err) {
            handleRefreshFailure(err, tokenSvc, router, observer);
          }
        })();

        // No teardown logic needed.
        return;
      });
  };
}

/* ------------------------------------------------------------------ */
/* Dedicated client for token refreshes only                          */
/* ------------------------------------------------------------------ */
const trpcRetryClient = createTRPCClient<TRPCRouter>({
  links: [
    httpLink({
      url: environment.apiUrl,
      transformer: superjson,
      // Send the HttpOnly refresh cookie with the renew call.
      fetch: (input, init) => globalThis.fetch(input, { ...init, credentials: 'include' }),
    }),
  ],
});
