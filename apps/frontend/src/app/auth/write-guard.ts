import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';

import { AuthService } from './auth-service';

/** The last part of an address that opens a form: /people/add, /people/7/edit, /imports/new, /canvassing/assign. */
const FORM_ADDRESS = /\/(?:add|assign|edit|new)$/;

/**
 * For the pages that only create or change something. A Viewer is sent to the list or the record the
 * form belongs to, with the reason, instead of filling in a form the server then refuses.
 *
 * An address that opens no form passes, so the guard can sit on a route that serves both.
 */
export const writeGuard: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const canWrite = inject(CAN_WRITE);
  const router = inject(Router);
  const alerts = inject(AlertService);

  const [path = ''] = state.url.split(/[?#]/);
  if (!FORM_ADDRESS.test(path)) return true;
  if (!auth.getUser()) await auth.getCurrentUser();
  // Someone who is not signed in is sent to sign in by the guard of the page around this one.
  if (!auth.getUser() || canWrite()) return true;

  alerts.showInfo('Viewers can look at records but not change them.');
  return router.parseUrl(path.replace(FORM_ADDRESS, ''));
};
