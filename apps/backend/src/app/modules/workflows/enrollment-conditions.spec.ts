import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addAutomation,
  addPeople,
  type AutomationWorkspace,
  enrolledIn,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { WorkflowsController } from './controller';

/** "Only enroll if": which people an automation starts for. A wrong answer here emails the wrong people. */
describe('the conditions of an automation', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  let w: AutomationWorkspace;
  let dana: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    [dana] = (await addPeople(w, 'Dana')) as [string];
    await db.updateTable('persons').set({ last_name: 'Okafor' }).where('id', '=', dana).execute();
  });
  afterEach(async () => {
    await removeWorkspace(w);
  });

  async function starts(conditions: object | undefined): Promise<boolean> {
    const id = await addAutomation(w, { trigger_type: 'manual', conditions });
    await new WorkflowsController().triggerWorkflow(w.tenantId, dana, 'manual', null);
    return (await enrolledIn(w, id)).length === 1;
  }
  const rule = (field: string, op: string, value: unknown) => ({ field, op, value });
  const YES = rule('first_name', 'is', 'dana');
  const NO = rule('first_name', 'is', 'Lee');

  it.each([
    { what: 'no conditions', conditions: undefined, expected: true },
    { what: 'a name that is the same, whatever the capitals', conditions: { rules: [YES] }, expected: true },
    { what: 'another name', conditions: { rules: [NO] }, expected: false },
    { what: 'is not, for another name', conditions: { rules: [rule('first_name', 'is_not', 'Lee')] }, expected: true },
    {
      what: 'is not, for the same name',
      conditions: { rules: [rule('first_name', 'is_not', 'Dana')] },
      expected: false,
    },
    { what: 'contains a part', conditions: { rules: [rule('last_name', 'contains', 'KAF')] }, expected: true },
    { what: 'contains something else', conditions: { rules: [rule('last_name', 'contains', 'xyz')] }, expected: false },
    { what: 'all of two, one not met', conditions: { conjunction: 'AND', rules: [YES, NO] }, expected: false },
    { what: 'any of two, one met', conditions: { conjunction: 'OR', rules: [NO, YES] }, expected: true },
    { what: 'any of two, none met', conditions: { conjunction: 'OR', rules: [NO, NO] }, expected: false },
    {
      what: 'a group inside',
      conditions: { conjunction: 'AND', rules: [YES, { kind: 'group', conjunction: 'OR', rules: [NO, NO] }] },
      expected: false,
    },
  ])('$what: starts $expected', async ({ conditions, expected }) => {
    expect(await starts(conditions)).toBe(expected);
  });

  describe('a condition on the last name that Okafor does not meet', () => {
    it('does not start for "is Price"', async () => {
      expect(await starts({ rules: [rule('last_name', 'is', 'Price')] })).toBe(false);
    });

    it('does not start for "is at least Price"', async () => {
      expect(await starts({ rules: [rule('last_name', 'at_least', 'Price')] })).toBe(false);
    });
  });

  /** "Is at least" compares numbers. Without a number on both sides it has no answer, and that is "not met". */
  describe('"is at least"', () => {
    const lastNameIs = async (value: string | null): Promise<void> => {
      await db.updateTable('persons').set({ last_name: value }).where('id', '=', dana).execute();
    };

    it.each([
      { what: 'a larger number than asked', stored: '42', op: 'at_least', asked: '40', expected: true },
      { what: 'the same number as asked', stored: '42', op: 'at_least', asked: 42, expected: true },
      { what: 'a smaller number than asked', stored: '42', op: 'at_least', asked: '50', expected: false },
      { what: 'a larger number, stored rule with "gte"', stored: '42', op: 'gte', asked: '40', expected: true },
      { what: 'a name, asked for a name', stored: 'Okafor', op: 'at_least', asked: 'Adams', expected: false },
      { what: 'a name, asked for a number', stored: 'Okafor', op: 'at_least', asked: '0', expected: false },
      { what: 'a name, stored rule with "gte"', stored: 'Okafor', op: 'gte', asked: 'Adams', expected: false },
      { what: 'a number, asked for a name', stored: '42', op: 'at_least', asked: 'Price', expected: false },
      { what: 'nothing stored, asked for zero', stored: null, op: 'at_least', asked: '0', expected: false },
      { what: 'a blank stored, asked for zero', stored: ' ', op: 'at_least', asked: '0', expected: false },
      { what: 'a number, asked for nothing', stored: '42', op: 'at_least', asked: '', expected: false },
      { what: 'a number, asked for no value at all', stored: '42', op: 'at_least', asked: undefined, expected: false },
      { what: 'a number, asked for "yes"', stored: '42', op: 'at_least', asked: true, expected: false },
    ])('$what: starts $expected', async ({ stored, op, asked, expected }) => {
      await lastNameIs(stored);
      expect(await starts({ rules: [rule('last_name', op, asked)] })).toBe(expected);
    });

    it('does not start for anybody when the email is compared with it', async () => {
      expect(await starts({ rules: [rule('email', 'at_least', 'a')] })).toBe(false);
      expect(await starts({ rules: [rule('first_name', 'at_least', 'Dana')] })).toBe(false);
    });
  });
});
