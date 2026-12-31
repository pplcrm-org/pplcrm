import type { GridFiltersInForce } from '@frontend/shared/components/datagrid/types';
import { MEMBER_NUMBER, PAID, RENEWAL } from '@frontend/testing/custom-fields';
import { describe, expect, it } from 'vitest';

import type { QueryBuilderNode } from '../../../../../../../libs/common/src';
import { smartListDraft, smartListFromFilters, smartListState } from './smart-list-from-filters';

const NONE: GridFiltersInForce = { tags: [], issues: [], columns: [], rules: null, withoutRule: [] };
const people = (filters: Partial<GridFiltersInForce>) =>
  smartListFromFilters('people', 'Ward', { ...NONE, ...filters });

/** "(city contains Ott OR city isEmpty)", for a readable comparison. */
const words = (node: QueryBuilderNode): string =>
  node.kind === 'rule'
    ? [node.field, node.op, node.value].filter((part) => part !== undefined).join(' ')
    : `(${node.rules.map(words).join(` ${node.conjunction} `)})`;

describe('smart list from the filters of a page', () => {
  it('asks for any of several tags, and for every kind of filter at once', () => {
    const { rules, cannot } = people({
      tags: ['Donor', 'Host'],
      issues: ['Transit'],
      columns: [{ field: 'last_name', label: 'Last name', op: 'startsWith', value: 'A' }],
    });
    expect(words(rules)).toBe(
      '((tags equals Donor OR tags equals Host) AND issues equals Transit AND last_name startsWith A)',
    );
    expect(cannot).toEqual([]);
  });

  it('keeps the records with no value that a negative text filter shows', () => {
    const { rules } = people({ columns: [{ field: 'city', label: 'City', op: 'notContains', value: 'Ott' }] });
    expect(words(rules)).toBe('((city notContains Ott OR city isEmpty))');
  });

  it('uses the operators that the status pickers offer', () => {
    const { rules } = people({
      columns: [
        { field: 'support_level', label: 'Support level', op: 'notEquals', value: 'strong_support' },
        { field: 'voting_status', label: 'Voting status', op: 'isEmpty', value: '' },
      ],
    });
    expect(words(rules)).toBe('(support_level neq strong_support AND voting_status isEmpty)');
  });

  it('keeps the groups of the advanced query', () => {
    const { rules } = people({
      tags: ['Donor'],
      rules: {
        kind: 'group',
        id: 'root',
        conjunction: 'OR',
        rules: [
          { kind: 'rule', id: 'a', field: 'city', op: 'equals', value: 'Ottawa' },
          { kind: 'rule', id: 'b', field: 'zip', op: 'startsWith', value: 'K1' },
        ],
      },
    });
    expect(words(rules)).toBe('(tags equals Donor AND (city equals Ottawa OR zip startsWith K1))');
  });

  it('names every filter that has no rule, so that none is dropped unseen', () => {
    const { cannot } = people({
      columns: [{ field: 'area_set_4', label: 'School board', op: 'contains', value: 'East' }],
      rules: {
        kind: 'group',
        id: 'root',
        conjunction: 'AND',
        rules: [{ kind: 'rule', id: 'a', field: 'area_set_4', op: 'contains', value: 'East' }],
      },
      withoutRule: ['Search: "ann"'],
    });
    expect(cannot).toEqual(['Search: "ann"', 'School board', 'Advanced query']);
  });

  it('takes over filters on custom fields, with the operators of their type', () => {
    const { rules, cannot } = smartListFromFilters(
      'people',
      'Ward',
      {
        ...NONE,
        columns: [
          { field: 'custom_field_7', label: 'Member number', op: 'gt', value: '100' },
          { field: 'custom_field_8', label: 'Renewal', op: 'lt', value: '2027-01-01' },
          { field: 'custom_field_10', label: 'Paid', op: 'equals', value: 'true' },
        ],
      },
      [MEMBER_NUMBER, RENEWAL, PAID],
    );
    expect(words(rules)).toBe('(custom_field_7 gt 100 AND custom_field_8 lt 2027-01-01 AND custom_field_10 eq true)');
    expect(cannot).toEqual([]);
  });

  it('knows the address column of the Households page', () => {
    const { rules, cannot } = smartListFromFilters('households', 'Ward', {
      ...NONE,
      columns: [{ field: 'household', label: 'Household', op: 'contains', value: 'Main' }],
    });
    expect(words(rules)).toBe('(household contains Main)');
    expect(cannot).toEqual([]);
  });

  it('reads back only a draft it wrote', () => {
    const { rules } = people({ tags: ['Donor'] });
    expect(smartListDraft(smartListState({ object: 'people', rules }))).toEqual({ object: 'people', rules });
    expect(smartListDraft(null)).toBeNull();
    expect(smartListDraft({ navigationId: 3 })).toBeNull();
    expect(smartListDraft({ smartListDraft: { object: 'teams', rules } })).toBeNull();
    expect(smartListDraft({ smartListDraft: { object: 'people', rules: 'x' } })).toBeNull();
  });
});
