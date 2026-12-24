import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  type MergeWorkspace,
  addRecord,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { hashToken } from '../../lib/token-hash';
import { CampaignsController } from '../campaigns/controller';
import { CanvassingController } from './controller';

/**
 * A04-7. Choosing other turfs does not cross campaigns. A volunteer whose turfs are all in a campaign
 * that was archived must not be offered the voters of the other campaigns because of the archive.
 */
const db = BaseRepository.dbInstance;
const DAY_MS = 24 * 60 * 60 * 1000;

describe('a volunteer whose campaign was archived', () => {
  const canvassing = new CanvassingController();
  let w: MergeWorkspace;
  let north: string;
  let northTurf: string;
  let southTurf: string;
  let volunteer: string;
  let session: string;

  async function addElection(name: string): Promise<string> {
    const by = { createdby_id: w.userId, updatedby_id: w.userId };
    const row = await db
      .insertInto('campaigns')
      .values({ tenant_id: w.tenantId, admin_id: w.userId, name, kind: 'election', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  const archiveNorth = () => new CampaignsController().archive(north, w.auth);
  const assign = (turf_id: string) =>
    canvassing.assignTurf(w.auth, { turf_id, team_id: null, volunteer_person_id: volunteer });
  const offered = async (): Promise<string[]> =>
    (await canvassing.getMyTurfs(session)).available.map((turf) => turf.turf_id);

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    north = await addElection('North');
    const south = await addElection('South');
    northTurf = (await canvassing.addTurf(w.auth, { name: 'North turf', campaign_id: north })).id;
    southTurf = (await canvassing.addTurf(w.auth, { name: 'South turf', campaign_id: south })).id;
    await db.updateTable('turfs').set({ status: 'active' }).where('tenant_id', '=', w.tenantId).execute();

    volunteer = await addRecord(w, 'persons', { first_name: 'Sam' });
    const row = await db
      .insertInto('companion_volunteers')
      .values({
        tenant_id: w.tenantId,
        person_id: volunteer,
        status: 'approved',
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    session = `archived-${w.tenantId}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: w.tenantId,
        volunteer_id: String(row.id),
        token_hash: hashToken(session),
        expires_at: new Date(Date.now() + DAY_MS),
      })
      .execute();
  });

  afterEach(async () => {
    await removeMergeWorkspace(w);
  });

  it('is offered no turf of another campaign and cannot claim one, before and after the archive', async () => {
    await assign(northTurf);
    expect(await offered()).toEqual([]);
    await expect(canvassing.claimTurf(session, southTurf)).rejects.toThrow('another campaign');

    await archiveNorth();
    expect(await offered()).toEqual([]);
    await expect(canvassing.claimTurf(session, southTurf)).rejects.toThrow('another campaign');
  });

  it('is offered none either when the archive retired their delivery outing', async () => {
    await db.updateTable('turfs').set({ mode: 'delivery' }).where('id', '=', northTurf).execute();
    await assign(northTurf);
    await archiveNorth();
    expect(await offered()).toEqual([]);
  });

  it('is offered the turfs of the campaign staff put them in next', async () => {
    await assign(northTurf);
    await archiveNorth();
    await assign(southTurf);
    const { mine } = await canvassing.getMyTurfs(session);
    expect(mine.map((turf) => turf.turf_id)).toEqual([southTurf]);
  });

  it('who was never on a turf may still start in any active campaign', async () => {
    await archiveNorth();
    expect(await offered()).toEqual([southTurf]);
  });

  it('who was taken off the turf before the archive may still start in any active campaign', async () => {
    await assign(northTurf);
    await db
      .updateTable('turf_assignments')
      .set({ status: 'revoked' })
      .where('tenant_id', '=', w.tenantId)
      .where('turf_id', '=', northTurf)
      .execute();
    expect(await offered()).toHaveLength(2);
    await archiveNorth();
    expect(await offered()).toEqual([southTurf]);
  });
});
