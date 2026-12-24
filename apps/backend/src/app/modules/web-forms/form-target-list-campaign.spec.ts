import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { WebFormsController } from './controller';
import {
  addForm,
  outcomeOf,
  removeFormWorkspace,
  seedFormWorkspace,
  type FormWorkspace,
} from './test-utils/public-form-workspace';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;

/** A04-2: a form and its lists belong to one campaign. */
describe('a form of the office with a list of the election', () => {
  let w: FormWorkspace;
  let form: string;
  let list: string;
  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });
  const auth = () => ({ tenant_id: w.tenantId, user_id: w.userId, session_id: 'spec', name: 'Sam Staff' });
  const REFUSAL = 'One of the lists belongs to another campaign.';

  beforeEach(async () => {
    w = await seedFormWorkspace();
    form = await addForm(w, 'news');
    const row = await db
      .insertInto('lists')
      .values({ ...by(), campaign_id: w.electionId, name: 'Supporters', object: 'people', is_dynamic: false })
      .returning('id')
      .executeTakeFirstOrThrow();
    list = String(row.id);
  });

  afterEach(async () => {
    await removeFormWorkspace(w);
  });

  it('is refused on the Forms page and on a donation page, new or stored', async () => {
    const controller = new WebFormsController();
    const target_lists = [list];
    expect(await outcomeOf(controller.updateFormLive(form, { target_lists }, auth()))).toContain(REFUSAL);
    expect(await outcomeOf(controller.updateForm(form, { target_lists }, auth()))).toContain(REFUSAL);
    const page = { name: 'Give', campaign_id: w.officeId, target_lists, form_type: 'donation' as const };
    expect(await outcomeOf(controller.addForm(page, auth()))).toContain(REFUSAL);
  });

  it('can still be saved when the form already has that list', async () => {
    await db
      .insertInto('map_web_forms_lists')
      .values({ ...by(), web_form_id: form, list_id: list })
      .execute();
    const saved = new WebFormsController().updateFormLive(form, { name: 'Renamed', target_lists: [list] }, auth());
    expect(await outcomeOf(saved)).toBe('saved');
  });
});
