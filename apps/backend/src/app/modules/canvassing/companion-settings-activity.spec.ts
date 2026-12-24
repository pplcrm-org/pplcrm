import { beforeEach, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { ActivityController } from '../activity/controller';
import { CampaignsController } from '../campaigns/controller';
import { CanvassingController } from './controller';

/** The History card of a campaign reads the entries named 'campaigns' (audit A15-1). */
describe('changes of the canvassing settings in the history of the campaign', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const auth: IAuthKeyPayload = { tenant_id: tenantId, user_id: userId, session_id: 's', name: 'T U', role: 'owner' };

  const history = async (): Promise<unknown[]> => {
    // What `<pc-record-activities [entity]="'campaigns'">` on the campaign page asks for.
    const page = await new ActivityController().getActivities(tenantId, 'campaigns', campaignId);
    return page.rows.map((row) => row.metadata);
  };

  beforeEach(async () => {
    if (await db.selectFrom('tenants').select('id').where('id', '=', tenantId).executeTakeFirst()) return;
    await db.insertInto('tenants').values({ id: tenantId, name: 'History' }).execute();
    const by = { createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `h-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        role: 'owner',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'C', ...by })
      .execute();
  });

  it('control: a change of the campaign itself is in its history', async () => {
    await new CampaignsController().updateCampaign(campaignId, { name: 'Renamed' }, auth);
    expect((await history()).length).toBeGreaterThan(0);
  });

  it('shows who changed the script, the issues and the location precision', async () => {
    await new CanvassingController().updateCompanionSettings(auth, {
      campaign_id: campaignId,
      issues: ['Transit'],
      script: 'Hello',
      location_precision: 'turf',
    });
    expect(await history()).toContainEqual(expect.objectContaining({ action: 'companion_settings' }));
  });
});
