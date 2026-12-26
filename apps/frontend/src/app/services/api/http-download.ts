import type { TokenService } from './token-service';
import { tokenAfterRefusal } from './trpc-refreshlink';

const HTTP_UNAUTHORIZED = 401;

/**
 * Download a protected file by fetching it with an Authorization header and
 * saving the resulting blob via a temporary object URL. Keeps the auth token
 * out of the URL, where it would leak into browser history, proxy/server
 * logs, and Referer headers.
 *
 * The request does not go through the tRPC client, which renews an expired token on its own, so a
 * token the server refuses is renewed here and the request is sent once more.
 */
export async function downloadWithAuthHeader(url: string, tokenSvc: TokenService, filename: string): Promise<void> {
  const token = tokenSvc.getAuthToken();
  let res = await fetchWithToken(url, token);
  if (res.status === HTTP_UNAUTHORIZED && token) {
    const renewed = await tokenAfterRefusal(tokenSvc, token);
    if (renewed) res = await fetchWithToken(url, renewed);
  }
  if (!res.ok) {
    throw new Error(`We couldn’t download the file (error ${res.status}). Try again.`);
  }
  saveBlob(await res.blob(), filename);
}

function fetchWithToken(url: string, token: string | null): Promise<Response> {
  return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
}

/** Save a blob to the person's device under `filename`. */
export function saveBlob(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Revoke on a delay: Safari can still be streaming the blob into the
  // download when click() returns, and revoking immediately truncates it.
  setTimeout(() => URL.revokeObjectURL(objectUrl), OBJECT_URL_REVOKE_DELAY_MS);
}

const OBJECT_URL_REVOKE_DELAY_MS = 10_000;
