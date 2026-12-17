/**
 * Regression for commit 34479e7d: renaming or merging a tag rewrote web_forms.target_tags and the
 * definition tags/issues arrays but not the smart-list RULES, which hold the tag by NAME as the
 * `value` of a rule nested in definition.advancedFilterModel (older lists: filterModel.tags_expression).
 * The list then filtered on a name no record carried and silently matched nobody.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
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
      for (const table of ['lists', 'tags', 'campaigns', 'authusers']) {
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
});
