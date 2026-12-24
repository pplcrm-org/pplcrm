import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CompaniesController } from '../modules/companies/controller';
import { HouseholdsController } from '../modules/households/controller';
import { TasksController } from '../modules/tasks/controller';
import { TeamsController } from '../modules/teams/controller';
import { BaseRepository } from './base.repo';
import { addRecord, removeMergeWorkspace, seedMergeWorkspace, type MergeWorkspace } from './test-utils/merge-workspace';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fixtures set only the columns the tests are about
const db = BaseRepository.dbInstance as any;

/** The activity log is where an administrator finds out who deleted or merged records. */
describe('the activity log of deletes and merges', () => {
  let w: MergeWorkspace;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
  });

  afterEach(async () => {
    for (const table of ['tasks', 'teams']) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeMergeWorkspace(w);
  });

  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  const logged = async (entity: string) => {
    const rows: { user_id: string }[] = await db
      .selectFrom('user_activity')
      .select(['activity', 'entity_id', 'quantity', 'metadata', 'user_id'])
      .where('tenant_id', '=', w.tenantId)
      .where('entity', '=', entity)
      .execute();
    for (const row of rows) expect(String(row.user_id)).toBe(w.userId);
    return rows;
  };

  const bulkDelete = (count: number) => [
    expect.objectContaining({
      activity: 'delete',
      entity_id: null,
      quantity: count,
      metadata: { action: 'bulk_delete', count },
    }),
  ];

  it('has one entry with the count when several households are deleted', async () => {
    const ids = [await addRecord(w, 'households'), await addRecord(w, 'households')];
    // The placeholder household is left out of the delete, so it is not counted.
    await new HouseholdsController().deleteManyForTenant(w.auth, [...ids, w.placeholderId]);
    expect(await logged('households')).toEqual(bulkDelete(2));
  });

  it('has one entry with the count when several companies or tasks are deleted', async () => {
    const ids = [await addRecord(w, 'companies'), await addRecord(w, 'companies')];
    await new CompaniesController().deleteManyAndLog(w.tenantId, ids, w.userId);
    expect(await logged('companies')).toEqual(bulkDelete(2));

    const task = await db
      .insertInto('tasks')
      .values({ name: 'Call', ...by() })
      .returning('id')
      .executeTakeFirstOrThrow();
    await new TasksController().deleteManyAndLog(w.tenantId, [String(task.id)], w.userId);
    expect(await logged('tasks')).toEqual(bulkDelete(1));
  });

  it('has no entry when nothing was deleted', async () => {
    await new CompaniesController().deleteManyAndLog(w.tenantId, ['1'], w.userId);
    expect(await logged('companies')).toEqual([]);
  });

  it('has an entry when a team is deleted', async () => {
    const team = await db
      .insertInto('teams')
      .values({ name: 'Door team', ...by() })
      .returning('id')
      .executeTakeFirstOrThrow();
    await new TeamsController().deleteTeam(w.auth, String(team.id));
    expect(await logged('teams')).toMatchObject([{ activity: 'delete', entity_id: String(team.id) }]);
  });

  it('has an entry on the kept record when two households are merged', async () => {
    const target_id = await addRecord(w, 'households', { street_num: '12', street1: 'Main St', city: 'Toronto' });
    const source_id = await addRecord(w, 'households');
    await new HouseholdsController().mergeHouseholds(target_id, source_id, w.auth);
    expect(await logged('households')).toMatchObject([
      {
        activity: 'merge',
        entity_id: target_id,
        metadata: { target_id, source_id, entity_label: '12 Main St, Toronto' },
      },
    ]);
  });

  it('has an entry on the kept record when two companies are merged', async () => {
    const target_id = await addRecord(w, 'companies', { name: 'Birch Ltd' });
    const source_id = await addRecord(w, 'companies');
    await new CompaniesController().mergeCompanies(target_id, source_id, w.auth);
    expect(await logged('companies')).toMatchObject([
      { activity: 'merge', entity_id: target_id, metadata: { target_id, source_id, entity_label: 'Birch Ltd' } },
    ]);
  });
});
