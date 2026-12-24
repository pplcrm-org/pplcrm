import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CompanionHousehold, CompanionOpType } from '@common';

import { BaseRepository } from '../../../lib/base.repo';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../../lib/test-utils/merge-workspace';
import { hashToken } from '../../../lib/token-hash';
import { CanvassingController } from '../../canvassing/controller';
import { DeliveriesController } from '../../deliveries/controller';
import { DonorPortalRepo } from '../../donor-portal/repositories/donor-portal.repo';
import { HouseholdRepo } from './households.repo';

/** What volunteers recorded at two households, after the two are merged. */
const db = BaseRepository.dbInstance as any;
const SESSION_MS = 60 * 60 * 1000;
const minutesAgo = (n: number): Date => new Date(Date.now() - n * 60_000);

describe('field results of a merged household', () => {
  const canvassing = new CanvassingController();
  const deliveries = new DeliveriesController();
  let w: MergeWorkspace;
  let by: { tenant_id: string; createdby_id: string; updatedby_id: string };
  let kept: string;
  let removed: string;
  let volunteer: string;
  let session: string;
  let opNumber = 0;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    kept = await addRecord(w, 'households');
    removed = await addRecord(w, 'households');
    volunteer = await addRecord(w, 'persons', { first_name: 'Vic' });
    const access = await db
      .insertInto('companion_volunteers')
      .values({ ...by, person_id: volunteer, status: 'approved' })
      .returning('id')
      .executeTakeFirstOrThrow();
    session = `merge-session-${w.tenantId}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: w.tenantId,
        volunteer_id: access.id,
        token_hash: hashToken(session),
        expires_at: new Date(Date.now() + SESSION_MS),
      })
      .execute();
  });

  afterEach(async () => {
    await removeMergeWorkspace(w);
  });

  const merge = () =>
    new HouseholdRepo().mergeHouseholds({
      tenant_id: w.tenantId,
      target_id: kept,
      source_id: removed,
      user_id: w.userId,
    });

  async function addTurf(mode: 'canvass' | 'delivery', doors: string[]): Promise<string> {
    const { id } = await canvassing.addTurf(w.auth, { name: 'Elm', campaign_id: w.campaignId, mode });
    await db
      .insertInto('turf_households')
      .values(doors.map((household_id, i) => ({ ...by, turf_id: id, household_id, walk_order: i + 1 })))
      .execute();
    await canvassing.assignTurf(w.auth, { turf_id: id, team_id: null, volunteer_person_id: volunteer });
    return id;
  }

  async function addRequest(household_id: string, row: object = {}): Promise<string> {
    const added = await db
      .insertInto('delivery_requests')
      .values({ ...by, campaign_id: w.campaignId, household_id, source: 'manual', status: 'approved', ...row })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(added.id);
  }

  async function requestOf(
    id: string,
  ): Promise<{ status: string; turf_id: string | null; skip_reason: string | null }> {
    return db
      .selectFrom('delivery_requests')
      .select(['status', 'turf_id', 'skip_reason'])
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  }

  /** What the volunteer's phone shows for the turf. */
  const phone = async (turf: string): Promise<CompanionHousehold[]> =>
    (await canvassing.getCompanionTurfBySession(session, turf)).households;

  async function record(turf: string, op: Pick<CompanionOpType, 'type' | 'payload'>, at: Date): Promise<void> {
    const op_id = `merge-op-${String(++opNumber).padStart(8, '0')}`;
    const full = { op_id, recorded_at: at.toISOString(), ...op } as CompanionOpType;
    const { acks } = await canvassing.postCompanionResultsBySession(session, turf, [full]);
    expect(acks[0]?.status).toBe('applied');
  }

  // S6:FIELD-4, D1:F5
  describe('when both households have an open request for a sign', () => {
    it('the outing goes on with the kept request, and the door still waits for its sign', async () => {
      const outing = await addTurf('delivery', [removed]);
      const declined = await addRequest(removed, { turf_id: outing });
      const open = await addRequest(kept, { status: 'new' });
      await merge();
      expect((await phone(outing)).map((h) => [h.id, h.delivery_status])).toEqual([[kept, 'pending']]);
      expect(await requestOf(open)).toEqual({ status: 'approved', turf_id: outing, skip_reason: null });
      expect(await requestOf(declined)).toMatchObject({ status: 'declined', turf_id: null });
    });

    it('a reason why the sign could not be handed over goes along with the outing', async () => {
      const outing = await addTurf('delivery', [removed]);
      await addRequest(removed, { turf_id: outing, skip_reason: 'Dog' });
      const open = await addRequest(kept);
      await merge();
      expect(await requestOf(open)).toMatchObject({ turf_id: outing, skip_reason: 'Dog' });
      expect((await phone(outing)).map((h) => h.delivery_status)).toEqual(['undeliverable']);
    });

    it('the kept request stays in its own outing, and the other outing loses the door', async () => {
      const [mine, other] = [await addTurf('delivery', [kept]), await addTurf('delivery', [removed])];
      const open = await addRequest(kept, { turf_id: mine });
      await addRequest(removed, { turf_id: other });
      await merge();
      expect((await requestOf(open)).turf_id).toBe(mine);
      expect((await phone(mine)).map((h) => [h.id, h.delivery_status])).toEqual([[kept, 'pending']]);
      expect(await phone(other)).toEqual([]);
    });

    it('the other outing keeps the door while it also brings a flyer there', async () => {
      const [mine, other] = [await addTurf('delivery', [kept]), await addTurf('delivery', [removed])];
      await addRequest(kept, { turf_id: mine });
      await addRequest(removed, { turf_id: other });
      await addRequest(removed, { turf_id: other, purpose: 'flyer' });
      await merge();
      expect((await phone(other)).map((h) => [h.id, h.delivery_status])).toEqual([[kept, 'pending']]);
    });

    it('a request of another campaign does not take over the outing', async () => {
      const elsewhere = String(Number(w.campaignId) + 1);
      await db
        .insertInto('campaigns')
        .values({ ...by, id: elsewhere, admin_id: w.userId, name: 'Election' })
        .execute();
      const outing = await addTurf('delivery', [removed]);
      await addRequest(removed, { turf_id: outing });
      const open = await addRequest(kept, { campaign_id: elsewhere });
      await merge();
      expect((await requestOf(open)).turf_id).toBeNull();
      expect(await phone(outing)).toEqual([]);
    });

    it('a door whose request was declined does not read as delivered', async () => {
      const outing = await addTurf('delivery', [kept]);
      await addRequest(kept, { turf_id: outing, status: 'declined' });
      expect((await deliveries.turfDeliveryStates(w.tenantId, outing)).get(kept)).toBeUndefined();
    });
  });

  // D1:F6
  describe('when the removed household got a sign before and the kept one waits for one', () => {
    let old: string;
    let open: string;
    const HANDED_OVER = new Date('2026-05-01T15:00:00Z');

    beforeEach(async () => {
      old = await addRequest(removed, { status: 'delivered', delivered_at: HANDED_OVER });
      open = await addRequest(kept);
    });

    it('a sign handed over at the door closes the open request', async () => {
      await merge();
      const turf = await addTurf('canvass', [kept]);
      await record(turf, { type: 'yard_sign', payload: { household_id: kept, delivered: true } }, minutesAgo(1));
      expect((await requestOf(open)).status).toBe('delivered');
    });

    it('the household page and the phone show the open request', async () => {
      await merge();
      const status = await deliveries.getSignStatus(w.auth, { household_id: kept, campaign_id: w.campaignId });
      expect(status.request).toMatchObject({ id: open, status: 'approved' });
      const turf = await addTurf('canvass', [kept]);
      expect((await phone(turf)).map((h) => h.yard_sign?.status)).toEqual(['requested']);
    });

    it('the donor’s giving page shows the open request, also when the delivered one was entered later', async () => {
      await db
        .updateTable('delivery_requests')
        .set({ created_at: minutesAgo(60) })
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', open)
        .execute();
      await merge();
      expect(await new DonorPortalRepo().findLatestYardSignRequest(w.tenantId, kept)).toEqual({ status: 'approved' });
    });

    it('taking the new sign back reopens the new request, not the old one', async () => {
      await merge();
      const turf = await addTurf('canvass', [kept]);
      await record(turf, { type: 'yard_sign', payload: { household_id: kept, delivered: true } }, minutesAgo(2));
      // Any later change to the old row, such as another merge, must not bring it to the front.
      await db
        .updateTable('delivery_requests')
        .set({ notes: 'Old' })
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', old)
        .execute();
      await record(turf, { type: 'yard_sign', payload: { household_id: kept, delivered: false } }, minutesAgo(1));
      expect((await requestOf(old)).status).toBe('delivered');
      expect((await requestOf(open)).status).toBe('approved');
    });

    it('the merge writes down when an older request without a stored time was delivered', async () => {
      const flyer = await addRequest(removed, { purpose: 'flyer', status: 'delivered' });
      const at = () =>
        db
          .selectFrom('delivery_requests')
          .select(['delivered_at', 'updated_at'])
          .where('tenant_id', '=', w.tenantId)
          .where('id', '=', flyer)
          .executeTakeFirstOrThrow();
      const before = await at();
      expect(before.delivered_at).toBeNull();
      await merge();
      expect((await at()).delivered_at).toEqual(before.updated_at);
    });
  });

  // S6:FIELD-9, D1:F8
  describe('when both households are doors of one turf and a result was undone at one of them', () => {
    const attempted = async (turf: string): Promise<number | undefined> =>
      (await canvassing.getTurfs(w.auth)).find((t) => t.id === turf)?.attempted;
    const refused = (household_id: string) =>
      ({ type: 'door_outcome', payload: { household_id, outcome: 'refused' } }) as const;
    const undo = (household_id: string) => ({ type: 'clear_outcome', payload: { household_id } }) as const;

    it.each([
      ['the removed household', () => [kept, removed] as const],
      ['the kept household', () => [removed, kept] as const],
    ])('an undo at %s does not take back the result of the other', async (_name, doors) => {
      const [visited, undone] = doors();
      const turf = await addTurf('canvass', [kept, removed]);
      await record(turf, refused(visited), minutesAgo(30));
      await record(turf, refused(undone), minutesAgo(20));
      await record(turf, undo(undone), minutesAgo(19));
      expect(await attempted(turf)).toBe(1);
      await merge();
      expect(await attempted(turf)).toBe(1);
      expect((await phone(turf)).map((h) => [h.id, h.door_outcome])).toEqual([[kept, 'refused']]);
    });

    it('a result that was undone does not come back', async () => {
      const turf = await addTurf('canvass', [kept, removed]);
      for (const door of [kept, removed]) {
        await record(turf, refused(door), minutesAgo(20));
        await record(turf, undo(door), minutesAgo(19));
      }
      await merge();
      expect(await attempted(turf)).toBe(0);
    });

    it('a household survey recorded before the undone result stays', async () => {
      const turf = await addTurf('canvass', [kept, removed]);
      const survey = {
        type: 'survey',
        payload: {
          household_id: removed,
          person_id: null,
          support: 'supporter',
          issues: [],
          wants_volunteer: false,
          wants_yard_sign: false,
          yard_sign_delivered: false,
          set_dnc: false,
          subscribe: false,
        },
      } as const;
      await record(turf, survey, minutesAgo(30));
      await record(turf, refused(removed), minutesAgo(20));
      await record(turf, undo(removed), minutesAgo(19));
      await record(turf, refused(kept), minutesAgo(40));
      await merge();
      expect(await phone(turf)).toMatchObject([{ id: kept, hh_survey: { support: 'supporter' } }]);
    });

    it('control: a turf where only the removed household was visited keeps its record as it is', async () => {
      const turf = await addTurf('canvass', [removed]);
      await record(turf, refused(removed), minutesAgo(20));
      await record(turf, undo(removed), minutesAgo(19));
      await merge();
      const knocks = await db
        .selectFrom('turf_knocks')
        .select(['household_id', 'outcome'])
        .where('tenant_id', '=', w.tenantId)
        .orderBy('knocked_at')
        .execute();
      expect(knocks).toEqual([
        { household_id: kept, outcome: 'refused' },
        { household_id: kept, outcome: 'cleared' },
      ]);
    });
  });
});
