import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { CompanionAccessController } from '../companion-access/controller';
import { DeliveryRequestsService } from '../deliveries/services/delivery-requests.service';
import { CanvassingController } from './controller';
import { CanvassShiftsRepo } from './repositories/canvass-shifts.repo';
import { TurfAssignmentsRepo } from './repositories/turf-assignments.repo';
import { TurfsRepo } from './repositories/turfs.repo';
import { CanvassingRouter } from './trpc.router';

/**
 * Two requests about one turf, or from one volunteer, at the same moment. Each spy stops one request
 * at the point where the other one was able to change what the first had already read.
 */
const db = BaseRepository.dbInstance;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Long enough for a retirement that nothing holds back to finish. */
const RETIRE_MS = 300;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('requests about one turf at the same moment', () => {
  const controller = new CanvassingController();
  let w: MergeWorkspace;
  let turfId: string;
  let volunteerId: string;
  let session: string;

  const by = () => ({ createdby_id: w.userId, updatedby_id: w.userId });
  const assign = () =>
    controller.assignTurf(w.auth, { turf_id: turfId, team_id: null, volunteer_person_id: volunteerId });

  /** The stored status of the turf, and how many links open it. */
  async function state(id = turfId): Promise<{ status: string; links: number }> {
    const turf = await db
      .selectFrom('turfs')
      .select('status')
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    const links = await db
      .selectFrom('turf_assignments')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .where('turf_id', '=', id)
      .where('status', '=', 'active')
      .execute();
    return { status: turf.status, links: links.length };
  }

  /** The next request that reads the turf is overtaken: the turf is retired right after that read. */
  function retireAfterNextRead(): void {
    const read = TurfsRepo.prototype.getTurfCore;
    vi.spyOn(TurfsRepo.prototype, 'getTurfCore').mockImplementationOnce(async function (this: TurfsRepo, ...args) {
      const turf = await read.apply(this, args);
      await controller.retireTurf(w.auth, turfId);
      return turf;
    });
  }

  /** `retire` starts when the next link has been written and its transaction is still open. */
  function retireDuringNextAssignment(retire: () => Promise<unknown>): () => Promise<unknown> {
    let retiring: Promise<unknown> = Promise.resolve();
    const create = TurfAssignmentsRepo.prototype.create;
    vi.spyOn(TurfAssignmentsRepo.prototype, 'create').mockImplementationOnce(async function (
      this: TurfAssignmentsRepo,
      ...args
    ) {
      const created = await create.apply(this, args);
      retiring = retire();
      await Promise.race([retiring, wait(RETIRE_MS)]);
      return created;
    });
    return () => retiring;
  }

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    volunteerId = await addRecord(w, 'persons', { first_name: 'Sam', last_name: 'Volunteer' });
    const volunteer = await db
      .insertInto('companion_volunteers')
      .values({ tenant_id: w.tenantId, person_id: volunteerId, status: 'approved', can_roam: true, ...by() })
      .returning('id')
      .executeTakeFirstOrThrow();
    session = `turf-races-${w.tenantId}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: w.tenantId,
        volunteer_id: String(volunteer.id),
        token_hash: hashToken(session),
        expires_at: new Date(Date.now() + DAY_MS),
      })
      .execute();
    turfId = (await controller.addTurf(w.auth, { name: 'Elm Street', campaign_id: w.campaignId })).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('campaign_join_codes').where('tenant_id', '=', w.tenantId).execute();
    await removeMergeWorkspace(w);
  });

  // S6:FIELD-10, D1:F3: the status was read before the transaction and then overwritten.
  describe('a turf retired while somebody is put on it', () => {
    it('control: assigning a turf makes it active and gives one link', async () => {
      await assign();
      expect(await state()).toEqual({ status: 'active', links: 1 });
    });

    it('control: claiming a turf makes it active and gives one link', async () => {
      expect(await state()).toEqual({ status: 'draft', links: 0 });
      await controller.claimTurf(session, turfId);
      expect(await state()).toEqual({ status: 'active', links: 1 });
    });

    it('stays retired when staff assign it', async () => {
      retireAfterNextRead();
      await expect(assign()).rejects.toThrow('A retired turf cannot be assigned');
      expect(await state()).toEqual({ status: 'retired', links: 0 });
    });

    it('stays retired when a volunteer claims it', async () => {
      retireAfterNextRead();
      await expect(controller.claimTurf(session, turfId)).rejects.toThrow('That turf has been retired');
      expect(await state()).toEqual({ status: 'retired', links: 0 });
    });

    it('ends retired, without a link, when the assignment was a moment earlier', async () => {
      const retired = retireDuringNextAssignment(() => controller.retireTurf(w.auth, turfId));
      await assign();
      await retired();
      expect(await state()).toEqual({ status: 'retired', links: 0 });
    });

    it('ends retired, without a link, when a join code placed the volunteer a moment earlier', async () => {
      const access = new CompanionAccessController();
      const { code } = await access.createJoinCode(w.auth, { turf_id: turfId, label: 'Elm Street' });
      const retired = retireDuringNextAssignment(() => controller.retireTurf(w.auth, turfId));
      expect(await access.attachJoinCode(code, session)).toEqual({ turf_id: turfId });
      await retired();
      expect(await state()).toEqual({ status: 'retired', links: 0 });
    });

    it('ends retired, without a link, when its campaign was archived during the assignment', async () => {
      turfId = (await controller.addTurf(w.auth, { name: 'Signs', campaign_id: w.campaignId, mode: 'delivery' })).id;
      const closed = retireDuringNextAssignment(() =>
        db
          .transaction()
          .execute((trx) => new DeliveryRequestsService().closeCampaignDeliveries(trx, w.auth, w.campaignId)),
      );
      await assign();
      await closed();
      expect(await state()).toEqual({ status: 'retired', links: 0 });
    });
  });

  // D1:F4: a status sent with an update was stored without ending links or releasing requests.
  it('an update cannot retire a turf past the steps that end its links', async () => {
    await assign();
    await db
      .insertInto('sessions')
      .values({
        session_id: hashToken(w.auth.session_id),
        user_id: w.userId,
        tenant_id: w.tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + DAY_MS),
      })
      .execute();
    const caller = CanvassingRouter.createCaller({ auth: w.auth } as never);
    const data = { name: 'Elm Street North', status: 'retired' };
    await caller.updateTurf({ id: turfId, data });
    expect(await state()).toEqual({ status: 'active', links: 1 });
    expect((await controller.getTurfDetail(w.auth, turfId)).name).toBe('Elm Street North');
  });

  // D1:F7: both requests found no open shift and each opened one.
  describe('a volunteer’s first location report and first results', () => {
    const openShifts = () =>
      db
        .selectFrom('canvass_shifts')
        .select(['id', 'turf_id', 'ended_at'])
        .where('tenant_id', '=', w.tenantId)
        .where('volunteer_person_id', '=', volunteerId)
        .where('ended_at', 'is', null)
        .execute();
    const open = (turf_id: string) =>
      new CanvassShiftsRepo().ensureOpenShift({
        tenant_id: w.tenantId,
        turf_id,
        campaign_id: w.campaignId,
        volunteer_person_id: volunteerId,
        canvasser_name: 'Sam Volunteer',
      });

    type WorkStart = (input: { turf_id: string }, recorded: readonly Date[]) => Promise<Date>;

    /** Both requests find no open shift before either opens one; then the one `isLast` names writes last. */
    function readTogether(isLast: (...args: Parameters<WorkStart>) => boolean): void {
      const repo = CanvassShiftsRepo.prototype as unknown as { workStart: WorkStart };
      const workStart = repo.workStart;
      let arrived = 0;
      let release: () => void = () => undefined;
      const both = new Promise<void>((resolve) => (release = resolve));
      vi.spyOn(repo, 'workStart').mockImplementation(async function (this: unknown, ...args) {
        const first = ++arrived <= 2;
        if (arrived === 2) release();
        await both;
        if (first && isLast(...args)) await vi.waitFor(async () => expect(await openShifts()).toHaveLength(1));
        return workStart.apply(this, args);
      });
    }

    it('open one shift, and the location is kept', async () => {
      await assign();
      readTogether((_input, recorded) => recorded.length === 0);
      const [, results] = await Promise.all([
        controller.postLocationPing(session, turfId, { lat: 41.85, lng: -87.69, accuracy_m: 10 }),
        controller.postCompanionResultsBySession(session, turfId, [
          { op_id: 'first-result', type: 'clear_outcome', payload: { household_id: w.placeholderId } },
        ]),
      ]);
      expect(results.acks).toHaveLength(1);
      expect(await openShifts()).toHaveLength(1);
      const live = await controller.getLive(w.auth);
      expect(live.canvassers.map((c) => [c.name, c.position])).toEqual([
        ['Sam Volunteer', { lat: 41.85, lng: -87.69 }],
      ]);
    });

    it('from two turfs leave one shift open, on the turf that came last', async () => {
      const other = (await controller.addTurf(w.auth, { name: 'Oak Street', campaign_id: w.campaignId })).id;
      readTogether((input) => input.turf_id === other);
      const [a, b] = await Promise.all([open(turfId), open(other)]);
      expect(a.id).not.toBe(b.id);
      expect([a.turf_id, b.turf_id]).toEqual([turfId, other]);
      expect(await openShifts()).toHaveLength(1);
    });
  });
});
