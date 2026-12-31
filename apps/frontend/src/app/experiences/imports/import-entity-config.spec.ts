import { MEMBER_NUMBER, RENEWAL } from '@frontend/testing/custom-fields';
import { describe, expect, it } from 'vitest';

import { IMPORT_ENTITY_CONFIGS, autoMapHeaders, withCustomFieldColumns } from './import-entity-config';

describe('custom fields in an import', () => {
  const people = withCustomFieldColumns(IMPORT_ENTITY_CONFIGS.people, [
    MEMBER_NUMBER,
    RENEWAL,
    { id: '11', name: 'Ward', field_type: 'text', choices: [] },
    { id: '12', name: 'District', field_type: 'text', choices: [] },
  ]);

  it('get the column with their name, whatever its case', () => {
    expect(autoMapHeaders(people, ['Email', 'MEMBER NUMBER', ' renewal '])).toEqual([
      'email',
      'custom_field_7',
      'custom_field_8',
    ]);
  });

  it('do not take the column of a standard field with the same name, only of a similar one', () => {
    expect(autoMapHeaders(people, ['Ward', 'District'])).toEqual(['ward', 'custom_field_12']);
  });

  it('are offered by name, with the way a date must be written', () => {
    expect(people.mappableFields).toEqual(expect.arrayContaining(['email', 'custom_field_7']));
    expect(people.fieldLabels['custom_field_7']).toBe('Member number');
    expect(people.fieldLabels['custom_field_8']).toBe('Renewal (YYYY-MM-DD)');
  });

  it('are only for people', () => {
    expect(withCustomFieldColumns(IMPORT_ENTITY_CONFIGS.companies, [MEMBER_NUMBER])).toBe(
      IMPORT_ENTITY_CONFIGS.companies,
    );
  });
});
