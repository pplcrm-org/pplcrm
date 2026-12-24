import { inject } from '@angular/core';
import type { CanActivateFn } from '@angular/router';
import { Router } from '@angular/router';

import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { mayOpenApp } from '../auth-utils';

export const loginGuard: CanActivateFn = () => {
  const user = inject(AuthService).getUser();

  // Only a user whom authGuard lets into the app shell is sent to /dashboard. A new account with an
  // unverified email must be allowed to stay on /signin to see the "verify your
  // email" state: redirecting them to /dashboard bounces off authGuard (which kicks unverified
  // users back to /signin) into an infinite redirect loop that hangs the page.
  if (user && mayOpenApp(user)) {
    return inject(Router).navigateByUrl('/dashboard');
  }

  return true;
};
