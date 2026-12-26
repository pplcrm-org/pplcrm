import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import {
  addCaller,
  addCampaign,
  createCampaignWorkspace,
  deleteWorkspace,
  uid,
  type CampaignWorkspace,
} from '../../lib/test-utils/campaign-workspace';
import { AuthController } from './controller';

/**
 * Which campaign a member works in (§15). It decides whose records they see, so only an Admin or the Owner
 * sets it, and only to a campaign of this workspace that is still running.
 */
const db = BaseRepository.dbInstance;

describe('assigning a member to a campaign', () => {
  const controller = new AuthController();
  let w: CampaignWorkspace;
  let other: CampaignWorkspace;
  let north: string;
  let south: string;
  let archived: string;
  let office: string;

  beforeAll(async () => {
    vi.spyOn(
      (controller as unknown as { mailService: { enqueueMail: () => Promise<void> } }).mailService,
      'enqueueMail',
    ).mockResolvedValue(undefined);
    w = await createCampaignWorkspace();
    other = await createCampaignWorkspace();
    north = (await addCampaign(w)).id;
    south = (await addCampaign(w)).id;
    archived = (await addCampaign(w)).id;
    await db.updateTable('campaigns').set({ status: 'archived' }).where('id', '=', archived).execute();
    const row = await db
      .selectFrom('campaigns')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .where('kind', '=', 'office')
      .executeTakeFirstOrThrow();
    office = String(row.id);
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    for (const workspace of [w, other]) if (workspace) await deleteWorkspace(workspace.tenantId);
  }, 60_000);

  const as = (id: string, role: string): IAuthKeyPayload =>
    ({ tenant_id: w.tenantId, user_id: id, session_id: 'assignment', name: 'Caller', role }) as IAuthKeyPayload;
  const owner = (): IAuthKeyPayload => as(w.admin.id, 'owner');

  async function campaignOf(column: 'email' | 'id', value: string): Promise<string | null> {
    const row = await db
      .selectFrom('authusers')
      .select('campaign_id')
      .where('tenant_id', '=', w.tenantId)
      .where(column, '=', value)
      .executeTakeFirstOrThrow();
    return row.campaign_id == null ? null : String(row.campaign_id);
  }

  it('an Editor cannot move themselves to another campaign or to none, and can still save their name', async () => {
    const editor = await addCaller(w.tenantId, 'user', north);
    for (const campaign_id of [south, null]) {
      await expect(
        controller.updateUser(as(editor.id, 'user'), editor.id, { campaign_id } as never),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    await controller.updateUser(as(editor.id, 'user'), editor.id, { campaign_id: north, first_name: 'New' } as never);
    expect(await campaignOf('id', editor.id)).toBe(north);
  });

  it('an Admin assigns a member, and moves them back to the office', async () => {
    const editor = await addCaller(w.tenantId, 'user', north);
    await controller.updateUser(owner(), editor.id, { campaign_id: south } as never);
    expect(await campaignOf('id', editor.id)).toBe(south);
    // The office is what having no campaign means.
    await controller.updateUser(owner(), editor.id, { campaign_id: office } as never);
    expect(await campaignOf('id', editor.id)).toBeNull();
  });

  it.each([
    ['an archived campaign', () => archived, 'BAD_REQUEST'],
    ["another workspace's campaign", async () => (await addCampaign(other)).id, 'NOT_FOUND'],
    ['a campaign that does not exist', () => uid(), 'NOT_FOUND'],
  ])('refuses %s, for a member and for an invitation', async (_what, campaign, code) => {
    const campaign_id = await campaign();
    const editor = await addCaller(w.tenantId, 'user', north);
    await expect(controller.updateUser(owner(), editor.id, { campaign_id } as never)).rejects.toMatchObject({ code });
    expect(await campaignOf('id', editor.id)).toBe(north);

    const email = `invited-${uid()}@example.com`;
    const invitation = { email, first_name: 'Invited', role: 'user', campaign_id };
    await expect(controller.inviteUser(owner(), invitation as never)).rejects.toMatchObject({ code });
    const invited = await db.selectFrom('authusers').select('id').where('email', '=', email).execute();
    expect(invited).toEqual([]);
  });

  it('an invited member starts in the campaign they were invited to', async () => {
    const email = `invited-${uid()}@example.com`;
    await controller.inviteUser(owner(), { email, first_name: 'Invited', role: 'user', campaign_id: south } as never);
    expect(await campaignOf('email', email)).toBe(south);
  });
});
