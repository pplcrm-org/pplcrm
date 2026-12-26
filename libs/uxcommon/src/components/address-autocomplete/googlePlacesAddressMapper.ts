import type { AddressType } from '../../../../common/src/lib/kysely.models';

type AddressTypeMapInterface = {
  [key in keyof AddressType]: string[];
};

/**
 * The place fields `<pc-address-autocomplete>` asks Google for when the user picks a suggestion.
 * The names are `google.maps.places.PlaceResult` property names, which is what the `fields` option
 * of `google.maps.places.Autocomplete` takes. Left unset, that option means every field.
 *
 * The list holds exactly what is read after a selection, so that fewer fields are requested:
 *
 * - `address_components` — `parseAddress` maps each component onto apt, street number, street,
 *   city, state/province, postal code and country.
 * - `formatted_address` — `parseAddress` copies it to `AddressType.formatted_address`, and the
 *   control emits it through `textChange` so a field-of-record consumer shows the picked address.
 * - `geometry` — `parseAddress` reads `geometry.location` for latitude and longitude.
 * - `types` — `parseAddress` stores `types[0]` as the address type.
 *
 * `RequestedPlace` is built from this list, so code that reads any other property of the selected
 * place does not compile. To read a new property, add its field here first.
 */
export const REQUESTED_PLACE_FIELDS = ['address_components', 'formatted_address', 'geometry', 'types'] as const;

/** The part of a Google place result that is requested, and therefore the only part that may be read. */
export type RequestedPlace = Pick<google.maps.places.PlaceResult, (typeof REQUESTED_PLACE_FIELDS)[number]>;

export function parseAddress(place: RequestedPlace): AddressType {
  const address: AddressType = {};

  if (!place.address_components || place.address_components.length === 0) {
    return address;
  }

  const address_components: google.maps.GeocoderAddressComponent[] = place.address_components;

  address_components.forEach((component) => {
    for (const mapKey in googleAddressToAddressTypeMap) {
      const key = mapKey as keyof typeof googleAddressToAddressTypeMap;
      if (googleAddressToAddressTypeMap[key]?.indexOf(component.types[0]!) !== -1) {
        (address[key] as string) = key === 'country' ? component.short_name : component.long_name;
      }
    }
  });

  address.formatted_address = place.formatted_address;
  address.lat = place.geometry?.location?.lat();
  address.lng = place.geometry?.location?.lng();
  address.type = place.types && place.types[0];

  return address;
}

export function parsePlace(place: google.maps.places.Place): AddressType {
  const address: AddressType = {};

  const addressComponents = place.addressComponents;
  if (!addressComponents || addressComponents.length === 0) {
    return address;
  }

  addressComponents.forEach((component) => {
    for (const mapKey in googleAddressToAddressTypeMap) {
      const key = mapKey as keyof typeof googleAddressToAddressTypeMap;
      if (component.types && googleAddressToAddressTypeMap[key]?.indexOf(component.types[0] ?? '') !== -1) {
        (address[key] as string | null) = key === 'country' ? component.shortText : component.longText;
      }
    }
  });

  address.formatted_address = place.formattedAddress ?? undefined;
  address.lat = place.location?.lat() ?? undefined;
  address.lng = place.location?.lng() ?? undefined;
  address.type = (place.types && place.types[0]) ?? undefined;

  return address;
}

const googleAddressToAddressTypeMap: Partial<AddressTypeMapInterface> = {
  apt: ['subpremise'],
  street_num: ['street_number'],
  zip: ['postal_code'],
  street1: ['street_address', 'route'],
  city: [
    'locality',
    'sublocality',
    'sublocality_level_1',
    'sublocality_level_2',
    'sublocality_level_3',
    'sublocality_level_4',
  ],
  state: [
    'administrative_area_level_1',
    'administrative_area_level_2',
    'administrative_area_level_3',
    'administrative_area_level_4',
    'administrative_area_level_5',
  ],
  country: ['country'],
};
