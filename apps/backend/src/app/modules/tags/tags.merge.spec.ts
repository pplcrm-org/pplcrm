import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { WorkflowsRepo } from '../workflows/repositories/workflows.repo';
import { TagsRepo } from './repositories/tags.repo';

/**
 * mergeTags used to load BOTH tags' entire memberships into JS Sets and re-point them one
 * INSERT round-trip per person/household inside one transaction — minutes of lock-holding for a
 * tag applied to tens of thousands of people. It is now one INSERT … SELECT … WHERE NOT EXISTS
 * plus one DELETE per mapping table. These tests pin the merge SEMANTICS the rewrite must
 * preserve: source-only members gain the target, overlapping members are not duplicated, no
 * source mapping survives, and the source tag row is gone.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('TagsRepo.mergeTags', () => {
  const repo = new TagsRepo();
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let sourceTagId: string;
  let targetTagId: string;
  let sourceOnlyPersonId: string;
  let bothTagsPersonId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    householdId = rand();

    await db.insertInto('tenants').values({ id: tenantId, name: 'Tag Merge Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `merger-${userId}@example.com`,
        first_name: 'Merger',
        last_name: 'Person',
        verified: true,
        role: 'user',
        password: 'not-a-real-hash',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Office',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    const sourceTag = await db
      .insertInto('tags')
      .values({ tenant_id: tenantId, name: 'merge-source', createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    sourceTagId = String(sourceTag.id);
    const targetTag = await db
      .insertInto('tags')
      .values({ tenant_id: tenantId, name: 'merge-target', createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    targetTagId = String(targetTag.id);

    const sourceOnly = await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'SourceOnly',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    sourceOnlyPersonId = String(sourceOnly.id);
    const both = await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'BothTags',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    bothTagsPersonId = String(both.id);

    const personTagRows = [
      { person_id: sourceOnlyPersonId, tag_id: sourceTagId },
      { person_id: bothTagsPersonId, tag_id: sourceTagId },
      { person_id: bothTagsPersonId, tag_id: targetTagId },
    ];
    for (const row of personTagRows) {
      await db
        .insertInto('map_peoples_tags')
        .values({ tenant_id: tenantId, ...row, createdby_id: userId, updatedby_id: userId })
        .execute();
    }
    // The household carries only the source tag.
    await db
      .insertInto('map_households_tags')
      .values({
        tenant_id: tenantId,
        household_id: householdId,
        tag_id: sourceTagId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('workflow_steps').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('workflows').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('map_households_tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function personTagRows(): Promise<Array<{ person_id: string; tag_id: string }>> {
    const rows = await db
      .selectFrom('map_peoples_tags')
      .select(['person_id', 'tag_id'])
      .where('tenant_id', '=', tenantId)
      .execute();
    return rows.map((r: { person_id: unknown; tag_id: unknown }) => ({
      person_id: String(r.person_id),
      tag_id: String(r.tag_id),
    }));
  }

  it('re-points source-only members, deduplicates overlapping members, and drops the source tag', async () => {
    const survivor = await repo.mergeTags({
      tenant_id: tenantId,
      source_id: sourceTagId,
      target_id: targetTagId,
      user_id: userId,
    });
    expect(String(survivor?.id)).toBe(targetTagId);

    const rows = await personTagRows();
    // Source-only person now carries the target; the person who had both keeps exactly ONE row.
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { person_id: sourceOnlyPersonId, tag_id: targetTagId },
        { person_id: bothTagsPersonId, tag_id: targetTagId },
      ]),
    );

    const householdRows = await db
      .selectFrom('map_households_tags')
      .select(['household_id', 'tag_id'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(householdRows).toHaveLength(1);
    expect(String(householdRows[0].tag_id)).toBe(targetTagId);

    const sourceTag = await db
      .selectFrom('tags')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', sourceTagId)
      .executeTakeFirst();
    expect(sourceTag).toBeUndefined();
  });

  it('merging is idempotent-safe when the source has no members beyond the overlap', async () => {
    // Remove the source-only mapping so every source member already carries the target.
    await db
      .deleteFrom('map_peoples_tags')
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', sourceOnlyPersonId)
      .execute();

    await repo.mergeTags({
      tenant_id: tenantId,
      source_id: sourceTagId,
      target_id: targetTagId,
      user_id: userId,
    });

    const rows = await personTagRows();
    expect(rows).toEqual([{ person_id: bothTagsPersonId, tag_id: targetTagId }]);
  });

  it('refuses to merge a tag into itself', async () => {
    await expect(
      repo.mergeTags({ tenant_id: tenantId, source_id: sourceTagId, target_id: sourceTagId, user_id: userId }),
    ).rejects.toThrow('Choose two different tags to merge.');
  });

  // Sweep findings records-5 and mail-jobs-10: automations hold the tag's id, which the merge deletes.
  describe('automations that use the tag', () => {
    async function addWorkflow(triggerType: string, triggerEventId: string, status = 'active'): Promise<string> {
      const row = await db
        .insertInto('workflows')
        .values({
          tenant_id: tenantId,
          name: 'Tag automation',
          trigger_type: triggerType,
          trigger_event_id: triggerEventId,
          status,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }

    async function addTagStep(workflowId: string): Promise<string> {
      const row = await db
        .insertInto('workflow_steps')
        .values({
          tenant_id: tenantId,
          workflow_id: workflowId,
          step_number: 1,
          kind: 'add_tag',
          config: JSON.stringify({ tag_id: sourceTagId, tag_name: 'merge-source', other: 'kept' }),
          delay_days: 0,
          delay_unit: 'days',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }

    const triggerOf = async (id: string): Promise<string> =>
      (
        await db
          .selectFrom('workflows')
          .select('trigger_event_id')
          .where('tenant_id', '=', tenantId)
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).trigger_event_id;

    /** Waits until a statement on `workflows` in this database waits for a lock. */
    async function mergeIsWaiting(): Promise<void> {
      await vi.waitFor(
        async () => {
          const { rows } = await sql`
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%update%workflows%'
          `.execute(db);
          expect(rows).toHaveLength(1);
        },
        { timeout: 5000, interval: 20 },
      );
    }

    const configOf = async (id: string): Promise<unknown> =>
      (
        await db
          .selectFrom('workflow_steps')
          .select('config')
          .where('tenant_id', '=', tenantId)
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).config;

    it('follow the merge: trigger and add-tag step name the surviving tag', async () => {
      const onTag = await addWorkflow('tag_added', sourceTagId);
      const paused = await addWorkflow('tag_added', sourceTagId, 'paused');
      // Holds a form id that happens to be the same number.
      const onForm = await addWorkflow('web_form_submitted', sourceTagId);
      const stepId = await addTagStep(onForm);

      await repo.mergeTags({ tenant_id: tenantId, source_id: sourceTagId, target_id: targetTagId, user_id: userId });

      expect(await triggerOf(onTag)).toBe(targetTagId);
      expect(await triggerOf(paused)).toBe(targetTagId);
      expect(await triggerOf(onForm)).toBe(sourceTagId);
      expect(await configOf(stepId)).toEqual({ tag_id: targetTagId, tag_name: 'merge-target', other: 'kept' });

      const started = await new WorkflowsRepo().findActiveWorkflowsForTrigger({
        tenant_id: tenantId,
        trigger_type: 'tag_added',
        trigger_event_id: targetTagId,
      });
      expect(started.map((w) => String(w.id))).toEqual([onTag]);
      const enrolled = await db
        .selectFrom('workflow_enrollments')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .execute();
      expect(enrolled).toHaveLength(0);
    });

    // Noted in the review of the 2026-12-22 repairs. The automation job holds the automation while it runs
    // a step. The merge must ask for the automation before it writes the rows that a step also writes, or
    // each waits for the other and Postgres stops one of them.
    it('do not deadlock with a merge while one of them adds the surviving tag', async () => {
      const onTag = await addWorkflow('tag_added', sourceTagId);
      let merge: Promise<unknown> = Promise.resolve();

      await db.transaction().execute(async (trx: typeof db) => {
        await trx
          .selectFrom('workflows')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .where('id', '=', onTag)
          .forShare()
          .execute();
        merge = repo.mergeTags({
          tenant_id: tenantId,
          source_id: sourceTagId,
          target_id: targetTagId,
          user_id: userId,
        });
        // Looked at after this transaction ends; until then a failure must not be unhandled.
        merge.catch(() => undefined);
        await mergeIsWaiting();
        await trx
          .insertInto('map_peoples_tags')
          .values({
            tenant_id: tenantId,
            person_id: sourceOnlyPersonId,
            tag_id: targetTagId,
            createdby_id: userId,
            updatedby_id: userId,
          })
          .execute();
      });

      await merge;
      expect(await triggerOf(onTag)).toBe(targetTagId);
      expect((await personTagRows()).map((row) => row.tag_id)).toEqual([targetTagId, targetTagId]);
    });

    it('show the new name after a rename', async () => {
      const stepId = await addTagStep(await addWorkflow('manual', ''));

      await repo.renameTag({ tenant_id: tenantId, id: sourceTagId, new_name: 'renamed', user_id: userId });

      expect(await configOf(stepId)).toEqual({ tag_id: sourceTagId, tag_name: 'renamed', other: 'kept' });
    });

    it('of another workspace are left alone', async () => {
      const other = String(BigInt(tenantId) + 1n);
      const otherUser = String(BigInt(userId) + 1n);
      try {
        await db.insertInto('tenants').values({ id: other, name: 'Other' }).execute();
        await db
          .insertInto('authusers')
          .values({
            id: otherUser,
            tenant_id: other,
            email: `other-${otherUser}@example.com`,
            first_name: 'Other',
            last_name: 'Person',
            verified: true,
            password: 'not-a-real-hash',
            createdby_id: otherUser,
            updatedby_id: otherUser,
          })
          .execute();
        const theirWorkflow = await db
          .insertInto('workflows')
          .values({
            tenant_id: other,
            name: 'Theirs',
            trigger_type: 'tag_added',
            trigger_event_id: sourceTagId,
            status: 'active',
            createdby_id: otherUser,
            updatedby_id: otherUser,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const theirConfig = { tag_id: sourceTagId, tag_name: 'theirs' };
        await db
          .insertInto('workflow_steps')
          .values({
            tenant_id: other,
            workflow_id: theirWorkflow.id,
            step_number: 1,
            kind: 'add_tag',
            config: JSON.stringify(theirConfig),
            delay_days: 0,
            delay_unit: 'days',
          })
          .execute();

        await repo.mergeTags({ tenant_id: tenantId, source_id: sourceTagId, target_id: targetTagId, user_id: userId });

        const theirs = await db
          .selectFrom('workflows')
          .select('trigger_event_id')
          .where('tenant_id', '=', other)
          .executeTakeFirstOrThrow();
        expect(theirs.trigger_event_id).toBe(sourceTagId);
        const theirStep = await db
          .selectFrom('workflow_steps')
          .select('config')
          .where('tenant_id', '=', other)
          .executeTakeFirstOrThrow();
        expect(theirStep.config).toEqual(theirConfig);
      } finally {
        await db.deleteFrom('workflow_steps').where('tenant_id', '=', other).execute();
        await db.deleteFrom('workflows').where('tenant_id', '=', other).execute();
        await db.deleteFrom('authusers').where('tenant_id', '=', other).execute();
        await db.deleteFrom('tenants').where('id', '=', other).execute();
      }
    });
  });
});
