import { describe, expect, it } from 'vitest';

import { hasUnfinishedRule } from './core.schema';
import { AddListObj, UpdateListObj } from './lists.schema';

const rule = (op: string, value?: unknown, field = 'city') => ({ kind: 'rule' as const, id: 'r', field, op, value });
const group = (...rules: unknown[]) => ({ kind: 'group' as const, id: 'g', conjunction: 'AND' as const, rules });
const bothKeys = (tree: unknown) => ({ filterModel: { tags_expression: tree }, advancedFilterModel: tree });
const newList = (definition: unknown) => ({ name: 'Ottawa', object: 'people', is_dynamic: true, definition });

// F6:OUT-1. The server skips a rule without a value, so "city contains (blank)" matches everybody.
describe('a list rule without a value', () => {
  const unfinished: [string, unknown][] = [
    ['an empty text', group(rule('contains', ''))],
    ['only spaces', group(rule('contains', '   '))],
    ['no value at all', group(rule('equals'))],
    ['null', group(rule('neq', null))],
    ['words where a number is needed', group(rule('lte', 'ninety', 'last_donation_days'))],
    ['a date for a field that holds numbers', group(rule('lt', '2026-12-01', 'last_donation_days'))],
    ['a date that does not exist, for a custom field', group(rule('lt', '2026-02-30', 'custom_field_8'))],
    ['one finished rule next to it', group(rule('contains', 'Ottawa'), rule('eq', ''))],
    ['a nested group around it', group(rule('contains', 'Ottawa'), group(group(rule('eq', ''))))],
    ['the old shape', { conjunction: 'AND', rules: [{ field: 'city', op: 'contains', value: '' }] }],
  ];

  it.each(unfinished)('is refused in a new list and in changed rules: %s', (_case, tree) => {
    for (const definition of [
      bothKeys(tree),
      { advancedFilterModel: tree },
      { filterModel: { tags_expression: tree } },
    ]) {
      expect(hasUnfinishedRule(definition)).toBe(true);
      expect(AddListObj.safeParse(newList(definition)).success).toBe(false);
      expect(UpdateListObj.safeParse({ definition }).success).toBe(false);
    }
  });

  it('says what to do', () => {
    const result = AddListObj.safeParse(newList(bothKeys(group(rule('contains', '')))));
    expect(result.error?.issues[0]?.message).toBe('Complete every rule: enter a value, or remove the rule.');
  });

  const finished: [string, unknown][] = [
    ['a text', group(rule('contains', 'Ottawa'))],
    ['zero', group(rule('gte', 0, 'donation_total_year'))],
    ['a number typed as text', group(rule('lte', ' 90 ', 'last_donation_days'))],
    ['a date for a custom field', group(rule('lt', '2026-12-01', 'custom_field_8'))],
    ['a number for a custom field', group(rule('gt', '12.5', 'custom_field_7'))],
    ['is empty', group(rule('isEmpty', ''))],
    ['is not empty', group(rule('isNotEmpty'))],
    ['the older names of both', group(rule('empty'), rule('notempty'))],
    ['no rules', group()],
    ['an empty nested group', group(group())],
  ];

  it.each(finished)('is not found in %s', (_case, tree) => {
    expect(hasUnfinishedRule(bothKeys(tree))).toBe(false);
    expect(AddListObj.safeParse(newList(bothKeys(tree))).success).toBe(true);
  });

  it('does not stop a list without rules, or a change of the name of a stored list', () => {
    expect(AddListObj.safeParse(newList(null)).success).toBe(true);
    expect(AddListObj.safeParse(newList(undefined)).success).toBe(true);
    expect(UpdateListObj.safeParse({ name: 'New name', description: null }).success).toBe(true);
  });

  it('reads the tree that the server reads when the two stored trees differ', () => {
    const definition = {
      advancedFilterModel: group(rule('contains', 'Ottawa')),
      filterModel: { tags_expression: group(rule('contains', '')) },
    };
    expect(hasUnfinishedRule(definition)).toBe(false);
  });

  it.each([null, undefined, 'text', [], {}, { advancedFilterModel: 3 }])('is not found in %j', (definition) => {
    expect(hasUnfinishedRule(definition)).toBe(false);
  });
});
