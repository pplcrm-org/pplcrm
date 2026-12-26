import type { UpdateHouseholdsType } from '../../../../../../../libs/common/src';
import type { AddressType } from '../../../../../../../libs/common/src/lib/kysely.models';

/** An address as a form holds it, with the place on the map Google gave for it. */
export const EMPTY_ADDRESS = {
  formatted_address: '',
  type: '',
  lat: 0,
  lng: 0,
  street_num: '',
  street1: '',
  street2: '',
  apt: '',
  city: '',
  state: '',
  country: '',
  zip: '',
};

export type AddressFields = typeof EMPTY_ADDRESS;

/** The address fields that decide the place on the map. A unit number does not move the building. */
export const LOCATION_FIELDS = ['street_num', 'street1', 'street2', 'city', 'state', 'zip', 'country'] as const;

/** The parts of an address a person can type. */
const ADDRESS_FIELDS = ['apt', ...LOCATION_FIELDS] as const;

/** Two addresses with the same key are the same place on the map. */
export function locationKey(address: Pick<AddressFields, (typeof LOCATION_FIELDS)[number]>): string {
  return JSON.stringify(LOCATION_FIELDS.map((field) => address[field].trim()));
}

export function isAddressBlank(address: Pick<AddressFields, (typeof ADDRESS_FIELDS)[number]>): boolean {
  return ADDRESS_FIELDS.every((field) => !address[field].trim());
}

/** The fields of an address picked from Google's suggestions, or of a stored one. */
export function addressFieldsFrom(address: Partial<AddressType>): AddressFields {
  return {
    formatted_address: address.formatted_address ?? '',
    type: address.type ?? '',
    lat: address.lat ?? 0,
    lng: address.lng ?? 0,
    street_num: address.street_num ?? '',
    street1: address.street1 ?? '',
    street2: address.street2 ?? '',
    apt: address.apt ?? '',
    city: address.city ?? '',
    state: address.state ?? '',
    country: address.country ?? '',
    zip: address.zip ?? '',
  };
}

/**
 * An address as the server takes it. `outdated` means it was changed by hand after Google gave its
 * place on the map: that place belongs to another address, so it is left out and looked up again.
 */
export function addressToStore(address: AddressFields, outdated: boolean): UpdateHouseholdsType {
  return {
    street_num: address.street_num,
    street1: address.street1,
    street2: address.street2,
    apt: address.apt,
    city: address.city,
    state: address.state,
    zip: address.zip,
    country: address.country,
    formatted_address: outdated ? null : address.formatted_address || null,
    type: outdated ? null : address.type || null,
    lat: outdated ? null : address.lat || null,
    lng: outdated ? null : address.lng || null,
  };
}

/** An address on one line. */
export function addressText(address: AddressFields, outdated: boolean): string {
  if (address.formatted_address && !outdated) return address.formatted_address;
  const street = [address.apt ? `Apt ${address.apt}` : null, address.street_num, address.street1, address.street2];
  const place = [address.city, address.state, address.zip, address.country];
  return [street.filter(Boolean).join(' ').trim(), place.filter(Boolean).join(', ').trim()].filter(Boolean).join(', ');
}
