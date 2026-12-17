import type { ApplicationConfig } from '@angular/core';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideGoogleMapsLoader } from '@uxcommon/components/map/google-maps-loader';

import { environment } from '../environments/environment';
import { appRoutes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideGoogleMapsLoader(() => ({
      apiKey: environment.googleMapsApiKey,
      libraries: ['marker'],
    })),
    provideRouter(appRoutes, withComponentInputBinding()),
    provideZonelessChangeDetection(),
  ],
};
