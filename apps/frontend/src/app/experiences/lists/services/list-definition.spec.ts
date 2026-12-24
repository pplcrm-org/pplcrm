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
