import type { Location } from '@angular/common';

/**
 * Shows another path for the page on screen without opening a page. The rest of the address, such as
 * the open tab, stays.
 *
 * It keeps the state of the history entry. The router stores the entry's number there, and needs it
 * to put the browser back when Back is pressed and the user then chooses "Keep editing".
 */
export function replaceAddress(location: Location, path: string): void {
  const [, query] = location.path().split('?');
  location.replaceState(path, query ?? '', location.getState());
}
