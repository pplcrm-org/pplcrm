import { TestBed } from '@angular/core/testing';
import { importLibrary, setOptions } from '@googlemaps/js-api-loader';

import { GOOGLE_MAPS_LOADER, provideGoogleMapsLoader } from './google-maps-loader';

vi.mock('@googlemaps/js-api-loader', () => ({
  importLibrary: vi.fn().mockResolvedValue({ loaded: true }),
  setOptions: vi.fn(),
}));

describe('provideGoogleMapsLoader', () => {
  beforeEach(() => {
    vi.mocked(setOptions).mockClear();
    vi.mocked(importLibrary).mockClear();
  });

  it('sets the API options only when the loader is first injected', () => {
    TestBed.configureTestingModule({
      providers: [provideGoogleMapsLoader(() => ({ apiKey: 'test-key', libraries: ['places'] }))],
    });
    expect(setOptions).not.toHaveBeenCalled();

    TestBed.inject(GOOGLE_MAPS_LOADER);
    TestBed.inject(GOOGLE_MAPS_LOADER);

    expect(setOptions).toHaveBeenCalledTimes(1);
    expect(setOptions).toHaveBeenCalledWith({ key: 'test-key', libraries: ['places'] });
  });

  it('loads libraries through the package importLibrary function', async () => {
    TestBed.configureTestingModule({
      providers: [provideGoogleMapsLoader(() => ({ apiKey: 'test-key', libraries: ['marker'] }))],
    });

    const loaded = await TestBed.inject(GOOGLE_MAPS_LOADER).importLibrary('maps');

    expect(importLibrary).toHaveBeenCalledWith('maps');
    expect(loaded).toEqual({ loaded: true });
  });
});
