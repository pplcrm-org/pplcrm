import { inject } from '@angular/core';
import type { CanActivateFn } from '@angular/router';
import { RedirectCommand, Router } from '@angular/router';

import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { mayOpenApp } from './auth-utils';

export const authGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const user = auth.getUser();

  if (!user) {
    // The address bar keeps the page that was asked for, so Retry can reload it.
    if (auth.isSessionUnknown()) {
      return new RedirectCommand(router.parseUrl('/unavailable'), { skipLocationChange: true });
    }
    return router.navigateByUrl('/signin');
  }

  if (!mayOpenApp(user)) {
    return router.navigateByUrl(`/signin?verificationPending=true&email=${encodeURIComponent(user.email)}`);
  }

  // /cancel-deletion and /resume-account are public, so these won't loop
  if (user.tenant_deletion_scheduled_at) {
    return router.navigateByUrl('/cancel-deletion');
  }

  if (user.tenant_paused_at) {
    return router.navigateByUrl('/resume-account');
  }

  return true;
};
