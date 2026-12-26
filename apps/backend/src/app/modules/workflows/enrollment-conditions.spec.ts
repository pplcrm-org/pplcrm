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

    // KNOWN DEFECT TR-A3-1: evaluateRule compares "at least" as numbers and counts it as met when either side is
    // not a number. The editor offers "is at least" for first name, last name and email only, so it leaves nobody
    // out. If the comparison is removed from the editor instead, change this test together with it.
    it.fails('does not start for "is at least Price"', async () => {
      expect(await starts({ rules: [rule('last_name', 'at_least', 'Price')] })).toBe(false);
    });
  });
});
