import { Injectable, inject } from '@angular/core';
import type { PreloadingStrategy, Route } from '@angular/router';
import { EMPTY, type Observable, catchError } from 'rxjs';

import { AuthService } from '../auth/auth-service';

/**
 * Downloads the code of every page in the background, for signed-in users only. It makes page
 * changes fast, and it keeps a tab that is open during a deploy working. A visitor filling in one
 * public form needs neither, and paid for about 900 KB of pages they cannot open.
 *
 * A route with `data: { skipPreload: true }` is left out and downloads when it is opened.
 *
 * The router asks again after every navigation, so the download starts right after sign-in.
 */
@Injectable({ providedIn: 'root' })
export class PreloadWhenSignedIn implements PreloadingStrategy {
  private readonly auth = inject(AuthService);

  public preload(route: Route, load: () => Observable<unknown>): Observable<unknown> {
    if (!this.auth.getUser() || route.data?.['skipPreload'] === true) return EMPTY;
    // A failed background download is tried again when the page is opened.
    return load().pipe(catchError(() => EMPTY));
  }
}
