import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { NewHouseholdAddress, type NewAddress } from './new-household-address';

const PICKED = {
  formatted_address: '312 Alder St, Ottawa, ON K1A 0A1, Canada',
  type: 'street_address',
  lat: 45.4,
  lng: -75.7,
  street_num: '312',
  street1: 'Alder St',
  street2: null,
  apt: null,
  city: 'Ottawa',
  state: 'ON',
  zip: 'K1A 0A1',
  country: 'Canada',
};

describe('NewHouseholdAddress', () => {
  let fixture: ComponentFixture<NewHouseholdAddress>;
  let entry: NewHouseholdAddress;
  let chosen: NewAddress[];
  const alert = (): string | undefined =>
    (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')?.textContent?.trim();

  beforeEach(async () => {
    fixture = TestBed.createComponent(NewHouseholdAddress);
    entry = fixture.componentInstance;
    chosen = [];
    entry.addressChosen.subscribe((address) => chosen.push(address));
    await fixture.whenStable();
  });

  it('refuses an empty address, and takes the message away once something is typed', async () => {
    expect(entry.useAddress()).toBe(false);
    await fixture.whenStable();
    expect(alert()).toBe('Enter an address.');

    entry['onSearchText']('312 Ald');
    await fixture.whenStable();
    expect(alert()).toBeUndefined();
    expect(chosen).toEqual([]);
  });

  it('does not take text that is not an address yet', async () => {
    entry['onSearchText']('312 Alder');
    expect(entry.isEmpty()).toBe(false);

    expect(entry.useAddress()).toBe(false);
    await fixture.whenStable();

    expect(alert()).toContain('Pick one of the suggestions');
  });

  it('keeps the place on the map of a picked address, also with a unit number added', () => {
    entry['onPlacePicked'](PICKED);
    entry['form'].apt().value.set('4');

    expect(entry.useAddress()).toBe(true);

    expect(chosen[0]?.household).toMatchObject({ street_num: '312', apt: '4', lat: 45.4, lng: -75.7 });
  });

  it('leaves out the place on the map once the street was changed by hand', () => {
    entry['onPlacePicked'](PICKED);
    entry['form'].street_num().value.set('314');

    expect(entry.useAddress()).toBe(true);

    expect(chosen[0]?.household).toMatchObject({ street_num: '314', lat: null, lng: null, formatted_address: null });
    expect(chosen[0]?.text).toBe('314 Alder St, Ottawa, ON, K1A 0A1, Canada');
  });
});
