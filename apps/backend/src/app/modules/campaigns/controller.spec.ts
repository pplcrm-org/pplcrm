import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CampaignsController } from './controller';
import { CampaignPersonFactsRepo } from './repositories/campaign-person-facts.repo';
import { CampaignsRepo } from './repositories/campaigns.repo';
import { BaseRepository } from '../../lib/base.repo';
import * as domainEvents from '../../lib/domain-events';
import { BadRequestError, NotFoundError } from '../../errors/app-errors';
import type { IAuthKeyPayload } from '@common';

// Campaign create/office-change commits `pending` boundary-match rows into the shared
// background_jobs queue. No queue lock is needed for them: the three spec files that read the
// queue globally insert their own rows in a high priority band, so `claimNextPendingJob` never
// prefers a row this file left behind. Everything this file reads back is scoped to its tenant_id.

function rand() {
  return String(Math.floor(Math.random() * 100000000) + 10000000);
}

async function createTestSeed(db: any) {
  const tenantId = rand();
  const userId = rand();
  const officeId = rand();

  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Test Tenant', subscription_plan: 'grassroots' })
    .execute();

  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `test-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  // kind defaults to 'office' — this is the permanent context every tenant has.
  await db
    .insertInto('campaigns')
    .values({
      id: officeId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Test Office',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();

  return { tenantId, userId, officeId };
}

async function cleanTenant(db: any, tenantId: string) {
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('profiles').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaign_subscriptions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('email_suppressions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaign_person_facts').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('delivery_route_stops').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('delivery_requests').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('delivery_routes').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turf_assignments').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('turfs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

async function createPerson(db: any, tenantId: string, campaignId: string, userId: string): Promise<string> {
  const household = await db
    .insertInto('households')
    .values({ tenant_id: tenantId, campaign_id: campaignId, createdby_id: userId, updatedby_id: userId })
    .returning('id')
    .executeTakeFirstOrThrow();
  const person = await db
    .insertInto('persons')
    .values({
      tenant_id: tenantId,
      campaign_id: campaignId,
      household_id: household.id,
      first_name: `Person-${rand()}`,
      last_name: 'Facts',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(person.id);
}

describe('CampaignsController', () => {
  const controller = new CampaignsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let officeId: string;
  let auth: IAuthKeyPayload;

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    userId = seed.userId;
    officeId = seed.officeId;

    auth = {
      tenant_id: tenantId,
      user_id: userId,
      name: 'Test User',
      session_id: 'test-session',
    } as IAuthKeyPayload;
  });

  afterEach(async () => {
    await cleanTenant(db, tenantId);
  });

  it('creates an election campaign as active', async () => {
    const created = await controller.addCampaign(
      { name: 'Riverdale 2026', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    expect(created).toBeTruthy();

    const rows = await controller.getSwitcherList(auth);
    const election = rows.find((c) => c.name === 'Riverdale 2026');
    expect(election?.kind).toBe('election');
    expect(election?.status).toBe('active');
  });

  it('queues an unmatched boundary re-match when a campaign is created', async () => {
    await controller.addCampaign(
      { name: 'Matchville 2026', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );

    const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
    const matchJobs = jobs
      .map((j: any) => ({
        status: j.status,
        payload: typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload,
      }))
      .filter((j: any) => j.payload.type === 'match_boundaries');
    expect(matchJobs).toHaveLength(1);
    expect(matchJobs[0].status).toBe('pending');
    expect(matchJobs[0].payload.scope).toBe('unmatched');
  });

  it('queues a re-match when an update moves the office, and not for a plain rename', async () => {
    const campaignId = rand();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Officeless Race',
        kind: 'election',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    const matchJobs = async () => {
      const jobs = await db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).execute();
      return jobs.filter((j: any) => {
        const payload = typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload;
        return payload.type === 'match_boundaries';
      });
    };

    // A rename touches none of the layer-deciding columns — no job.
    await controller.updateCampaign(campaignId, { name: 'Renamed Race' }, auth);
    expect(await matchJobs()).toHaveLength(0);

    // Moving the office to a modelled jurisdiction changes which boundary layers the workspace
    // needs — one pending job appears.
    await controller.updateCampaign(campaignId, { jurisdiction: 'ca_federal', seat_name: 'Ottawa Centre' }, auth);
    expect(await matchJobs()).toHaveLength(1);

    // A second office move while the first job is still pending coalesces instead of stacking.
    await controller.updateCampaign(
      campaignId,
      { jurisdiction: 'ca_provincial', office_region: 'AB', seat_name: 'Calgary-Varsity' },
      auth,
    );
    expect(await matchJobs()).toHaveLength(1);
  });

  /**
   * `set_id` says which boundary map an area name came from, and it arrives from the client. The
   * column's foreign key only proves the map exists somewhere in the table, not that it belongs to
   * the workspace saving it, so the write has to check ownership itself.
   */
  it('refuses an area whose map does not belong to this workspace', async () => {
    await expect(
      controller.updateCampaign(officeId, { seat_areas: [{ name: 'Ward 3', set_id: '999999999' }] }, auth),
    ).rejects.toBeInstanceOf(BadRequestError);

    // Nothing was written: the rejection happens before the replace.
    expect(await controller.getCampaignAreas(auth, officeId)).toHaveLength(0);

    // A hand-typed area names no map at all, which stays perfectly ordinary.
    await controller.updateCampaign(officeId, { seat_areas: [{ name: 'Ward 3', set_id: null }] }, auth);
    const areas = await controller.getCampaignAreas(auth, officeId);
    expect(areas.map((a) => a.name)).toEqual(['Ward 3']);
    expect(areas[0]?.set_id).toBeNull();
  });

  // The campaign and its areas were stored in two transactions: refused areas reported a failure,
  // but the campaign itself had been created or changed. (D2:10)
  const REFUSED_AREAS = [{ name: 'Ward 3', set_id: '999999999' }];

  it('creates no campaign when its areas are refused', async () => {
    const add = (seat_areas: { name: string; set_id: string | null }[]) =>
      controller.addCampaign(
        {
          name: 'Ward race',
          kind: 'election',
          description: null,
          notes: null,
          startdate: null,
          enddate: null,
          seat_areas,
        } as Parameters<CampaignsController['addCampaign']>[0],
        auth,
      );
    const stored = () =>
      db
        .selectFrom('campaigns')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('name', '=', 'Ward race')
        .execute();
    const logged = () =>
      db
        .selectFrom('user_activity')
        .select('activity')
        .where('tenant_id', '=', tenantId)
        .where('entity', '=', 'campaigns')
        .execute();

    await expect(add(REFUSED_AREAS)).rejects.toBeInstanceOf(BadRequestError);
    expect(await stored()).toHaveLength(0);
    expect(await logged()).toHaveLength(0);

    // Control: the same campaign with acceptable areas is stored once, with its areas.
    const created = await add([{ name: 'Ward 3', set_id: null }]);
    expect(await stored()).toHaveLength(1);
    expect((await controller.getCampaignAreas(auth, String(created.id))).map((a) => a.name)).toEqual(['Ward 3']);
    expect(await logged()).toEqual([{ activity: 'create' }]);
  });

  it('leaves a campaign as it was when its new areas are refused', async () => {
    await expect(
      controller.updateCampaign(officeId, { name: 'Renamed', seat_areas: REFUSED_AREAS }, auth),
    ).rejects.toBeInstanceOf(BadRequestError);

    const row = await db
      .selectFrom('campaigns')
      .select('name')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', officeId)
      .executeTakeFirst();
    expect(row?.name).toBe('Test Office');
  });

  it('always falls back to the oldest office context, whatever order the rows are stored in', async () => {
    const oldest = rand();
    await db
      .insertInto('campaigns')
      .values({
        id: oldest,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Oldest office, stored last',
        kind: 'office',
        createdby_id: userId,
        updatedby_id: userId,
        created_at: new Date('2020-01-01T00:00:00Z'),
      })
      .execute();

    expect(await new CampaignsRepo().resolveForWrite({ tenant_id: tenantId })).toBe(oldest);
  });

  it('refuses a second office context', async () => {
    await expect(
      controller.addCampaign(
        { name: 'Second Office', kind: 'office', description: null, notes: null, startdate: null, enddate: null },
        auth,
      ),
    ).rejects.toBeInstanceOf(BadRequestError);
  });

  it('archives and unarchives an election but never the office', async () => {
    await controller.addCampaign(
      { name: 'Race', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    const rows = await controller.getSwitcherList(auth);
    const election = rows.find((c) => c.kind === 'election');
    expect(election).toBeTruthy();
    // election must exist per the assertion above; String() also guards undefined
    const electionId = String(election?.id);

    await controller.archive(electionId, auth);
    let refreshed = await controller.getSwitcherList(auth);
    expect(refreshed.find((c) => String(c.id) === electionId)?.status).toBe('archived');

    await controller.unarchive(electionId, auth);
    refreshed = await controller.getSwitcherList(auth);
    expect(refreshed.find((c) => String(c.id) === electionId)?.status).toBe('active');

    await expect(controller.archive(officeId, auth)).rejects.toBeInstanceOf(BadRequestError);
  });

  it('pins editors to their assigned campaign and reverts them to office on archive', async () => {
    await controller.addCampaign(
      { name: 'Pin Race', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    const rows = await controller.getSwitcherList(auth);
    const electionId = String(rows.find((c) => c.kind === 'election')?.id);

    await db.updateTable('authusers').set({ campaign_id: electionId }).where('id', '=', userId).execute();

    // Editor: exactly the assigned campaign, no switching surface.
    const editorAuth = { ...auth, role: 'user' } as IAuthKeyPayload;
    let ctx = await controller.getContext(editorAuth);
    expect(ctx.active_campaign_id).toBe(electionId);
    expect(ctx.campaigns).toHaveLength(1);

    // Admin: every campaign stays visible.
    const adminCtx = await controller.getContext({ ...auth, role: 'admin' } as IAuthKeyPayload);
    expect(adminCtx.campaigns.length).toBeGreaterThan(1);

    // Archiving the election clears its members back to the office context.
    await controller.archive(electionId, auth);
    const me = await db.selectFrom('authusers').select('campaign_id').where('id', '=', userId).executeTakeFirst();
    expect(me?.campaign_id).toBeNull();
    ctx = await controller.getContext(editorAuth);
    expect(ctx.active_campaign_id).toBe(officeId);
  });

  it('archiving declines the campaign’s open yard-sign requests and retires its delivery outings', async () => {
    await controller.addCampaign(
      { name: 'Sweep Race', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    const rows = await controller.getSwitcherList(auth);
    const electionId = String(rows.find((c) => c.name === 'Sweep Race')?.id);

    // One open request sitting on a live (assigned) route of the same campaign.
    const household = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, campaign_id: electionId, createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const request = await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: tenantId,
        campaign_id: electionId,
        household_id: household.id,
        source: 'manual',
        status: 'approved',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    // The request is out with an active delivery outing (turf) of the same campaign.
    const turf = await db
      .insertInto('turfs')
      .values({
        tenant_id: tenantId,
        campaign_id: electionId,
        name: 'Sweep outing',
        status: 'active',
        mode: 'delivery',
        travel: 'drive',
        delivery_purpose: 'yard_sign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .updateTable('delivery_requests')
      .set({ turf_id: turf.id })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', request.id)
      .execute();

    await controller.archive(electionId, auth);

    // Archived campaign no longer holds the household's one-open-request slot: the request is
    // declined with its out-for-delivery pointer cleared, and the outing is retired.
    const afterRequest = await db
      .selectFrom('delivery_requests')
      .select(['status', 'turf_id'])
      .where('id', '=', request.id)
      .executeTakeFirstOrThrow();
    expect(afterRequest.status).toBe('declined');
    expect(afterRequest.turf_id).toBeNull();
    const afterTurf = await db.selectFrom('turfs').select('status').where('id', '=', turf.id).executeTakeFirstOrThrow();
    expect(afterTurf.status).toBe('retired');

    // The household's activity feed records the auto-decline (honest attribution).
    const activity = await db
      .selectFrom('user_activity')
      .select(['metadata'])
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'households')
      .where('entity_id', '=', String(household.id))
      .execute();
    const declines = activity.filter(
      (r: { metadata: unknown }) => (r.metadata as { action?: string })?.action === 'yard_sign_status',
    );
    expect(declines.length).toBeGreaterThan(0);

    // The household is free again: a new campaign can record a fresh request.
    const fresh = await db
      .insertInto('delivery_requests')
      .values({
        tenant_id: tenantId,
        campaign_id: officeId,
        household_id: household.id,
        source: 'manual',
        status: 'new',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    expect(fresh.id).toBeTruthy();
  });

  it('never hard-deletes campaigns', async () => {
    await expect(controller.delete()).rejects.toBeInstanceOf(BadRequestError);
    await expect(controller.deleteMany()).rejects.toBeInstanceOf(BadRequestError);
  });

  it('falls back to the office context when no preference is stored', async () => {
    const ctx = await controller.getContext(auth);
    expect(ctx.active_campaign_id).toBe(officeId);
    expect(ctx.campaigns.some((c) => c.id === officeId)).toBe(true);
  });

  it('rejects switching to a campaign from another tenant', async () => {
    await expect(controller.setActiveCampaign('999999999', auth)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('upserts person facts independently and clears back to Unknown', async () => {
    const personId = await createPerson(db, tenantId, officeId, userId);

    // Set support only — voting stays Unknown.
    await controller.upsertPersonFact({ campaign_id: officeId, person_id: personId, support_level: 'leaning' }, auth);
    let facts = await controller.getPersonFacts(personId, auth);
    expect(facts).toHaveLength(1);
    expect(facts[0]?.support_level).toBe('leaning');
    expect(facts[0]?.voting_status).toBeNull();

    // Set voting — the earlier support reading must survive.
    await controller.upsertPersonFact(
      { campaign_id: officeId, person_id: personId, voting_status: 'voted_advance' },
      auth,
    );
    facts = await controller.getPersonFacts(personId, auth);
    expect(facts[0]?.support_level).toBe('leaning');
    expect(facts[0]?.voting_status).toBe('voted_advance');

    // Explicit null resets to Unknown without touching the other fact.
    await controller.upsertPersonFact({ campaign_id: officeId, person_id: personId, support_level: null }, auth);
    facts = await controller.getPersonFacts(personId, auth);
    expect(facts[0]?.support_level).toBeNull();
    expect(facts[0]?.voting_status).toBe('voted_advance');
  });

  // D2:12
  it.each([
    ['another value', 'against', 'voted_advance'],
    ['Unknown', null, null],
  ] as const)(
    'an offline answer from before staff set the facts to %s does not replace them',
    async (_name, support_level, voting_status) => {
      const personId = await createPerson(db, tenantId, officeId, userId);
      const fact = { tenant_id: tenantId, campaign_id: officeId, person_id: personId, user_id: userId };
      const answer = { support_level: 'strong', voting_status: 'will_vote', source: 'canvass' } as const;
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      await controller.upsertPersonFact(
        { campaign_id: officeId, person_id: personId, support_level: 'leaning', voting_status: 'not_voting' },
        auth,
      );
      await controller.upsertPersonFact(
        { campaign_id: officeId, person_id: personId, support_level, voting_status },
        auth,
      );

      await new CampaignPersonFactsRepo().upsertFact({ ...fact, ...answer, recorded_at: hourAgo });
      const [kept] = await controller.getPersonFacts(personId, auth);
      expect(kept).toMatchObject({ support_level, voting_status, support_source: 'manual', voting_source: 'manual' });

      // Control: an answer given after the change counts.
      await new CampaignPersonFactsRepo().upsertFact({ ...fact, ...answer, recorded_at: new Date() });
      const [replaced] = await controller.getPersonFacts(personId, auth);
      expect(replaced).toMatchObject({ support_level: 'strong', voting_status: 'will_vote' });
    },
  );

  it('keeps facts independent per campaign', async () => {
    const personId = await createPerson(db, tenantId, officeId, userId);
    await controller.addCampaign(
      { name: 'Race 2026', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    const rows = await controller.getSwitcherList(auth);
    const electionId = String(rows.find((c) => c.kind === 'election')?.id);

    await controller.upsertPersonFact({ campaign_id: officeId, person_id: personId, support_level: 'strong' }, auth);
    await controller.upsertPersonFact({ campaign_id: electionId, person_id: personId, support_level: 'against' }, auth);

    const facts = await controller.getPersonFacts(personId, auth);
    expect(facts).toHaveLength(2);
    const byCampaign = new Map(facts.map((f) => [String(f.campaign_id), f.support_level]));
    expect(byCampaign.get(officeId)).toBe('strong');
    expect(byCampaign.get(electionId)).toBe('against');
  });

  it('rejects fact writes into an archived campaign', async () => {
    const personId = await createPerson(db, tenantId, officeId, userId);
    await controller.addCampaign(
      { name: 'Old Race', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    const rows = await controller.getSwitcherList(auth);
    const electionId = String(rows.find((c) => c.kind === 'election')?.id);
    await controller.archive(electionId, auth);

    await expect(
      controller.upsertPersonFact({ campaign_id: electionId, person_id: personId, support_level: 'strong' }, auth),
    ).rejects.toBeInstanceOf(BadRequestError);
  });

  it('manages per-campaign subscriptions with derived global layers', async () => {
    const household = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, campaign_id: officeId, createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const person = await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: officeId,
        household_id: household.id,
        first_name: 'Subscriber',
        last_name: 'Test',
        email: `sub-${rand()}@example.com`,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning(['id', 'email'])
      .executeTakeFirstOrThrow();
    const personId = String(person.id);

    await controller.addCampaign(
      { name: 'Race', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    const rows = await controller.getSwitcherList(auth);
    const electionId = String(rows.find((c) => c.kind === 'election')?.id);

    // Subscribe in the office, unsubscribe in the election — independent rows.
    await controller.setSubscription({ campaign_id: officeId, person_id: personId, status: 'subscribed' }, auth);
    await controller.setSubscription({ campaign_id: electionId, person_id: personId, status: 'unsubscribed' }, auth);

    // Sweep frontend2-4: each entry names the person, so the activity feed can.
    await controller.upsertPersonFact({ campaign_id: officeId, person_id: personId, support_level: 'strong' }, auth);
    const log = await db
      .selectFrom('user_activity')
      .select('metadata')
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'persons')
      .execute();
    expect(log.map((l: { metadata: Record<string, unknown> }) => l.metadata['entity_label'])).toEqual([
      'Subscriber Test',
      'Subscriber Test',
      'Subscriber Test',
    ]);

    const payload = await controller.getPersonSubscriptions(personId, auth);
    expect(payload.subscriptions).toHaveLength(2);
    const byCampaign = new Map(payload.subscriptions.map((s) => [String(s.campaign_id), s.status]));
    expect(byCampaign.get(officeId)).toBe('subscribed');
    expect(byCampaign.get(electionId)).toBe('unsubscribed');
    expect(payload.do_not_contact).toBe(false);
    expect(payload.suppressions).toHaveLength(0);

    // A suppression for the address shows up in the payload (global layer 2).
    await db
      .insertInto('email_suppressions')
      .values({ tenant_id: tenantId, email: person.email, reason: 'hard_bounce', occurred_at: new Date() })
      .execute();
    const suppressed = await controller.getPersonSubscriptions(personId, auth);
    expect(suppressed.suppressions.map((s) => s.reason)).toContain('hard_bounce');
  });

  // E1:EV-10
  describe('announcing a changed subscription', () => {
    let personId: string;
    let announced: string[];

    beforeEach(async () => {
      personId = await createPerson(db, tenantId, officeId, userId);
      await db
        .updateTable('persons')
        .set({ email: `announce-${rand()}@example.com` })
        .where('id', '=', personId)
        .execute();
      announced = [];
      vi.spyOn(domainEvents, 'emitDomainEvent').mockImplementation(async (event) => {
        if (event.type === 'person.subscription_changed' && event.personId === personId) announced.push(event.status);
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const set = (status: 'subscribed' | 'unsubscribed') =>
      controller.setSubscription({ campaign_id: officeId, person_id: personId, status }, auth);

    it('control: a first subscription and every change after it are announced', async () => {
      await set('subscribed');
      await set('unsubscribed');
      await set('subscribed');
      expect(announced).toEqual(['subscribed', 'unsubscribed', 'subscribed']);
    });

    it.each(['subscribed', 'unsubscribed'] as const)(
      'a status that is already %s is not announced again',
      async (status) => {
        await set(status);
        const repeated = await set(status);
        expect(announced).toEqual([status]);
        expect(repeated).toMatchObject({ person_id: personId, status });
      },
    );

    it('two clicks at the same moment are announced once', async () => {
      await Promise.all([set('subscribed'), set('subscribed')]);
      expect(announced).toEqual(['subscribed']);
    });
  });

  // E1:EV-10, with the automation itself in place of the announcement.
  describe('the "New subscriber" automation', () => {
    let personId: string;
    const subscribe = () =>
      controller.setSubscription({ campaign_id: officeId, person_id: personId, status: 'subscribed' }, auth);

    beforeEach(async () => {
      personId = await createPerson(db, tenantId, officeId, userId);
      await db
        .updateTable('persons')
        .set({ email: `enrol-${rand()}@example.com` })
        .where('id', '=', personId)
        .execute();
      const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
      const workflow = await db
        .insertInto('workflows')
        .values({ ...by, name: 'Welcome', status: 'active', trigger_type: 'new_subscriber' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('workflow_steps')
        .values({
          tenant_id: tenantId,
          workflow_id: workflow.id,
          step_number: 1,
          kind: 'create_task',
          config: JSON.stringify({ task_title: 'Say hello' }),
          delay_days: 0,
          delay_unit: 'days',
        })
        .execute();
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      for (const table of ['workflow_enrollments', 'workflow_steps', 'workflows']) {
        await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
      }
    });

    const enrolled = async (): Promise<string[]> => {
      const rows = await db
        .selectFrom('workflow_enrollments')
        .select('person_id')
        .where('tenant_id', '=', tenantId)
        .execute();
      return rows.map((row: { person_id: string }) => String(row.person_id));
    };

    it('does not start again for a subscriber who has finished it', async () => {
      await subscribe();
      expect(await enrolled()).toEqual([personId]);
      await db
        .updateTable('workflow_enrollments')
        .set({ status: 'completed', next_run_at: null })
        .where('tenant_id', '=', tenantId)
        .execute();

      await subscribe();
      expect(await enrolled()).toEqual([personId]);
    });

    it('the subscription is saved when starting the automation fails', async () => {
      vi.spyOn(domainEvents, 'emitDomainEvent').mockImplementation(async (_event, trx) => {
        // A failed statement makes the whole transaction unusable unless a savepoint contains it.
        await trx?.selectFrom('persons').select('id').where('tenant_id', '=', 'not a number').execute();
      });
      expect(await subscribe()).toMatchObject({ status: 'subscribed' });
      const { subscriptions } = await controller.getPersonSubscriptions(personId, auth);
      expect(subscriptions.map((row) => row.status)).toEqual(['subscribed']);
    });
  });

  it('refuses to subscribe a person with no email address', async () => {
    const personId = await createPerson(db, tenantId, officeId, userId);
    await expect(
      controller.setSubscription({ campaign_id: officeId, person_id: personId, status: 'subscribed' }, auth),
    ).rejects.toBeInstanceOf(BadRequestError);
  });

  it('scopes campaign-scoped tables by options.campaignId in the base getAll', async () => {
    await controller.addCampaign(
      { name: 'Scoped Race', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    const rows = await controller.getSwitcherList(auth);
    const electionId = String(rows.find((c) => c.kind === 'election')?.id);

    for (const [name, campaign] of [
      ['Office list', officeId],
      ['Election list', electionId],
    ] as const) {
      await db
        .insertInto('lists')
        .values({
          tenant_id: tenantId,
          campaign_id: campaign,
          name,
          object: 'people',
          is_dynamic: false,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }

    const listsRepo = new BaseRepository<'lists'>('lists' as never);
    const office = await listsRepo.getAllWithCounts({ tenant_id: tenantId, options: { campaignId: officeId } });
    expect(office.count).toBe(1);
    expect(office.rows[0]?.['name']).toBe('Office list');

    const election = await listsRepo.getAllWithCounts({ tenant_id: tenantId, options: { campaignId: electionId } });
    expect(election.count).toBe(1);
    expect(election.rows[0]?.['name']).toBe('Election list');

    // Without the option, both contexts' rows come back (tenant-wide).
    const all = await listsRepo.getAllWithCounts({ tenant_id: tenantId, options: {} });
    expect(all.count).toBe(2);

    await db.deleteFrom('lists').where('tenant_id', '=', tenantId).execute();
  });

  it('carries over support (never voting), and subscriptions only with the explicit flag', async () => {
    const personId = await createPerson(db, tenantId, officeId, userId);
    const person = await db
      .selectFrom('persons')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', personId)
      .executeTakeFirstOrThrow();
    await db
      .updateTable('persons')
      .set({ email: `carry-${rand()}@example.com` })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', person.id)
      .execute();

    // Office data: support + voting + a subscription.
    await controller.upsertPersonFact(
      { campaign_id: officeId, person_id: personId, support_level: 'leaning', voting_status: 'voted_eday' },
      auth,
    );
    await controller.setSubscription({ campaign_id: officeId, person_id: personId, status: 'subscribed' }, auth);

    await controller.addCampaign(
      { name: 'Next Race', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    const rows = await controller.getSwitcherList(auth);
    const electionId = String(rows.find((c) => c.kind === 'election')?.id);

    // Without the flag: support copies, voting never, subscriptions untouched.
    const first = await controller.carryOver(
      { source_campaign_id: officeId, target_campaign_id: electionId, copy_support: true, copy_subscriptions: false },
      auth,
    );
    expect(first.support_copied).toBe(1);
    expect(first.subscriptions_copied).toBe(0);

    const facts = await controller.getPersonFacts(personId, auth);
    const electionFact = facts.find((f) => String(f.campaign_id) === electionId);
    expect(electionFact?.support_level).toBe('leaning');
    expect(electionFact?.support_source).toBe('carryover');
    expect(electionFact?.voting_status).toBeNull();

    let payload = await controller.getPersonSubscriptions(personId, auth);
    expect(payload.subscriptions.some((s) => String(s.campaign_id) === electionId)).toBe(false);

    // With the flag: subscriptions copy as 'copied'; the earlier support row is not clobbered.
    const second = await controller.carryOver(
      { source_campaign_id: officeId, target_campaign_id: electionId, copy_support: true, copy_subscriptions: true },
      auth,
    );
    expect(second.support_copied).toBe(0);
    expect(second.subscriptions_copied).toBe(1);

    payload = await controller.getPersonSubscriptions(personId, auth);
    const copied = payload.subscriptions.find((s) => String(s.campaign_id) === electionId);
    expect(copied?.status).toBe('subscribed');
    expect(copied?.consent_source).toBe('copied');

    // Guards: same campaign, archived target.
    await expect(
      controller.carryOver(
        { source_campaign_id: officeId, target_campaign_id: officeId, copy_support: true, copy_subscriptions: false },
        auth,
      ),
    ).rejects.toBeInstanceOf(BadRequestError);
    await controller.archive(electionId, auth);
    await expect(
      controller.carryOver(
        { source_campaign_id: officeId, target_campaign_id: electionId, copy_support: true, copy_subscriptions: false },
        auth,
      ),
    ).rejects.toBeInstanceOf(BadRequestError);
  });

  it('assertWritable blocks archived campaigns and missing ones', async () => {
    const repo = new CampaignsRepo();
    await controller.addCampaign(
      { name: 'Done Race', kind: 'election', description: null, notes: null, startdate: null, enddate: null },
      auth,
    );
    const rows = await controller.getSwitcherList(auth);
    const election = rows.find((c) => c.kind === 'election');
    const electionId = String(election?.id);

    await expect(repo.assertWritable({ tenant_id: tenantId, campaign_id: electionId })).resolves.toBeUndefined();

    await controller.archive(electionId, auth);
    await expect(repo.assertWritable({ tenant_id: tenantId, campaign_id: electionId })).rejects.toBeInstanceOf(
      BadRequestError,
    );
    await expect(repo.assertWritable({ tenant_id: tenantId, campaign_id: '999999999' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
