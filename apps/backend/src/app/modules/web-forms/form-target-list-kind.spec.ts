import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { ListsController } from '../lists/controller';
import { ensureSystemLists } from '../lists/system-lists';
import { WebFormsController } from './controller';
import {
  addForm,
  outcomeOf,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  type FormWorkspace,
} from './test-utils/public-form-workspace';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

const REFUSAL = 'Form responses can only be added to a static list of people. Remove "';

/** Only a static list of people keeps the visitors a form adds to it. */
describe('the list a form adds its responses to', () => {
  let w: FormWorkspace;
  let form: string;
  const auth = () => ({ tenant_id: w.tenantId, user_id: w.userId, session_id: 'spec', name: 'Sam Staff' });

  beforeEach(async () => {
    w = await seedFormWorkspace();
    form = await addForm(w, 'news');
  });

  afterEach(async () => {
    await removeFormWorkspace(w);
  });

  const addList = async (row: Record<string, unknown>): Promise<string> => {
    const created = await db
      .insertInto('lists')
      .values({
        tenant_id: w.tenantId,
        campaign_id: w.officeId,
        name: 'Rally',
        object: 'people',
        is_dynamic: false,
        createdby_id: w.userId,
        updatedby_id: w.userId,
        ...row,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(created.id);
  };

  /** Saves the list on the form as the Forms page does, then a visitor submits the form. */
  const chooseAndSubmit = async (list: string): Promise<string> => {
    const saved = await outcomeOf(new WebFormsController().updateFormLive(form, { target_lists: [list] }, auth()));
    await submitForm(w, 'news', { email: 'visitor@example.com' });
    return saved;
  };

  const members = async (list: string): Promise<number> => {
    const rows = await db
      .selectFrom('map_lists_persons')
      .select('person_id')
      .where('tenant_id', '=', w.tenantId)
      .where('list_id', '=', list)
      .execute();
    return rows.length;
  };

  it('keeps the visitor on a list that staff fill by hand', async () => {
    const list = await addList({});
    expect(await chooseAndSubmit(list)).toBe('saved');
    await new ListsController().executeListRefresh(w.tenantId, list, w.userId);
    expect(await members(list)).toBe(1);
  });

  const allVolunteers = async (): Promise<string> => {
    await ensureSystemLists({ tenant_id: w.tenantId, campaign_id: w.officeId, user_id: w.userId });
    const smart = await db
      .selectFrom('lists')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .where('system_key', '=', 'all_volunteers')
      .executeTakeFirstOrThrow();
    return String(smart.id);
  };
  const attach = (list: string) =>
    db
      .insertInto('map_web_forms_lists')
      .values({
        tenant_id: w.tenantId,
        web_form_id: form,
        list_id: list,
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
  const attached = async (): Promise<string[]> => {
    const rows: { list_id: string }[] = await db
      .selectFrom('map_web_forms_lists')
      .select('list_id')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    return rows.map((row) => String(row.list_id));
  };

  it('cannot be a smart list, whose next refresh would drop the visitor', async () => {
    const list = await allVolunteers();
    expect(await chooseAndSubmit(list)).toContain(REFUSAL);
    expect(await attached()).toEqual([]);
  });

  it('cannot be a list of households, which never shows a person', async () => {
    const list = await addList({ name: 'Streets', object: 'households' });
    expect(await chooseAndSubmit(list)).toContain(`${REFUSAL}Streets"`);
  });

  it('is refused on a donation page too', async () => {
    const list = await allVolunteers();
    const controller = new WebFormsController();
    expect(
      await outcomeOf(controller.addForm({ name: 'Give', target_lists: [list], form_type: 'donation' }, auth())),
    ).toContain(REFUSAL);
    expect(await outcomeOf(controller.updateForm(form, { target_lists: [list] }, auth()))).toContain(REFUSAL);
  });

  it('may stay when the form already had it, and can be removed', async () => {
    const list = await allVolunteers();
    const other = await addList({});
    await attach(list);
    const save = (lists: string[]) =>
      outcomeOf(new WebFormsController().updateFormLive(form, { target_lists: lists }, auth()));
    expect(await save([list, other])).toBe('saved');
    expect((await attached()).sort()).toEqual([list, other].sort());
    expect(await save([other])).toBe('saved');
    expect(await attached()).toEqual([other]);
  });
});
