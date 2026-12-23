import type { Location } from '@angular/common';

/**
 * Shows another address for the page on screen without opening a page.
 *
 * It keeps the state of the history entry. The router stores the entry's number there, and needs it
 * to put the browser back when Back is pressed and the user then chooses "Keep editing".
 */
export function replaceAddress(location: Location, url: string): void {
  location.replaceState(url, '', location.getState());
}
