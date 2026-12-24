/**
 * Regression for commit 34479e7d: renaming or merging a tag rewrote web_forms.target_tags and the
 * definition tags/issues arrays but not the smart-list RULES, which hold the tag by NAME as the
 * `value` of a rule nested in definition.advancedFilterModel (older lists: filterModel.tags_expression).
 * The list then filtered on a name no record carried and silently matched nobody.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { ListsController } from '../lists/controller';
import { NewslettersController } from '../newsletters/controller';
import { TagsRepo } from './repositories/tags.repo';

const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

interface Tenant {
  tenantId: string;
  userId: string;
  campaignId: string;
}

describe('tag rename / merge rewrites smart-list rules by exact name', () => {
  const repo = new TagsRepo();
  const db = (BaseRepository as any)._db;
  const mine: Tenant = { tenantId: rand(), userId: rand(), campaignId: rand() };
  const other: Tenant = { tenantId: rand(), userId: rand(), campaignId: rand() };

  async function createTenant(t: Tenant): Promise<void> {
    await db.insertInto('tenants').values({ id: t.tenantId, name: 'Tag Rules Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: t.userId,
        tenant_id: t.tenantId,
        email: `tag-rules-${t.userId}@example.com`,
        password: 'password',
        first_name: 'Tag',
        last_name: 'Rules',
        verified: true,
        createdby_id: t.userId,
        updatedby_id: t.userId,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        id: t.campaignId,
        tenant_id: t.tenantId,
        admin_id: t.userId,
        name: 'Office',
        createdby_id: t.userId,
        updatedby_id: t.userId,
      })
      .execute();
  }

  beforeAll(async () => {
    await createTenant(mine);
    await createTenant(other);
  });

  afterAll(async () => {
    for (const t of [mine, other]) {
      for (const table of [
        'background_jobs',
        'user_activity',
        'newsletters',
        'campaign_subscriptions',
        'map_peoples_tags',
        'persons',
        'households',
        'lists',
        'tags',
        'campaigns',
        'authusers',
      ]) {
        await db.deleteFrom(table).where('tenant_id', '=', t.tenantId).execute();
      }
      await db.deleteFrom('tenants').where('id', '=', t.tenantId).execute();
    }
  });

  async function addTag(t: Tenant, name: string): Promise<string> {
    const row = await db
      .insertInto('tags')
      .values({ tenant_id: t.tenantId, name, createdby_id: t.userId, updatedby_id: t.userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  /** A smart list: nested rule groups (modern shape) plus the legacy filterModel.tags_expression. */
  function definitionFor(tagValue: string): Record<string, unknown> {
    return {
      advancedFilterModel: {
        combinator: 'and',
        rules: [
          { field: 'tags', operator: 'is', value: tagValue },
          { field: 'tags', operator: 'is', value: `${tagValue}-major` },
          { field: 'first_name', operator: 'is', value: tagValue }, // not a tag field: must stay
          { combinator: 'or', rules: [{ field: 'tags', operator: 'is', value: tagValue }] },
        ],
      },
      filterModel: { tags_expression: { rules: [{ field: 'tag', operator: 'is', value: tagValue }] } },
    };
  }

  async function addList(t: Tenant, definition: Record<string, unknown>): Promise<string> {
    const row = await db
      .insertInto('lists')
      .values({
        tenant_id: t.tenantId,
        campaign_id: t.campaignId,
        name: `list-${rand()}`,
        object: 'people',
        is_dynamic: true,
        definition: JSON.stringify(definition),
        createdby_id: t.userId,
        updatedby_id: t.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function definitionOf(t: Tenant, id: string): Promise<any> {
    const row = await db
      .selectFrom('lists')
      .select('definition')
      .where('tenant_id', '=', t.tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return row.definition;
  }

  it('renaming a tag rewrites exact-match rules only, in its own tenant only', async () => {
    const tagId = await addTag(mine, 'donor');
    const myList = await addList(mine, definitionFor('donor'));
    const theirList = await addList(other, definitionFor('donor'));

    await repo.renameTag({ tenant_id: mine.tenantId, id: tagId, new_name: 'supporter', user_id: mine.userId });

    const mineAfter = await definitionOf(mine, myList);
    const rules = mineAfter.advancedFilterModel.rules;
    expect(rules[0].value).toBe('supporter');
    expect(rules[1].value).toBe('donor-major');
    expect(rules[2].value).toBe('donor');
    expect(rules[3].rules[0].value).toBe('supporter');
    expect(mineAfter.filterModel.tags_expression.rules[0].value).toBe('supporter');

    expect(await definitionOf(other, theirList)).toEqual(definitionFor('donor'));
  });

  it('merging a tag rewrites exact-match rules to the target name only, in its own tenant only', async () => {
    const sourceId = await addTag(mine, 'donor');
    await addTag(mine, 'patron');
    const targetId = await addTag(mine, 'patron-target');
    const myList = await addList(mine, definitionFor('donor'));
    const theirList = await addList(other, definitionFor('donor'));

    await repo.mergeTags({ tenant_id: mine.tenantId, source_id: sourceId, target_id: targetId, user_id: mine.userId });

    const mineAfter = await definitionOf(mine, myList);
    const rules = mineAfter.advancedFilterModel.rules;
    expect(rules[0].value).toBe('patron-target');
    expect(rules[1].value).toBe('donor-major');
    expect(rules[2].value).toBe('donor');
    expect(rules[3].rules[0].value).toBe('patron-target');
    expect(mineAfter.filterModel.tags_expression.rules[0].value).toBe('patron-target');

    expect(await definitionOf(other, theirList)).toEqual(definitionFor('donor'));
  });

  // S5:RECORDS-3: a rule matches a tag whatever its capital letters, but only rules spelled exactly like
  // the stored name were rewritten. After a rename or a merge the other lists matched nobody.
  it('a rename reaches a rule typed with capital letters or spaces', async () => {
    const tagId = await addTag(mine, 'canvasser');
    const typed = await addList(mine, { ...definitionFor(' Canvasser'), tags: ['Canvasser', 'other'] });

    await repo.renameTag({ tenant_id: mine.tenantId, id: tagId, new_name: 'doorknocker', user_id: mine.userId });

    const after = await definitionOf(mine, typed);
    expect(after.advancedFilterModel.rules.map((r: any) => r.value)).toEqual([
      'doorknocker',
      ' Canvasser-major',
      ' Canvasser',
      undefined,
    ]);
    expect(after.filterModel.tags_expression.rules[0].value).toBe('doorknocker');
    expect(after.tags.sort()).toEqual(['doorknocker', 'other']);
  });

  describe('saving a smart list', () => {
    const lists = new ListsController();
    const auth = (): IAuthKeyPayload => ({
      tenant_id: mine.tenantId,
      user_id: mine.userId,
      name: 'Tag Rules',
      session_id: 'spec',
      role: 'owner',
    });
    const definition = {
      advancedFilterModel: {
        kind: 'group' as const,
        id: 'root',
        conjunction: 'AND' as const,
        rules: [
          { kind: 'rule' as const, id: 'r1', field: 'tags', op: 'equals', value: 'Donor ' },
          { kind: 'rule' as const, id: 'r2', field: 'issues', op: 'equals', value: 'Housing' },
          { kind: 'rule' as const, id: 'r3', field: 'first_name', op: 'equals', value: 'Dora' },
        ],
      },
    };
    const values = (stored: any): string[] => stored.advancedFilterModel.rules.map((r: any) => r.value);

    it('stores tag and issue names as tags store them, on create and on change', async () => {
      const created = await lists.addList(
        { name: `Typed ${rand()}`, object: 'people', is_dynamic: true, definition } as never,
        auth(),
      );
      const id = String((created as { id: unknown }).id);
      expect(values(await definitionOf(mine, id))).toEqual(['donor', 'housing', 'Dora']);

      const changed = structuredClone(definition);
      changed.advancedFilterModel.rules.reverse();
      await lists.updateList(id, { definition: changed } as never, auth());
      expect(values(await definitionOf(mine, id))).toEqual(['Dora', 'housing', 'donor']);
      // The caller's own object is not changed.
      expect(values(changed)).toEqual(['Dora', 'Housing', 'Donor ']);
    });
  });

  // Sweep finding mail-jobs-3: newsletters.segments holds tag names too. After a rename the
  // exclusion matched nobody, and the excluded people were emailed.
  describe('newsletter targeting', () => {
    async function addNewsletter(t: Tenant, segments: unknown, status = 'scheduled'): Promise<string> {
      const row = await db
        .insertInto('newsletters')
        .values({
          tenant_id: t.tenantId,
          campaign_id: t.campaignId,
          name: `newsletter-${rand()}`,
          status,
          segments: JSON.stringify(segments),
          createdby_id: t.userId,
          updatedby_id: t.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }

    async function newsletterOf(t: Tenant, id: string): Promise<any> {
      return db
        .selectFrom('newsletters')
        .selectAll()
        .where('tenant_id', '=', t.tenantId)
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
    }

    it('a rename reaches every stored form, in its own tenant only', async () => {
      const tagId = await addTag(mine, 'opponent');
      const targeting = { include: ['volunteer', 'opponent-major'], exclude: ['opponent'] };
      const scheduled = await addNewsletter(mine, targeting);
      const sent = await addNewsletter(mine, ['opponent', 'volunteer'], 'sent');
      const jsonText = await addNewsletter(mine, JSON.stringify(targeting));
      const commaText = await addNewsletter(mine, 'volunteer, opponent');
      const unrelated = await addNewsletter(mine, { include: ['volunteer'], exclude: [] });
      const unrelatedBefore = await newsletterOf(mine, unrelated);
      const theirs = await addNewsletter(other, targeting);

      await repo.renameTag({ tenant_id: mine.tenantId, id: tagId, new_name: 'opposition', user_id: mine.userId });

      const renamed = { include: ['volunteer', 'opponent-major'], exclude: ['opposition'] };
      expect((await newsletterOf(mine, scheduled)).segments).toEqual(renamed);
      expect((await newsletterOf(mine, sent)).segments).toEqual(['opposition', 'volunteer']);
      expect(JSON.parse((await newsletterOf(mine, jsonText)).segments)).toEqual(renamed);
      expect((await newsletterOf(mine, commaText)).segments).toBe('volunteer,opposition');
      expect(await newsletterOf(mine, unrelated)).toEqual(unrelatedBefore);
      expect((await newsletterOf(other, theirs)).segments).toEqual(targeting);
    });

    it('a merge keeps the excluded person excluded, without repeating the name', async () => {
      const sourceId = await addTag(mine, 'against');
      const targetId = await addTag(mine, 'against-us');
      const memberId = await addTag(mine, 'member');
      const audit = { createdby_id: mine.userId, updatedby_id: mine.userId };
      const household = await db
        .insertInto('households')
        .values({ tenant_id: mine.tenantId, campaign_id: mine.campaignId, ...audit })
        .returning('id')
        .executeTakeFirstOrThrow();
      const addSubscriber = async (name: string, tagIds: string[]): Promise<string> => {
        const email = `${name}-${mine.tenantId}@example.com`;
        const person = await db
          .insertInto('persons')
          .values({
            tenant_id: mine.tenantId,
            campaign_id: mine.campaignId,
            household_id: household.id,
            first_name: name,
            email,
            ...audit,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await db
          .insertInto('campaign_subscriptions')
          .values({
            tenant_id: mine.tenantId,
            campaign_id: mine.campaignId,
            person_id: person.id,
            email,
            status: 'subscribed',
            ...audit,
          })
          .execute();
        for (const tag_id of tagIds) {
          await db
            .insertInto('map_peoples_tags')
            .values({ tenant_id: mine.tenantId, person_id: person.id, tag_id, ...audit })
            .execute();
        }
        return String(person.id);
      };
      const kept = await addSubscriber('kept', [memberId]);
      await addSubscriber('excluded', [memberId, sourceId]);
      const id = await addNewsletter(mine, { include: ['member'], exclude: ['against', 'against-us'] });

      await repo.mergeTags({
        tenant_id: mine.tenantId,
        source_id: sourceId,
        target_id: targetId,
        user_id: mine.userId,
      });

      const newsletter = await newsletterOf(mine, id);
      expect(newsletter.segments).toEqual({ include: ['member'], exclude: ['against-us'] });
      const query = await new NewslettersController().buildRecipientQuery(mine.tenantId, newsletter);
      const recipients: { id: unknown }[] = await query.select('persons.id').execute();
      expect(recipients.map((r) => String(r.id))).toEqual([kept]);
    });

    it('a merge puts the surviving name in place of the old one', async () => {
      const sourceId = await addTag(mine, 'hostile');
      const targetId = await addTag(mine, 'unfriendly');
      const id = await addNewsletter(mine, { include: ['member'], exclude: ['hostile'] });

      await repo.mergeTags({
        tenant_id: mine.tenantId,
        source_id: sourceId,
        target_id: targetId,
        user_id: mine.userId,
      });

      expect((await newsletterOf(mine, id)).segments).toEqual({ include: ['member'], exclude: ['unfriendly'] });
    });
  });
});
