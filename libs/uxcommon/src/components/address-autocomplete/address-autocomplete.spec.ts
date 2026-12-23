import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AddressType } from '../../../../common/src/lib/kysely.models';
import { GOOGLE_MAPS_LOADER } from '../map/google-maps-loader';
import { AddressAutocomplete } from './address-autocomplete';
import { REQUESTED_PLACE_FIELDS, type RequestedPlace, parseAddress } from './googlePlacesAddressMapper';

/**
 * The place fields the control may ask Google for (NET-3), in alphabetical order. Written out here,
 * not imported, so a change to the list in the source has to be repeated in this spec on purpose.
 */
const EXPECTED_FIELDS = ['address_components', 'formatted_address', 'geometry', 'types'];

const PLACE_CHANGED_EVENT = 'place_changed';
const FORMATTED_ADDRESS = '4-100 Queen St W, Toronto, ON M5H 2N2, Canada';
const LATITUDE = 43.6534;
const LONGITUDE = -79.3841;

type PlaceLocation = NonNullable<NonNullable<RequestedPlace['geometry']>['location']>;

/** A stand-in for `google.maps.LatLng` with every member that class declares. */
function fakeLocation(lat: number, lng: number): PlaceLocation {
  return {
    lat: () => lat,
    lng: () => lng,
    equals: () => false,
    toJSON: () => ({ lat, lng }),
    toString: () => `(${lat}, ${lng})`,
    toUrlValue: () => `${lat},${lng}`,
  };
}

/** The four requested fields of the test address, in the order Google lists address components. */
const REQUESTED_PART: RequestedPlace = {
  address_components: [
    { long_name: '4', short_name: '4', types: ['subpremise'] },
    { long_name: '100', short_name: '100', types: ['street_number'] },
    { long_name: 'Queen Street West', short_name: 'Queen St W', types: ['route'] },
    { long_name: 'Toronto', short_name: 'Toronto', types: ['locality', 'political'] },
    { long_name: 'Ontario', short_name: 'ON', types: ['administrative_area_level_1', 'political'] },
    { long_name: 'Canada', short_name: 'CA', types: ['country', 'political'] },
    { long_name: 'M5H 2N2', short_name: 'M5H 2N2', types: ['postal_code'] },
  ],
  formatted_address: FORMATTED_ADDRESS,
  geometry: { location: fakeLocation(LATITUDE, LONGITUDE) },
  types: ['subpremise'],
};

/** The same place with properties Google also holds for it, none of which is in the requested list. */
const FULL_PLACE = {
  ...REQUESTED_PART,
  adr_address: '<span class="street-address">4-100 Queen St W</span>',
  name: '4-100 Queen St W',
  place_id: 'test-place-id',
  url: 'https://maps.example.test/place',
  utc_offset_minutes: -300,
  vicinity: 'Toronto',
};

const EXPECTED_ADDRESS: AddressType = {
  apt: '4',
  street_num: '100',
  street1: 'Queen Street West',
  city: 'Toronto',
  state: 'Ontario',
  country: 'CA',
  zip: 'M5H 2N2',
  formatted_address: FORMATTED_ADDRESS,
  lat: LATITUDE,
  lng: LONGITUDE,
  type: 'subpremise',
};

/** Returns `place` wrapped so that reading any property it does not hold throws. */
function forbidReadsOfAbsentProperties<T extends object>(place: T): T {
  return new Proxy(place, {
    get(target, property, receiver): unknown {
      if (typeof property === 'string' && !Reflect.has(target, property)) {
        throw new Error(`The place property "${property}" was read but was not requested from Google`);
      }
      return Reflect.get(target, property, receiver);
    },
  });
}

interface CapturedOptions {
  componentRestrictions?: { country: string | string[] | null };
  fields?: string[];
  types?: string[];
}

/**
 * Stands in for `google.maps.places.Autocomplete`. `getPlace()` follows the documented behaviour of
 * the `fields` option: with no `fields` every property of the place comes back, otherwise only the
 * named ones do.
 */
class FakeAutocomplete {
  public static instances: FakeAutocomplete[] = [];

  /** The property names of each place handed back by `getPlace()`, in call order. */
  public readonly returnedPropertyNames: string[][] = [];

  private readonly listeners = new Map<string, () => void>();

  constructor(
    public readonly input: HTMLInputElement,
    public readonly options: CapturedOptions,
  ) {
    FakeAutocomplete.instances.push(this);
  }

  public addListener(eventName: string, handler: () => void): void {
    this.listeners.set(eventName, handler);
  }

  public getPlace(): object {
    const fields = this.options.fields;
    const entries = Object.entries(FULL_PLACE).filter(([name]) => fields === undefined || fields.includes(name));
    this.returnedPropertyNames.push(entries.map(([name]) => name).sort());
    return forbidReadsOfAbsentProperties(Object.fromEntries(entries));
  }

  /** What Google does when the user picks a suggestion from the dropdown. */
  public selectSuggestion(): void {
    const handler = this.listeners.get(PLACE_CHANGED_EVENT);
    if (!handler) throw new Error(`The control registered no "${PLACE_CHANGED_EVENT}" listener`);
    handler();
  }
}

describe('AddressAutocomplete — place fields requested from Google (NET-3)', () => {
  let component: AddressAutocomplete;

  /** The one Autocomplete the control built on its input element. */
  async function autocomplete(): Promise<FakeAutocomplete> {
    await vi.waitFor(() => expect(FakeAutocomplete.instances).toHaveLength(1));
    const [instance] = FakeAutocomplete.instances;
    if (!instance) throw new Error('The control did not construct a Google Autocomplete');
    return instance;
  }

  beforeEach(async () => {
    FakeAutocomplete.instances = [];
    vi.stubGlobal('google', { maps: { places: { Autocomplete: FakeAutocomplete } } });

    await TestBed.configureTestingModule({
      imports: [AddressAutocomplete],
      providers: [{ provide: GOOGLE_MAPS_LOADER, useValue: { importLibrary: vi.fn().mockResolvedValue(undefined) } }],
    }).compileComponents();

    const fixture = TestBed.createComponent(AddressAutocomplete);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes Google exactly the four place fields that are read, and no others', async () => {
    const { options } = await autocomplete();

    expect(options.fields).toEqual(EXPECTED_FIELDS);
    // Both countries the product serves, unless the page names one (sweep shared2-4).
    expect(options.componentRestrictions).toEqual({ country: ['ca', 'us'] });
    expect(options.types).toEqual(['geocode']);
  });

  it('emits the complete parsed address when Google returns only the requested fields', async () => {
    const selected: AddressType[] = [];
    const texts: string[] = [];
    component.addressSelected.subscribe((address) => selected.push(address));
    component.textChange.subscribe((text) => texts.push(text));
    const instance = await autocomplete();

    instance.selectSuggestion();

    // The place the control received held the four requested fields and nothing else.
    expect(instance.returnedPropertyNames).toEqual([EXPECTED_FIELDS]);
    expect(selected).toEqual([EXPECTED_ADDRESS]);
    expect(texts).toEqual([FORMATTED_ADDRESS]);
  });
});

describe('parseAddress — reads only the requested place fields (NET-3)', () => {
  it('names the same four fields the control is expected to request', () => {
    expect([...REQUESTED_PLACE_FIELDS]).toEqual(EXPECTED_FIELDS);
  });

  it('builds the complete address from a place whose other properties throw when read', () => {
    expect(Object.keys(REQUESTED_PART).sort()).toEqual(EXPECTED_FIELDS);

    expect(parseAddress(forbidReadsOfAbsentProperties(REQUESTED_PART))).toEqual(EXPECTED_ADDRESS);
  });

  it('builds the same address from the requested fields alone as from the place with every property', () => {
    expect(parseAddress(REQUESTED_PART)).toEqual(parseAddress(FULL_PLACE));
  });
});
