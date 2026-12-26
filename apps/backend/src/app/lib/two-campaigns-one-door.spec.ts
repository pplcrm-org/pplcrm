import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../libs/common/src';
import { CampaignsController } from '../modules/campaigns/controller';
import { CanvassingController } from '../modules/canvassing/controller';
import { DeliveryRequestsRepo } from '../modules/deliveries/repositories/delivery-requests.repo';
import { BaseRepository } from './base.repo';
import { runWithTenant } from './tenant-context';
import {
  addCampaign,
  createCampaignWorkspace,
  deleteWorkspace,
  fillCampaign,
  uid,
  type Campaign,
  type CampaignRecords,
  type CampaignWorkspace,
} from './test-utils/campaign-workspace';
import { hashToken } from './token-hash';

/**
 * Two campaigns of one workspace visit the same people and the same doors. What one of them learned or
 * promised there is its own (§15). No caller is limited to a campaign in most of these reads, so the campaign
 * filter in each query is the only thing that keeps the answers apart.
 */
const db = BaseRepository.dbInstance;
const HOUR = 3_600_000;

describe('two campaigns at the same door', () => {
  const requests = new DeliveryRequestsRepo();
  let w: CampaignWorkspace;
  let north: Campaign;
  let south: Campaign;
  let ofNorth: CampaignRecords;
  let ofSouth: CampaignRecords;
  /** The yard signs of the shared household: North's of five hours ago, South's of one hour ago, and one South still owes. */
  const signs: Record<'north' | 'south' | 'southOwes', string> = { north: '', south: '', southOwes: '' };

  async function addSign(campaign: Campaign, hoursAgo?: number): Promise<string> {
    const row = await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: w.tenantId,
        campaign_id: campaign.id,
        household_id: w.shared.household,
        purpose: 'yard_sign',
        ...(hoursAgo === undefined
          ? { status: 'new' as const }
          : { status: 'delivered' as const, delivered_at: new Date(Date.now() - hoursAgo * HOUR) }),
        createdby_id: w.admin.id,
        updatedby_id: w.admin.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  beforeAll(async () => {
    w = await createCampaignWorkspace();
    north = await addCampaign(w);
    south = await addCampaign(w);
    ofNorth = await fillCampaign(w, north);
    ofSouth = await fillCampaign(w, south);
    signs.north = await addSign(north, 5);
    signs.south = await addSign(south, 1);
    signs.southOwes = await addSign(south);
  }, 60_000);

  afterAll(async () => {
    if (w) await deleteWorkspace(w.tenantId);
  }, 60_000);

  const at = (campaign: Campaign, household_id = w.shared.household) => ({
    tenant_id: w.tenantId,
    household_id,
    campaign_id: campaign.id,
  });

  it("offers and gives an outing the requests of the outing's campaign only", async () => {
    const pool = (campaign: Campaign) =>
      requests.getPoolHouseholdIds({ tenant_id: w.tenantId, campaign_id: campaign.id, purpose: 'both' });
    expect(await pool(north)).toEqual([north.signHousehold]);
    expect(await pool(south)).toEqual([south.signHousehold]);

    const taken = await db.transaction().execute((trx) =>
      requests.claimForTurf(trx, {
        tenant_id: w.tenantId,
        campaign_id: north.id,
        turf_id: ofNorth.turf,
        household_ids: [north.signHousehold, south.signHousehold],
        purpose: 'both',
        user_id: w.admin.id,
      }),
    );
    expect([...taken]).toEqual([north.signHousehold]);
    expect(await pool(south)).toEqual([south.signHousehold]);
  });

  it("finds the sign that this campaign delivered, not the other one's later sign", async () => {
    await db.transaction().execute(async (trx) => {
      expect((await requests.findLatestDeliveredSignRequest(trx, at(north)))?.id).toBe(signs.north);
      expect((await requests.findLatestDeliveredSignRequest(trx, at(south)))?.id).toBe(signs.south);
      expect((await requests.findLatestSignRequestForDelivery(trx, at(north)))?.id).toBe(signs.north);
      expect((await requests.findLatestSignRequestForDelivery(trx, at(south)))?.id).toBe(signs.southOwes);

      const since = new Date(Date.now() - 3 * HOUR);
      expect(await requests.hasSignDeliveredAfter(trx, { ...at(north), since })).toBe(false);
      expect(await requests.hasSignDeliveredAfter(trx, { ...at(south), since })).toBe(true);
    });
  });

  it('tells an Editor that another campaign holds the request, but not which one', async () => {
    const open = () => requests.getOpenForHousehold(w.tenantId, south.signHousehold, 'yard_sign');
    expect(await runWithTenant(w.tenantId, open, north.id)).toEqual({
      id: ofSouth.request,
      status: 'approved',
      campaign_id: null,
      campaign_name: 'another campaign',
    });
    expect(await runWithTenant(w.tenantId, open, south.id)).toMatchObject({ campaign_id: south.id });
    expect(await runWithTenant(w.tenantId, open)).toMatchObject({ campaign_id: south.id });
  });

  it('shows a volunteer the support and the signs that their own campaign recorded', async () => {
    const facts = { tenant_id: w.tenantId, person_id: w.shared.person };
    const setSupport = (campaign: Campaign, support_level: 'against' | 'strong') =>
      db
        .updateTable('campaign_person_facts')
        .set({ support_level })
        .where('tenant_id', '=', facts.tenant_id)
        .where('person_id', '=', facts.person_id)
        .where('campaign_id', '=', campaign.id)
        .execute();
    await setSupport(north, 'against');
    await setSupport(south, 'strong');

    const volunteer = await db
      .selectFrom('companion_volunteers')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .where('person_id', '=', w.shared.person)
      .executeTakeFirstOrThrow();
    const device = `device-${uid()}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: w.tenantId,
        volunteer_id: volunteer.id,
        token_hash: hashToken(device),
        expires_at: new Date(Date.now() + HOUR),
      })
      .execute();

    const page = async (records: CampaignRecords) => {
      const { households } = await new CanvassingController().getCompanionTurfBySession(device, records.turf);
      const door = households.find((h) => h.id === w.shared.household);
      return { sign: door?.yard_sign, support: door?.people.find((p) => p.id === w.shared.person)?.support };
    };
    expect(await page(ofNorth)).toEqual({ sign: expect.objectContaining({ status: 'delivered' }), support: 'against' });
    expect(await page(ofSouth)).toEqual({ sign: expect.objectContaining({ status: 'requested' }), support: 'strong' });
  });

  it('archiving one campaign closes its own requests and outings, and none of the other', async () => {
    const ending = await fillCampaign(w, await addCampaign(w));
    const going = await fillCampaign(w, await addCampaign(w));
    await db
      .updateTable('turfs')
      .set({ mode: 'delivery', delivery_purpose: 'both' })
      .where('tenant_id', '=', w.tenantId)
      .where('id', 'in', [ending.turf, going.turf])
      .execute();
    const states = async ({ campaign }: CampaignRecords) => {
      const status = (table: 'delivery_requests' | 'turfs') =>
        db
          .selectFrom(table)
          .select('status')
          .where('tenant_id', '=', w.tenantId)
          .where('campaign_id', '=', campaign)
          .orderBy('status')
          .execute();
      const names = (rows: { status: unknown }[]) => rows.map((row) => row.status);
      return { requests: names(await status('delivery_requests')), turfs: names(await status('turfs')) };
    };
    const before = await states(going);
    expect(before).toEqual({ requests: ['approved', 'new'], turfs: ['active'] });

    const auth = { tenant_id: w.tenantId, user_id: w.admin.id, session_id: 's', name: 'Owner', role: 'owner' };
    await new CampaignsController().archive(ending.campaign, auth as IAuthKeyPayload);
    expect(await states(ending)).toEqual({ requests: ['declined', 'declined'], turfs: ['retired'] });
    expect(await states(going)).toEqual(before);
  });
});
