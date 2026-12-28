import type { CanActivateFn } from '@angular/router';
import { helpUrl } from '@common';

import { documentLocation } from './session-end';

/** Help is on the website. Bookmarks and old links to `/help` and `/help/:id` in the app continue to the same article. */
export const helpRedirect: CanActivateFn = (route) => {
  documentLocation.replace(helpUrl(route.paramMap.get('id') ?? ''));
  return false;
};
