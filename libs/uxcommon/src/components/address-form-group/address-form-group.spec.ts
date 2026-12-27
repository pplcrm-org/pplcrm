import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form } from '@angular/forms/signals';
import { expect, it } from 'vitest';

import { AddressFormGroup } from './address-form-group';

it('stores each typed part of an address under its own name', () => {
  const LABELS: Record<string, string> = {
    apt: 'Unit / apt',
    street_num: 'Street number',
    street1: 'Street name',
    city: 'City',
    state: 'State / province',
    country: 'Country',
    zip: 'Zip / postal code',
    home_phone: 'Home phone',
  };
  const address = signal(Object.fromEntries(Object.keys(LABELS).map((key) => [key, ''])));
  const fixture = TestBed.createComponent(AddressFormGroup);
  fixture.componentRef.setInput(
    'form',
    TestBed.runInInjectionContext(() => form(address)),
  );
  fixture.detectChanges();

  const labels = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLLabelElement>('label[for]')];
  for (const label of labels) {
    const box = label.control;
    if (!(box instanceof HTMLInputElement)) throw new Error(`${label.textContent} names no field.`);
    box.value = `typed in ${label.textContent?.trim()}`;
    box.dispatchEvent(new Event('input'));
  }

  const expected = Object.entries(LABELS).map(([key, label]) => [key, `typed in ${label}`]);
  expect(address()).toEqual(Object.fromEntries(expected));
});
