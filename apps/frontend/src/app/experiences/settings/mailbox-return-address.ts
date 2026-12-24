/** What the mailbox sign-in callback adds to the address it returns to (backend google-/ms-callback.route.ts). */
const RESULT_PARAMS = ['google_connected', 'google_error', 'ms_connected', 'ms_error'] as const;

/**
 * The address of this page for the way back from a mailbox sign-in, without the result of an earlier
 * one. The callback adds its result to this address, so an old result would come back beside the new one.
 */
export function mailboxReturnAddress(): string {
  const { pathname, search } = window.location;
  const params = new URLSearchParams(search);
  for (const name of RESULT_PARAMS) params.delete(name);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}
