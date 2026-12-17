import { describe, expect, it } from 'vitest';

import { MAX_BULK_IDS } from './core.schema';
import {
  ADD_FROM_LIST_CAP,
  AddDeliveryRequestObj,
  AddDeliveryRequestsFromListObj,
  DELIVERY_PURPOSES,
  DELIVERY_REQUEST_STATUSES,
  SetDeliveryRequestStatusObj,
  UpdateDeliveryRequestObj,
} from './deliveries.schema';

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => String(i + 1));

describe('MAX_BULK_IDS and the bulk status change', () => {
  it('keeps the shared cap and the add-from-list cap at their documented values', () => {
    expect(MAX_BULK_IDS).toBe(2000);
    expect(ADD_FROM_LIST_CAP).toBe(5000);
  });

  it('accepts one id and exactly MAX_BULK_IDS ids', () => {
    expect(SetDeliveryRequestStatusObj.safeParse({ ids: ids(1), status: 'approved' }).success).toBe(true);
    expect(SetDeliveryRequestStatusObj.safeParse({ ids: ids(MAX_BULK_IDS), status: 'approved' }).success).toBe(true);
  });

  it('rejects an empty id list', () => {
    expect(SetDeliveryRequestStatusObj.safeParse({ ids: [], status: 'approved' }).success).toBe(false);
  });

  // KNOWN DEFECT (no ID; found by the frontend-quality audit) — the id list has a minimum of one
  // but no maximum. Every other bulk endpoint caps at MAX_BULK_IDS because the ids become
  // `where id in (...)`; this one lets a single request carry any number. Asserts the correct
  // behaviour; expected to fail until fixed. When this starts failing because the code now
  // passes, change it.fails to it.
  it.fails('rejects MAX_BULK_IDS + 1 ids', () => {
    expect(SetDeliveryRequestStatusObj.safeParse({ ids: ids(MAX_BULK_IDS + 1), status: 'approved' }).success).toBe(
      false,
    );
  });

  it.each([
    ['a non-numeric id', ['abc']],
    ['an empty-string id', ['']],
    ['a numeric (non-string) id', [5]],
    ['a negative id', ['-1']],
  ])('rejects %s in the list', (_label, list) => {
    expect(SetDeliveryRequestStatusObj.safeParse({ ids: list, status: 'approved' }).success).toBe(false);
  });

  it.each(DELIVERY_REQUEST_STATUSES)('accepts status %s', (status) => {
    expect(SetDeliveryRequestStatusObj.safeParse({ ids: ['1'], status }).success).toBe(true);
  });

  it('rejects an unknown status and strips unknown keys', () => {
    expect(SetDeliveryRequestStatusObj.safeParse({ ids: ['1'], status: 'shipped' }).success).toBe(false);
    expect(SetDeliveryRequestStatusObj.parse({ ids: ['1'], status: 'new', tenant_id: '9' })).toEqual({
      ids: ['1'],
      status: 'new',
    });
  });
});

describe('AddDeliveryRequestObj', () => {
  const BASE = { household_id: '10' };

  it('requires a numeric household_id', () => {
    expect(AddDeliveryRequestObj.safeParse(BASE).success).toBe(true);
    expect(AddDeliveryRequestObj.safeParse({}).success).toBe(false);
    expect(AddDeliveryRequestObj.safeParse({ household_id: 'x' }).success).toBe(false);
  });

  it.each(DELIVERY_PURPOSES)('accepts purpose %s and rejects gotv', (purpose) => {
    expect(AddDeliveryRequestObj.safeParse({ ...BASE, purpose }).success).toBe(true);
    expect(AddDeliveryRequestObj.safeParse({ ...BASE, purpose: 'gotv' }).success).toBe(false);
  });

  it('person_id accepts an id, an empty string and null', () => {
    for (const person_id of ['3', '', null]) {
      expect(AddDeliveryRequestObj.safeParse({ ...BASE, person_id }).success).toBe(true);
    }
    expect(AddDeliveryRequestObj.safeParse({ ...BASE, person_id: 'abc' }).success).toBe(false);
  });

  it('notes accept 10000 characters, reject 10001, and are trimmed', () => {
    expect(AddDeliveryRequestObj.safeParse({ ...BASE, notes: 'x'.repeat(10_000) }).success).toBe(true);
    expect(AddDeliveryRequestObj.safeParse({ ...BASE, notes: 'x'.repeat(10_001) }).success).toBe(false);
    expect(AddDeliveryRequestObj.parse({ ...BASE, notes: '  left at door ' }).notes).toBe('left at door');
  });

  it('strips unknown keys, so status, source and tenant_id cannot be set on creation', () => {
    const parsed = AddDeliveryRequestObj.parse({ ...BASE, status: 'delivered', source: 'manual', tenant_id: '9' });
    expect(parsed).toEqual(BASE);
  });
});

describe('add-from-list and update', () => {
  it('requires list_id and a real purpose', () => {
    expect(AddDeliveryRequestsFromListObj.safeParse({ list_id: '4', purpose: 'flyer' }).success).toBe(true);
    expect(AddDeliveryRequestsFromListObj.safeParse({ purpose: 'flyer' }).success).toBe(false);
    expect(AddDeliveryRequestsFromListObj.safeParse({ list_id: '4' }).success).toBe(false);
  });

  it('UpdateDeliveryRequestObj only carries notes and strips everything else', () => {
    expect(UpdateDeliveryRequestObj.parse({ notes: 'x', status: 'delivered', household_id: '2' })).toEqual({
      notes: 'x',
    });
  });
});
