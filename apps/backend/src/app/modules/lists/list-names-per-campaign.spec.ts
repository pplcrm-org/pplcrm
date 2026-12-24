import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { type MergeWorkspace, removeMergeWorkspace, seedMergeWorkspace } from '../../lib/test-utils/merge-workspace';
import { ListsController } from './controller';

/** A04-11. List names are unique within a campaign (uq_lists_tenant_campaign_name), for everybody. */
const db = BaseRepository.dbInstance;

describe('the name of a new list, for a user who is not limited to one campaign', () => {
  const lists = new ListsController();
  let w: MergeWorkspace;
  let election: string;
  const add = (campaign_id?: string) =>
    lists.addList({ name: 'Volunteers east', object: 'people', is_dynamic: false, campaign_id }, w.auth);

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    const by = { createdby_id: w.userId, updatedby_id: w.userId };
    const row = await db
      .insertInto('campaigns')
      .values({ tenant_id: w.tenantId, admin_id: w.userId, name: 'North', kind: 'election', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    election = String(row.id);
  });

  afterEach(async () => {
    await db.deleteFrom('lists').where('tenant_id', '=', w.tenantId).execute();
    await removeMergeWorkspace(w);
  });

  it('is refused when the same campaign has a list with that name', async () => {
    await add(election);
    await expect(add(election)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'A list with this name already exists.',
    });
  });

  it('is accepted when only another campaign has a list with that name', async () => {
    await add(election);
    await expect(add(w.campaignId)).resolves.toMatchObject({ name: 'Volunteers east' });
  });

  it('is compared with the office lists when no campaign is named, because the list is filed there', async () => {
    await add(w.campaignId);
    await expect(add()).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
