import { describe, expect, it } from 'vitest';

import { numberKey, placeKey, placeKeys, postalKey, splitAddress, streetKey } from './address-keys';

describe('streetKey', () => {
  it.each([
    ['St. Clair Avenue West', 'ST CLAIR AVE W'],
    ['Saint John’s Road', "ST. JOHN'S RD"],
    ['Nineteenth Street', '19th St'],
    ['Galetta Side Road', 'GALETTA SIDEROAD'],
    ['County Road 23', 'COUNTY RD 23'],
    ['John Aselford Driveway', 'John Aselford Drwy'],
    ['Montée Ste-Anne', 'MONTEE STE ANNE'],
    ['Main St, Unit 4', 'Main Street'],
    ['Main St #12B', 'Main Street'],
    ['Main St Apt. 4', 'Main Street'],
  ])('reads %s and %s as one street', (a, b) => {
    expect(streetKey(a)).toBe(streetKey(b));
  });

  it.each([
    ['Main St E', 'Main St W'],
    ['Main St', 'Main Ave'],
    ['John Aselford Dr', 'John Aselford Drwy'],
    ['Suite Life Lane', 'Suite'],
  ])('keeps %s and %s apart', (a, b) => {
    expect(streetKey(a)).not.toBe(streetKey(b));
  });
});

it('reads numbers', () => {
  expect(['120 a', '0120A', '12'].map(numberKey)).toEqual(['120A', '120A', '12']);
  expect(['12-14', '12 1/2', '', 'Lot 4', '5-123'].map(numberKey)).toEqual([null, null, null, null, null]);
  expect(splitAddress('18A Eddington Place')).toEqual({ number: '18A', street: 'Eddington Place' });
  expect(splitAddress('Eddington Place')).toBeNull();
});

it('reads places', () => {
  expect(['City of St. Catharines', 'saint catharines', 'St Catharines'].map(placeKey)).toEqual(
    Array(3).fill('SAINT CATHARINES'),
  );
  expect(placeKey('Township of North Dundas')).toBe(placeKey('North Dundas Twp'));
  expect(placeKeys('Dutton/Dunwich')).toEqual(['DUTTON DUNWICH', 'DUTTON', 'DUNWICH']);
  expect(placeKeys('')).toEqual([]);
});

it('reads only whole postal codes', () => {
  expect(postalKey('k1a 0a1')).toBe('K1A0A1');
  expect(postalKey('K1A')).toBeNull();
});
