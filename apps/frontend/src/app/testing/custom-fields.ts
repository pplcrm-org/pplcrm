import { type Provider, type ProviderToken, type WritableSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { CustomField } from '@common';

import { CustomFieldsService } from '../services/custom-fields.service';

export const MEMBER_NUMBER: CustomField = { id: '7', name: 'Member number', field_type: 'number', choices: [] };
export const RENEWAL: CustomField = { id: '8', name: 'Renewal', field_type: 'date', choices: [] };
export const SHIRT: CustomField = { id: '9', name: 'Shirt', field_type: 'choice', choices: ['S', 'M'] };
export const PAID: CustomField = { id: '10', name: 'Paid', field_type: 'boolean', choices: [] };

interface CustomFieldsStub {
  fields: WritableSignal<readonly CustomField[]>;
  load: () => Promise<readonly CustomField[]>;
  stored: readonly CustomField[];
}

/** The custom fields of the organization, known once a page has asked for them, as with the server. */
export function provideCustomFields(stored: readonly CustomField[] = []): Provider {
  const stub: CustomFieldsStub = {
    fields: signal<readonly CustomField[]>([]),
    stored,
    load: () => {
      stub.fields.set(stub.stored);
      return Promise.resolve(stub.stored);
    },
  };
  return { provide: CustomFieldsService, useValue: stub };
}

/** Give the organization these fields, also for a page that already asked. Needs `provideCustomFields`. */
export function setCustomFields(fields: readonly CustomField[]): void {
  const stub = TestBed.inject<CustomFieldsStub>(CustomFieldsService as unknown as ProviderToken<CustomFieldsStub>);
  stub.stored = fields;
  stub.fields.set(fields);
}
