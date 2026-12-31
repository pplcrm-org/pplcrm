import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addForm,
  outcomeOf,
  removeFormWorkspace,
  seedFormWorkspace,
  submitForm,
  type FormWorkspace,
} from './test-utils/public-form-workspace';
import { WebFormsController } from './controller';
import { WebFormsRepo } from './repositories/web-forms.repo';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;
const RACE_WAIT_MS = 500;

/** D4:6. A form's lists are replaced by deleting and inserting rows, so both must be one step for others. */
describe('saving the lists of a form', () => {
  let w: FormWorkspace;
  let form: string;
  let list: string;
  const auth = () => ({ tenant_id: w.tenantId, user_id: w.userId, session_id: 'spec', name: 'Sam Staff' });

  beforeEach(async () => {
    w = await seedFormWorkspace();
    form = await addForm(w, 'news');
    const row = await db
      .insertInto('lists')
      .values({
        tenant_id: w.tenantId,
        campaign_id: w.officeId,
        name: 'News',
        object: 'people',
        is_dynamic: false,
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    list = String(row.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeFormWorkspace(w);
  });

  const saveLive = () => new WebFormsController().updateFormLive(form, { target_lists: [list] }, auth());
  const saveSettings = () => new WebFormsController().updateForm(form, { target_lists: [list] }, auth());
  const rows = (table: string) =>
    db.selectFrom(table).selectAll().where('tenant_id', '=', w.tenantId).execute() as Promise<{ name?: string }[]>;

  it('puts a visitor who submits during the save on the list', async () => {
    await saveLive();
    await submitForm(w, 'news', { email: 'before@example.com' });
    expect(await rows('map_lists_persons')).toHaveLength(1);

    const original = WebFormsRepo.prototype.insertTargetLists;
    vi.spyOn(WebFormsRepo.prototype, 'insertTargetLists').mockImplementation(async function (
      this: WebFormsRepo,
      ...args: Parameters<typeof original>
    ) {
      await submitForm(w, 'news', { email: 'during@example.com' });
      return original.apply(this, args);
    });
    await saveLive();
    expect(await rows('map_lists_persons')).toHaveLength(2);
  });

  it.each([
    ['on the Forms page', saveLive],
    ['on the donation form page', saveSettings],
  ])('succeeds for two staff members who save at the same moment %s', async (_page, save) => {
    // Both must have removed the old lists before either adds the new ones; a lock shows as the wait running out.
    const original = WebFormsRepo.prototype.deleteTargetLists;
    let arrived = 0;
    let open: () => void = () => undefined;
    const both = new Promise<void>((resolve) => (open = resolve));
    vi.spyOn(WebFormsRepo.prototype, 'deleteTargetLists').mockImplementation(async function (
      this: WebFormsRepo,
      ...args: Parameters<typeof original>
    ) {
      await original.apply(this, args);
      arrived += 1;
      if (arrived === 2) open();
      await Promise.race([both, new Promise((resolve) => setTimeout(resolve, RACE_WAIT_MS))]);
    });
    expect(await Promise.all([outcomeOf(save()), outcomeOf(save())])).toEqual(['saved', 'saved']);
    expect(await rows('map_web_forms_lists')).toHaveLength(1);
  });

  it.each([
    ['on the Forms page', saveLive],
    ['on the donation form page', saveSettings],
  ])('leaves the lists of the other forms alone when one form is saved %s', async (_page, save) => {
    const other = await addForm(w, 'petition');
    const controller = new WebFormsController();
    await controller.updateFormLive(other, { target_lists: [list] }, auth());
    const formsWithTheList = async (): Promise<string[]> => {
      const links = await db
        .selectFrom('map_web_forms_lists')
        .select('web_form_id')
        .where('tenant_id', '=', w.tenantId)
        .where('list_id', '=', list)
        .execute();
      return links.map((link: { web_form_id: unknown }) => String(link.web_form_id)).sort();
    };

    await save();
    expect(await formsWithTheList()).toEqual([form, other].sort());

    await controller.updateFormLive(form, { target_lists: [] }, auth());
    expect(await formsWithTheList()).toEqual([other]);
  });

  it('changes nothing else when the lists cannot be saved', async () => {
    vi.spyOn(WebFormsRepo.prototype, 'insertTargetLists').mockRejectedValue(new Error('connection lost'));
    const controller = new WebFormsController();
    expect(await outcomeOf(controller.updateFormLive(form, { name: 'Renamed', target_lists: [list] }, auth()))).toBe(
      'connection lost',
    );
    expect(
      await outcomeOf(controller.addForm({ name: 'Half made', target_lists: [list], form_type: 'donation' }, auth())),
    ).toBe('connection lost');
    expect((await rows('web_forms')).map((row) => row.name)).toEqual(['news']);
  });
});
