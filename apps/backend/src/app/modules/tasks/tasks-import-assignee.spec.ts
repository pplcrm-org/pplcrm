import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { TasksController } from './controller';

/**
 * Which user an imported "assigned to" cell gives the task to (accounts-public-8). A name that two
 * users share must not go to whichever of them the database returns last, a user who can no longer
 * sign in must not get tasks, and an unassigned task must say why.
 */

// Untyped, as in the other import specs: the fixture inserts leave out columns the database fills in.
const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

type Reason = { row: number; reason: string };

describe('Tasks import: matching the assignee', () => {
  let tenantId: string;
  let samLee: string;
  let samFox: string;
  let importId: string;

  async function addUser(first_name: string, last_name: string | null, values: Record<string, unknown> = {}) {
    const id = rand();
    await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email: `user-${id}@example.com`,
        first_name,
        last_name,
        verified: true,
        role: 'user',
        password: 'argon2id$not-a-real-hash',
        createdby_id: id,
        updatedby_id: id,
        ...values,
      })
      .execute();
    return id;
  }

  /** Imports one task per cell and returns each task's assignee, in file order, and the import row. */
  async function importAssignees(...cells: string[]) {
    await new TasksController().processImportRows(
      importId,
      tenantId,
      samLee,
      0,
      cells.map((assigned_to, i) => ({ name: `Task ${i}`, assigned_to })),
    );
    const tasks = await db
      .selectFrom('tasks')
      .select(['name', 'assigned_to'])
      .where('tenant_id', '=', tenantId)
      .orderBy('name')
      .execute();
    const record = await db
      .selectFrom('data_imports')
      .select(['inserted_count', 'skipped_count', 'skip_reasons'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', importId)
      .executeTakeFirstOrThrow();
    return {
      assignees: tasks.map((t: { assigned_to: unknown }) => (t.assigned_to == null ? null : String(t.assigned_to))),
      inserted: Number(record.inserted_count),
      skipped: Number(record.skipped_count),
      reasons: record.skip_reasons as Reason[],
    };
  }

  beforeEach(async () => {
    tenantId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Task Import Tenant' }).execute();
    samLee = await addUser('Sam', 'Lee');
    samFox = await addUser('Sam', 'Fox');
    const row = await db
      .insertInto('data_imports')
      .values({
        tenant_id: tenantId,
        file_name: 'tasks.csv',
        source: 'tasks',
        row_count: 0,
        status: 'processing',
        createdby_id: samLee,
        updatedby_id: samLee,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    importId = String(row.id);
  });

  afterEach(async () => {
    await db.deleteFrom('tasks').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('data_imports').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('leaves the task unassigned and says so when the name fits two people', async () => {
    const result = await importAssignees('Sam');

    expect(result.assignees).toEqual([null]);
    expect(result).toMatchObject({ inserted: 1, skipped: 0 });
    expect(result.reasons).toHaveLength(1);
    expect(result.reasons[0]).toMatchObject({ row: 1, reason: expect.stringContaining('more than one person') });
  });

  it('assigns by full name and by email address', async () => {
    const result = await importAssignees('Sam Fox', `USER-${samFox}@example.com`, 'sam lee');

    expect(result.assignees).toEqual([samFox, samFox, samLee]);
    expect(result.reasons).toEqual([]);
  });

  it('does not consider a deactivated user', async () => {
    await db
      .updateTable('authusers')
      .set({ deactivated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', samLee)
      .execute();

    const result = await importAssignees('Sam', 'Sam Lee');

    expect(result.assignees).toEqual([samFox, null]);
    expect(result.reasons).toEqual([{ row: 2, reason: expect.stringContaining('no active user') }]);
  });

  it('does not match a deleted account by its replacement name', async () => {
    await addUser('Deleted user', null, { deleted_at: new Date() });

    const result = await importAssignees('Deleted user');

    expect(result.assignees).toEqual([null]);
  });

  it('assigns nobody and records nothing for an empty cell', async () => {
    const result = await importAssignees('  ');

    expect(result.assignees).toEqual([null]);
    expect(result.reasons).toEqual([]);
  });
});
