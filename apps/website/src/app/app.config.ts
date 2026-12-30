import type { ApplicationConfig } from '@angular/core';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideClientHydration, withEventReplay } from '@angular/platform-browser';
import {
  provideRouter,
  RouteReuseStrategy,
  TitleStrategy,
  withComponentInputBinding,
  withInMemoryScrolling,
} from '@angular/router';

import { appRoutes } from './app.routes';
import { SharedPageReuseStrategy } from './ui/page-reuse';
import { SeoTitleStrategy } from './ui/seo';

export const appConfig: ApplicationConfig = {
  providers: [
    // Hydrate the prerendered (SSG) HTML instead of throwing it away and
    // re-rendering on the client.
    provideClientHydration(withEventReplay()),
    provideRouter(
      appRoutes,
      withComponentInputBinding(),
      // Jump to top on navigation, and honour #fragment anchors.
      withInMemoryScrolling({ scrollPositionRestoration: 'top', anchorScrolling: 'enabled' }),
    ),
    provideZonelessChangeDetection(),
    // Keep title + meta description + canonical + per-page OG in sync per route.
    { provide: TitleStrategy, useClass: SeoTitleStrategy },
    // Switching between the homepage and the audience pages changes the content in place.
    { provide: RouteReuseStrategy, useClass: SharedPageReuseStrategy },
  ],
};
