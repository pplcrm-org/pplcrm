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
import { CanvassingController } from '../canvassing/controller';
import { CompanionAccessController } from './controller';

/**
 * A04-8. Archiving a campaign closes its forms, donation pages, events and turfs, and its volunteer join
 * links (QR posters) take nobody new either. Volunteers who were approved before still use the link to
 * sign in on a new phone.
 */
const db = BaseRepository.dbInstance;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLOSED = 'This campaign is closed and takes no new volunteers.';

describe('the volunteer link of a campaign that was archived', () => {
  const access = new CompanionAccessController();
  const canvassing = new CanvassingController();
  let w: MergeWorkspace;
  let north: string;
  let code: string;
  let session: string;
  let northTurf: string;

  const by = () => ({ createdby_id: w.userId, updatedby_id: w.userId });

  async function addElection(name: string): Promise<string> {
    const row = await db
      .insertInto('campaigns')
      .values({ tenant_id: w.tenantId, admin_id: w.userId, name, kind: 'election', ...by() })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  const signUp = (email = `priya-${w.tenantId}@example.com`) =>
    access.joinStart({ code, first_name: 'Priya', email }, `192.0.2.${w.tenantId}`);

  const count = async (table: 'persons' | 'companion_volunteers' | 'turf_assignments'): Promise<number> =>
    (await db.selectFrom(table).select('id').where('tenant_id', '=', w.tenantId).execute()).length;
  const requests = async (): Promise<number> =>
    (
      await db
        .selectFrom('campaign_join_codes')
        .select('use_count')
        .where('tenant_id', '=', w.tenantId)
        .executeTakeFirstOrThrow()
    ).use_count;
  const archiveNorth = () => new CampaignsController().archive(north, w.auth);

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    north = await addElection('North');
    northTurf = (await canvassing.addTurf(w.auth, { name: 'North turf', campaign_id: north })).id;
    await db.updateTable('turfs').set({ status: 'active' }).where('tenant_id', '=', w.tenantId).execute();
    code = (await access.createJoinCode(w.auth, { campaign_id: north, label: 'North poster' })).code;

    // Somebody who joined through the poster of North earlier, and was approved.
    const joinCode = await db
      .selectFrom('campaign_join_codes')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
    const person_id = await addRecord(w, 'persons', { first_name: 'Sam', email: `sam-${w.tenantId}@example.com` });
    const volunteer = await db
      .insertInto('companion_volunteers')
      .values({
        tenant_id: w.tenantId,
        person_id,
        status: 'approved',
        verified_at: new Date(),
        join_code_id: String(joinCode.id),
        ...by(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    session = `archived-link-${w.tenantId}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: w.tenantId,
        volunteer_id: String(volunteer.id),
        token_hash: hashToken(session),
        expires_at: new Date(Date.now() + DAY_MS),
      })
      .execute();
  });

  afterEach(async () => {
    await db
      .updateTable('companion_volunteers')
      .set({ join_code_id: null })
      .where('tenant_id', '=', w.tenantId)
      .execute();
    await db.deleteFrom('campaign_join_codes').where('tenant_id', '=', w.tenantId).execute();
    await removeMergeWorkspace(w);
  });

  it('takes a sign-up while the campaign is active', async () => {
    await expect(signUp()).resolves.toMatchObject({ channel: 'email' });
    expect(await count('companion_volunteers')).toBe(2);
  });

  it('takes no sign-up after the archive, and says why', async () => {
    await archiveNorth();
    const people = await count('persons');
    await expect(signUp()).rejects.toThrow(CLOSED);
    expect([await count('persons'), await count('companion_volunteers'), await requests()]).toEqual([people, 1, 0]);
  });

  it('refuses a volunteer who was never approved', async () => {
    await db
      .updateTable('companion_volunteers')
      .set({ status: 'verified' })
      .where('tenant_id', '=', w.tenantId)
      .execute();
    await archiveNorth();
    await expect(signUp(`sam-${w.tenantId}@example.com`)).rejects.toThrow(CLOSED);
  });

  it('still sends an approved volunteer a code to sign in on a new phone', async () => {
    await archiveNorth();
    await expect(signUp(`sam-${w.tenantId}@example.com`)).resolves.toMatchObject({ channel: 'email' });
  });

  it('tells the page that the campaign is closed, only while it is archived', async () => {
    expect((await access.getAccess('join', code, null)).closed).toBeUndefined();
    await archiveNorth();
    expect(await access.getAccess('join', code, null)).toMatchObject({ state: 'need_identity', closed: true });
    expect((await access.getAccess('join', code, session)).state).toBe('ready');
    await new CampaignsController().unarchive(north, w.auth);
    expect((await access.getAccess('join', code, null)).closed).toBeUndefined();
    await expect(signUp()).resolves.toMatchObject({ channel: 'email' });
  });

  describe('when a volunteer who walked its turfs is given the link of another campaign', () => {
    const offered = async () => (await canvassing.getMyTurfs(session)).available.map((turf) => turf.turf_id);
    let south: string;
    let southTurf: string;
    let eastTurf: string;

    beforeEach(async () => {
      south = await addElection('South');
      southTurf = (await canvassing.addTurf(w.auth, { name: 'South turf', campaign_id: south })).id;
      eastTurf = (await canvassing.addTurf(w.auth, { name: 'East turf', campaign_id: await addElection('East') })).id;
      const sam = await db
        .selectFrom('companion_volunteers')
        .select('person_id')
        .where('tenant_id', '=', w.tenantId)
        .executeTakeFirstOrThrow();
      await canvassing.assignTurf(w.auth, {
        turf_id: northTurf,
        team_id: null,
        volunteer_person_id: String(sam.person_id),
      });
    });

    it('offers the turfs of that campaign only, on the phone they already use', async () => {
      await archiveNorth();
      const southLink = (await access.createJoinCode(w.auth, { campaign_id: south, label: 'South poster' })).code;
      expect(await offered()).toEqual([]);
      expect(await access.attachJoinCode(southLink, session)).toEqual({ turf_id: null });
      expect(await offered()).toEqual([southTurf]);
      await expect(canvassing.claimTurf(session, eastTurf)).rejects.toThrow('another campaign');
    });

    it('offers nothing more when that campaign is archived too, or their own is still active', async () => {
      const southLink = (await access.createJoinCode(w.auth, { campaign_id: south, label: 'South poster' })).code;
      await access.attachJoinCode(southLink, session);
      expect(await offered()).toEqual([]);
      await archiveNorth();
      await new CampaignsController().archive(south, w.auth);
      await access.attachJoinCode(southLink, session);
      expect(await offered()).toEqual([]);
    });
  });

  /** Owner's decision of 2026-12-24: archiving a campaign ends the access of its volunteers. */
  describe('for a volunteer who joined through it and was never put on a turf', () => {
    const offered = async () => (await canvassing.getMyTurfs(session)).available.map((turf) => turf.turf_id);
    let south: string;
    let southTurf: string;

    beforeEach(async () => {
      south = await addElection('South');
      southTurf = (await canvassing.addTurf(w.auth, { name: 'South turf', campaign_id: south })).id;
      await db.updateTable('turfs').set({ status: 'active' }).where('id', '=', southTurf).execute();
    });

    it('offers the turfs of its campaign, and none at all once that is archived', async () => {
      expect(await offered()).toEqual([northTurf]);
      await archiveNorth();
      expect(await offered()).toEqual([]);
      await expect(canvassing.claimTurf(session, southTurf)).rejects.toThrow('another campaign');
      await expect(canvassing.claimTurf(session, northTurf)).rejects.toThrow('another campaign');
    });

    it('gives the access back when the campaign is unarchived', async () => {
      await archiveNorth();
      await new CampaignsController().unarchive(north, w.auth);
      expect(await offered()).toEqual([northTurf]);
    });

    it('offers the turfs of an active campaign once they open its link', async () => {
      await archiveNorth();
      const southLink = (await access.createJoinCode(w.auth, { campaign_id: south, label: 'South poster' })).code;
      await access.attachJoinCode(southLink, session);
      expect(await offered()).toEqual([southTurf]);
    });

    it('does not take away the newer link of an active campaign when they sign in with the old one', async () => {
      await archiveNorth();
      const southLink = (await access.createJoinCode(w.auth, { campaign_id: south, label: 'South poster' })).code;
      await access.attachJoinCode(southLink, session);
      await signUp(`sam-${w.tenantId}@example.com`);
      expect(await offered()).toEqual([southTurf]);
    });
  });

  it('makes no new link for the campaign or its turfs until it is unarchived', async () => {
    const create = (input: { campaign_id?: string; turf_id?: string }) =>
      access.createJoinCode(w.auth, { ...input, label: 'New poster' });
    const links = async () =>
      (await db.selectFrom('campaign_join_codes').select('id').where('tenant_id', '=', w.tenantId).execute()).length;
    await archiveNorth();
    await expect(create({ campaign_id: north })).rejects.toThrow('archived');
    await expect(create({ turf_id: northTurf })).rejects.toThrow('archived');
    expect(await links()).toBe(1);
    await create({ campaign_id: w.campaignId });
    await new CampaignsController().unarchive(north, w.auth);
    await create({ turf_id: northTurf });
    expect(await links()).toBe(3);
  });

  it('puts nobody on a turf of the archived campaign', async () => {
    const turfLink = (await access.createJoinCode(w.auth, { turf_id: northTurf, label: 'Turf poster' })).code;
    await archiveNorth();
    expect(await access.attachJoinCode(turfLink, session)).toEqual({ turf_id: null });
    expect(await count('turf_assignments')).toBe(0);
  });

  it('puts an approved volunteer on the turf while the campaign is active', async () => {
    const turfLink = (await access.createJoinCode(w.auth, { turf_id: northTurf, label: 'Turf poster' })).code;
    expect(await access.attachJoinCode(turfLink, session)).toEqual({ turf_id: northTurf });
    expect(await count('turf_assignments')).toBe(1);
  });
});
