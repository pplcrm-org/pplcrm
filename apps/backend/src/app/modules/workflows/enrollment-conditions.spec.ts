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

  describe('the rules of a smart list', () => {
    const CAMPAIGN_RULE = { rules: [rule('support_level', 'eq', 'strong')] };

    async function startsIn(campaignId: string | null, conditions: object): Promise<boolean> {
      const id = await addAutomation(w, { trigger_type: 'manual', conditions });
      await db.updateTable('workflows').set({ conditions_campaign_id: campaignId }).where('id', '=', id).execute();
      await new WorkflowsController().triggerWorkflow(w.tenantId, dana, 'manual', null);
      return (await enrolledIn(w, id)).includes(dana);
    }

    beforeEach(async () => {
      await db
        .insertInto('campaign_person_facts')
        .values({
          tenant_id: w.tenantId,
          campaign_id: w.campaignId,
          person_id: dana,
          support_level: 'strong',
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
    });
    afterEach(async () => {
      await db.deleteFrom('campaign_person_facts').where('tenant_id', '=', w.tenantId).execute();
    });

    it('read the support level of the campaign the conditions are about', async () => {
      expect(await startsIn(w.campaignId, CAMPAIGN_RULE)).toBe(true);
      expect(await startsIn(w.campaignId, { rules: [rule('support_level', 'eq', 'against')] })).toBe(false);
    });

    it('know nothing about a campaign when none was chosen', async () => {
      expect(await startsIn(null, CAMPAIGN_RULE)).toBe(false);
    });

    it('read the tags of the contact', async () => {
      const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
      const tagged = { rules: [rule('tags', 'equals', 'vip')] };
      expect(await startsIn(w.campaignId, tagged)).toBe(false);
      const tag = await db
        .insertInto('tags')
        .values({ ...by, name: 'vip', type: 'tag' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('map_peoples_tags')
        .values({ ...by, person_id: dana, tag_id: tag.id })
        .execute();
      expect(await startsIn(w.campaignId, tagged)).toBe(true);
    });

    it('combine with a name rule in one group and in a group inside', async () => {
      const supportIsStrong = CAMPAIGN_RULE.rules[0];
      expect(await startsIn(w.campaignId, { conjunction: 'AND', rules: [YES, supportIsStrong] })).toBe(true);
      expect(await startsIn(w.campaignId, { conjunction: 'AND', rules: [NO, supportIsStrong] })).toBe(false);
      expect(await startsIn(w.campaignId, { conjunction: 'OR', rules: [NO, supportIsStrong] })).toBe(true);
      const inside = { kind: 'group', conjunction: 'OR', rules: [NO, supportIsStrong] };
      expect(await startsIn(w.campaignId, { conjunction: 'AND', rules: [YES, inside] })).toBe(true);
    });

    it('are met by nobody when a number is asked for and none is given', async () => {
      expect(await startsIn(w.campaignId, { rules: [rule('last_donation_days', 'lte', 'soon')] })).toBe(false);
    });

    it('leave the transaction of the caller usable', async () => {
      const id = await addAutomation(w, { trigger_type: 'manual', conditions: CAMPAIGN_RULE });
      await db.updateTable('workflows').set({ conditions_campaign_id: w.campaignId }).where('id', '=', id).execute();
      await db.transaction().execute(async (trx: never) => {
        await new WorkflowsController().triggerWorkflow(w.tenantId, dana, 'manual', null, trx);
      });
      expect(await enrolledIn(w, id)).toEqual([dana]);
    });
  });
});
