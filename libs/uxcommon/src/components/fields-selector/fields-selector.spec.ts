import { TestBed } from '@angular/core/testing';
import { expect, it } from 'vitest';

import { FieldsSelector } from './fields-selector';

/** The public event and shift pages ask a visitor for exactly the fields that are stored here. */
it('adds, requires and removes one field, and leaves the others as they are', () => {
  const fixture = TestBed.createComponent(FieldsSelector);
  const page = fixture.nativeElement as HTMLElement;
  let fields = ['first_name:required', 'notes'];
  fixture.componentInstance.fieldsChange.subscribe((chosen) => (fields = chosen));

  /** Draws the stored fields, then gives the line of one of them. */
  function line(label: string): HTMLElement {
    fixture.componentRef.setInput('selectedFields', fields);
    fixture.detectChanges();
    const box = [...page.querySelectorAll('label')].find((item) => item.textContent?.trim() === label);
    if (!box?.parentElement) throw new Error(`There is no field ${label}.`);
    return box.parentElement;
  }
  const tick = (label: string) => line(label).querySelector('input')?.click();
  const requirement = (label: string) => line(label).querySelector('button');

  expect(line('First name').querySelector('input')?.checked).toBe(true);
  expect(requirement('First name')?.textContent?.trim()).toBe('Required');
  expect(line('City').querySelector('input')?.checked).toBe(false);
  expect(requirement('City')).toBeNull();

  tick('City');
  expect([...fields].sort()).toEqual(['city', 'first_name:required', 'notes']);
  requirement('City')?.click();
  expect([...fields].sort()).toEqual(['city:required', 'first_name:required', 'notes']);
  requirement('First name')?.click();
  expect([...fields].sort()).toEqual(['city:required', 'first_name', 'notes']);
  tick('City');
  tick('Notes');
  expect(fields).toEqual(['first_name']);

  // Every response is matched to a person by the email address.
  const email = line('Email Address').querySelector('input');
  expect([email?.checked, email?.disabled]).toEqual([true, true]);
});
