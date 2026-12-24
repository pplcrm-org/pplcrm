import type { ApplicationConfig } from '@angular/core';
import { ErrorHandler, inject, provideAppInitializer, provideZonelessChangeDetection } from '@angular/core';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query';
import { ENVIRONMENT } from './environment-token';
import {
  RouteReuseStrategy,
  TitleStrategy,
  provideRouter,
  withComponentInputBinding,
  withNavigationErrorHandler,
  withPreloading,
  withRouterConfig,
} from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { CAN_WRITE } from '@uxcommon/write-access';
import { provideGoogleMapsLoader } from '@uxcommon/components/map/google-maps-loader';
import { environment } from '../environments/environment';

import { appRoutes } from './app.routes';
import { AppTitleStrategy } from './services/tab-title.service';
import { CustomRouteReuseStrategy } from './routing/route-reuse-strategy';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { jsendInterceptor } from './services/jsend.interceptor';
import { GlobalErrorHandler } from './services/global-error-handler';
import { PreloadWhenSignedIn } from './routing/preload-when-signed-in';
import { loadPageOfStaleBundle } from './routing/stale-bundle';

export function initSession(authService: AuthService) {
  return async () => {
    await authService.init();
  };
}

export const appConfig: ApplicationConfig = {
  providers: [
    { provide: ENVIRONMENT, useValue: environment },
    { provide: CAN_WRITE, useFactory: () => inject(AuthService).canWrite },
    provideTanStackQuery(() => new QueryClient()),
    provideGoogleMapsLoader(() => ({
      apiKey: inject(ENVIRONMENT).googleMapsApiKey,
      // 'drawing' is deliberately NOT loaded. Google removed DrawingManager from the Maps
      // JavaScript API at v3.65, so the library is dead weight. <pc-map>'s boundary drawing
      // places vertices from map clicks instead, which is also the only way vertex snapping
      // can work — DrawingManager only ever returned a completed shape.
      libraries: ['places'],
    })),

    {
      provide: RouteReuseStrategy,
      useClass: CustomRouteReuseStrategy,
    },
    {
      provide: TitleStrategy,
      useClass: AppTitleStrategy,
    },
    // For signed-in users, preload lazy route chunks in the background after first paint so slow
    // connections don't stall on chunk download at click time.
    provideRouter(
      appRoutes,
      withComponentInputBinding(),
      // When Back or Forward is refused ("Keep editing"), move the browser back to the entry it came
      // from. The default writes this page's address over the entry it went to, so that page is lost
      // from the history. The router finds its way by a number in each entry's state: change an address
      // with replaceAddress(), which keeps it, not with Location.replaceState().
      withRouterConfig({ canceledNavigationResolution: 'computed' }),
      withPreloading(PreloadWhenSignedIn),
      withNavigationErrorHandler(loadPageOfStaleBundle),
    ),

    provideZonelessChangeDetection(),

    provideAppInitializer(() => {
      const initializerFn = initSession(inject(AuthService));
      return initializerFn();
    }),

    provideHttpClient(withInterceptors([jsendInterceptor])),

    { provide: ErrorHandler, useClass: GlobalErrorHandler },
  ],
};
