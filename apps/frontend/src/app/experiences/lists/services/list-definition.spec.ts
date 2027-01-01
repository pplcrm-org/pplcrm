import { MEMBER_NUMBER, PAID, RENEWAL, SHIRT } from '@frontend/testing/custom-fields';
import { describe, expect, it } from 'vitest';

import { describeListDefinition } from './list-definition';

const rule = (id: string, field: string, value: string) => ({ kind: 'rule', id, field, op: 'equals', value });
const group = (conjunction: 'AND' | 'OR', ...rules: unknown[]) => ({ kind: 'group', id: 'g', conjunction, rules });
const sentence = (root: unknown) => describeListDefinition({ advancedFilterModel: root });

const ottawa = rule('1', 'city', 'Ottawa');
const toronto = rule('2', 'city', 'Toronto');
const smith = rule('3', 'last_name', 'Smith');

/** The Definition column on the Lists page. */
describe('describeListDefinition', () => {
  it.each([
    ['custom_field_8', 'lte', '2027-01-31', "Renewal is on or before '2027-01-31'"],
    ['custom_field_7', 'gt', '100', "Member number is more than '100'"],
    ['custom_field_10', 'eq', 'false', "Paid is 'No'"],
    ['custom_field_9', 'neq', 'M', "Shirt is set, but not 'M'"],
    ['custom_field_9', 'isEmpty', undefined, 'Shirt is not set'],
    ['custom_field_404', 'isEmpty', undefined, 'Custom field is empty'],
  ])('names a custom field and words its rule by its type: %s %s', (field, op, value, text) => {
    const rule = { kind: 'rule', id: 'a', field, op, value };
    const definition = { advancedFilterModel: { kind: 'group', id: 'root', conjunction: 'AND', rules: [rule] } };
    expect(describeListDefinition(definition, 'Ward', [MEMBER_NUMBER, RENEWAL, PAID, SHIRT])).toBe(text);
  });

  it('control: joins the rules of one group without brackets', () => {
    expect(sentence(group('AND', ottawa, smith))).toBe("City equals 'Ottawa' and Last name equals 'Smith'");
  });

  // G4-8: both lists had the same sentence, although their members differ.
  it('puts brackets around a group inside a group', () => {
    expect(sentence(group('AND', group('OR', ottawa, toronto), smith))).toBe(
      "(City equals 'Ottawa' or City equals 'Toronto') and Last name equals 'Smith'",
    );
    expect(sentence(group('OR', ottawa, group('AND', toronto, smith)))).toBe(
      "City equals 'Ottawa' or (City equals 'Toronto' and Last name equals 'Smith')",
    );
  });

  it('keeps the brackets when the group stands alone inside another group', () => {
    expect(sentence(group('AND', group('AND', group('OR', ottawa, toronto)), smith))).toBe(
      "(City equals 'Ottawa' or City equals 'Toronto') and Last name equals 'Smith'",
    );
  });

  it('leaves the brackets out where they say nothing', () => {
    expect(sentence(group('AND', group('OR', ottawa), smith))).toBe(
      "City equals 'Ottawa' and Last name equals 'Smith'",
    );
    expect(sentence(group('AND', group('OR', ottawa, toronto)))).toBe("City equals 'Ottawa' or City equals 'Toronto'");
  });
});
