import { type EnvironmentProviders, InjectionToken, makeEnvironmentProviders } from '@angular/core';
import { importLibrary, setOptions } from '@googlemaps/js-api-loader';

/** The Maps JavaScript API libraries this app loads. */
export type GoogleMapsLibraryName = 'maps' | 'marker' | 'places';

/**
 * Loads Maps JavaScript API libraries on demand. Injected **optionally** by `<pc-map>` and
 * `<pc-address-autocomplete>`: with no provider (unit tests) they render their offline
 * placeholder and never touch the network.
 */
export interface GoogleMapsLoader {
  importLibrary(name: GoogleMapsLibraryName): Promise<unknown>;
}

export const GOOGLE_MAPS_LOADER = new InjectionToken<GoogleMapsLoader>('GOOGLE_MAPS_LOADER');

export interface GoogleMapsLoaderOptions {
  apiKey: string;
  /** Libraries requested up front in the bootstrap URL; others still load on first import. */
  libraries: GoogleMapsLibraryName[];
}

/**
 * Provide the Maps loader. `@googlemaps/js-api-loader` v2 is a module-level singleton
 * (`setOptions` once, then `importLibrary`), so the options are set when the token is first
 * injected — the first map or address field to render — not at app bootstrap.
 */
export function provideGoogleMapsLoader(options: () => GoogleMapsLoaderOptions): EnvironmentProviders {
  return makeEnvironmentProviders([
    {
      provide: GOOGLE_MAPS_LOADER,
      useFactory: (): GoogleMapsLoader => {
        const { apiKey, libraries } = options();
        setOptions({ key: apiKey, libraries });
        return { importLibrary: (name) => importLibrary(name) };
      },
    },
  ]);
}
