/**
 * Leaving the application when a session ends.
 *
 * Dozens of root services hold data loaded for the signed-in account (inbox, workspace settings,
 * campaigns, query caches, kept-alive pages). Resetting each one at sign-out relies on nobody
 * forgetting the next one, so a session instead ends by loading a new document: everything in
 * memory goes with the old one. It also skips the router's unsaved-changes guards, which would
 * otherwise let a user stay on a page whose session is already closed.
 */

/** Why the previous document's session ended. Decides what the sign-in page says. */
export type SessionEndReason =
  /** The user asked and the server confirmed. Nothing to explain. */
  | 'signed-out'
  /** The user left while the server was unreachable, so the session is still open over there. */
  | 'signed-out-on-device'
  /** The server said the session is gone. */
  | 'expired';

const SESSION_END_KEY = 'pc-session-end';
const SIGN_IN_URL = '/signin';

/** The one call jsdom cannot perform, behind an object so specs can replace it. */
export const documentLocation = {
  replace(url: string): void {
    window.location.replace(url);
  },
};

let leaving = false;
let replacing = false;

/** True once this document is on its way out by the app's own choice, so nothing may hold it back. */
export function isReplacingDocument(): boolean {
  return replacing;
}

/**
 * Load the sign-in page as a new document, telling it why through sessionStorage.
 *
 * Only the first call counts. Requests still in flight when the session ends come back as 401s,
 * and they must neither restart the page load nor overwrite the reason.
 */
export function leaveForSignIn(reason: SessionEndReason): void {
  if (leaving) return;
  leaving = true;
  try {
    sessionStorage.setItem(SESSION_END_KEY, reason);
  } catch {
    // No storage: the sign-in page still loads, only without the explanation.
  }
  replaceDocument(SIGN_IN_URL);
}

/**
 * Replace this document with a new one at `url`.
 *
 * Browsers may keep the old document frozen and show it again on Back, with all its data. If that
 * happens, it leaves again straight away.
 */
export function replaceDocument(url: string): void {
  replacing = true;
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) documentLocation.replace(SIGN_IN_URL);
  });
  documentLocation.replace(url);
}

/** Why the previous document ended, or null for an ordinary page load. Reading it removes it. */
export function takeSessionEndReason(): SessionEndReason | null {
  try {
    const stored = sessionStorage.getItem(SESSION_END_KEY);
    sessionStorage.removeItem(SESSION_END_KEY);
    return isSessionEndReason(stored) ? stored : null;
  } catch {
    return null;
  }
}

function isSessionEndReason(value: string | null): value is SessionEndReason {
  return value === 'signed-out' || value === 'signed-out-on-device' || value === 'expired';
}
