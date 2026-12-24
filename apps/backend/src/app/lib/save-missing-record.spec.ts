import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompaniesController } from '../modules/companies/controller';
import { HouseholdsController } from '../modules/households/controller';
import { ListsController } from '../modules/lists/controller';
import { NewslettersController } from '../modules/newsletters/controller';
import { PersonsService } from '../modules/persons/services/persons.service';
import { TagsController } from '../modules/tags/controller';
import { TasksController } from '../modules/tasks/controller';
import { BaseRepository, RECORD_GONE_MESSAGE } from './base.repo';
import { addRecord, removeMergeWorkspace, seedMergeWorkspace, type MergeWorkspace } from './test-utils/merge-workspace';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fixtures set only the columns the tests are about
const db = BaseRepository.dbInstance as any;

/**
 * Somebody has a record open while a colleague deletes it or merges it into another one. The update
 * then matches no row, and the page must not say "Saved".
 */
describe('saving a record that was deleted or merged meanwhile', () => {
  let w: MergeWorkspace;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['newsletters', 'lists', 'tags', 'tasks']) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeMergeWorkspace(w);
  });

  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  /** The id of a row that existed and was deleted. */
  const deletedRow = async (table: string, row: object): Promise<string> => {
    const { id } = await db
      .insertInto(table)
      .values({ ...by(), ...row })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).where('id', '=', id).execute();
    return String(id);
  };

  const updatesLoggedFor = async (id: string): Promise<number> => {
    const rows = await db
      .selectFrom('user_activity')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .where('entity_id', '=', id)
      .where('activity', '=', 'update')
      .execute();
    return rows.length;
  };

  const refused = { status: 404, message: RECORD_GONE_MESSAGE };

  it('stores the save of a person who exists', async () => {
    const id = await addRecord(w, 'persons');
    await new PersonsService().updatePerson(id, { notes: 'Called back' }, w.auth);
    const row = await db.selectFrom('persons').select('notes').where('id', '=', id).executeTakeFirstOrThrow();
    expect(row.notes).toBe('Called back');
    expect(await updatesLoggedFor(id)).toBe(1);
  });

  it('refuses a person who was merged into another, and logs no update', async () => {
    const service = new PersonsService();
    const [target_id, source_id] = [await addRecord(w, 'persons'), await addRecord(w, 'persons')];
    await service.mergePersons({ target_id, source_id }, w.auth);
    await expect(service.updatePerson(source_id, { notes: 'x' }, w.auth)).rejects.toMatchObject(refused);
    expect(await updatesLoggedFor(source_id)).toBe(0);
  });

  it('refuses a household that was merged into another', async () => {
    const households = new HouseholdsController();
    const [target, source] = [await addRecord(w, 'households'), await addRecord(w, 'households')];
    await households.mergeHouseholds(target, source, w.auth);
    const row = { notes: 'x', updatedby_id: w.userId };
    await expect(households.update({ tenant_id: w.tenantId, id: source, row })).rejects.toMatchObject(refused);
    expect(await updatesLoggedFor(source)).toBe(0);
  });

  it('refuses a deleted company, task and tag', async () => {
    const company = await deletedRow('companies', { name: 'Acme' });
    await expect(new CompaniesController().updateCompany(company, { phone: '1' }, w.auth)).rejects.toMatchObject(
      refused,
    );
    const task = await deletedRow('tasks', { name: 'Call' });
    await expect(new TasksController().updateTask(task, { name: 'New' }, w.auth)).rejects.toMatchObject(refused);
    const tag = await deletedRow('tags', { name: 'gala' });
    await expect(new TagsController().updateTag(tag, { color: '#112233' }, w.auth)).rejects.toMatchObject(refused);
  });

  it('refuses a deleted newsletter, saved by hand and automatically', async () => {
    const id = await deletedRow('newsletters', { name: 'June', campaign_id: w.campaignId, status: 'draft' });
    const newsletters = new NewslettersController();
    const save = (row: object, options = {}) =>
      newsletters.update({ tenant_id: w.tenantId, id, row: { ...row, updatedby_id: w.userId } }, options);
    await expect(save({ name: 'July' })).rejects.toMatchObject(refused);
    await expect(save({ name: 'July', status: 'draft' })).rejects.toMatchObject(refused);
    await expect(save({ name: 'July' }, { skipActivity: true })).rejects.toMatchObject(refused);
  });

  it('reports the first error of a list refresh when the list was deleted while it ran', async () => {
    const { id } = await db
      .insertInto('lists')
      .values({
        ...by(),
        name: 'Smart',
        object: 'people',
        is_dynamic: true,
        definition: '{}',
        campaign_id: w.campaignId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const lists = new ListsController();
    vi.spyOn(lists['getRepo'](), 'findRefreshBasis').mockImplementation(async () => {
      await db.deleteFrom('lists').where('tenant_id', '=', w.tenantId).where('id', '=', id).execute();
      throw new Error('the scan failed');
    });
    await expect(lists.executeListRefresh(w.tenantId, String(id), w.userId)).rejects.toThrow('the scan failed');
  });
});
