import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { type MergeWorkspace, removeMergeWorkspace, seedMergeWorkspace } from '../../lib/test-utils/merge-workspace';
import { hashToken } from '../../lib/token-hash';
import { CanvassingController } from '../canvassing/controller';
import { JoinCodesRouter } from './trpc.router';

/**
 * An editor may create a volunteer join link, only for the campaign they are assigned to. Everything
 * that changes a link stays with admins and owners, and a Viewer creates nothing.
 */
const db = BaseRepository.dbInstance;
const HOUR_MS = 60 * 60 * 1000;

describe('who may create a volunteer join link', () => {
  const canvassing = new CanvassingController();
  let w: MergeWorkspace;
  let north: string;
  let northTurf: string;
  let officeTurf: string;

  /** Calls the real router as the seeded user, in this role and assigned to this campaign. */
  async function as(role: 'user' | 'viewer', campaign_id: string | null) {
    await db
      .updateTable('authusers')
      .set({ role, campaign_id })
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', w.userId)
      .execute();
    return JoinCodesRouter.createCaller({
      auth: { tenant_id: w.tenantId, user_id: w.userId, session_id: `editor-link-${w.tenantId}` },
    } as never);
  }

  const links = () =>
    db
      .selectFrom('campaign_join_codes')
      .select(['campaign_id', 'turf_id'])
      .where('tenant_id', '=', w.tenantId)
      .execute();

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    const by = { createdby_id: w.userId, updatedby_id: w.userId };
    const campaign = await db
      .insertInto('campaigns')
      .values({ tenant_id: w.tenantId, admin_id: w.userId, name: 'North', kind: 'election', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    north = String(campaign.id);
    northTurf = (await canvassing.addTurf(w.auth, { name: 'North turf', campaign_id: north })).id;
    officeTurf = (await canvassing.addTurf(w.auth, { name: 'Office turf', campaign_id: w.campaignId })).id;
    await db
      .insertInto('sessions')
      .values({
        session_id: hashToken(`editor-link-${w.tenantId}`),
        user_id: w.userId,
        tenant_id: w.tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + HOUR_MS),
      })
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('campaign_join_codes').where('tenant_id', '=', w.tenantId).execute();
    await removeMergeWorkspace(w);
  });

  it('lets an editor create one for a turf of their campaign', async () => {
    const editor = await as('user', north);
    const row = await editor.create({ turf_id: northTurf, campaign_id: north, label: 'North turf' });
    expect(row).toMatchObject({ turf_id: northTurf, campaign_id: north, status: 'active' });
    expect(row.url).toContain(row.code);
  });

  it('files a link without a turf under the campaign of the editor, also when they named none', async () => {
    const editor = await as('user', north);
    await editor.create({ label: 'Campus table' });
    await editor.create({ label: 'Launch', campaign_id: null });
    expect(await links()).toEqual([
      { campaign_id: north, turf_id: null },
      { campaign_id: north, turf_id: null },
    ]);
  });

  it('lets an editor of the office create one there', async () => {
    const editor = await as('user', null);
    const row = await editor.create({ label: 'Office' });
    expect(row.campaign_id).toBe(w.campaignId);
  });

  it('refuses a turf or a campaign the editor is not assigned to', async () => {
    const editor = await as('user', north);
    await expect(editor.create({ turf_id: officeTurf })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(editor.create({ campaign_id: w.campaignId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await links()).toEqual([]);
  });

  it('still refuses an editor every change to a link', async () => {
    const editor = await as('user', north);
    const { id, max_uses } = await editor.create({ turf_id: northTurf });
    const refused = { code: 'FORBIDDEN' };
    await expect(editor.update({ id, data: { label: 'New' } })).rejects.toMatchObject(refused);
    await expect(editor.raiseLimit({ id, current_limit: max_uses })).rejects.toMatchObject(refused);
    await expect(editor.rotate({ id })).rejects.toMatchObject(refused);
    await expect(editor.revoke({ id })).rejects.toMatchObject(refused);
    await expect(editor.sendToMyPhone({ id })).rejects.toMatchObject(refused);
  });

  it('refuses a Viewer', async () => {
    const viewer = await as('viewer', north);
    await expect(viewer.create({ turf_id: northTurf })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await links()).toEqual([]);
  });
});
