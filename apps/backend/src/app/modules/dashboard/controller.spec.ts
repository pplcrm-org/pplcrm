import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardController } from './controller';
import { computeDashboardSnapshot } from './dashboard-stats.service';
import { BaseRepository } from '../../lib/base.repo';
import { runWithTenant } from '../../lib/tenant-context';

describe('DashboardController Closed Emails Attribution', () => {
  const controller = new DashboardController();
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let tenantId: string;
  let user1Id: string; // Dana (closer)
  let user2Id: string; // Priya (assignee)
  let campaignId: string;
  let emailId: string;

  beforeEach(async () => {
    tenantId = rand();
    user1Id = rand();
    user2Id = rand();
    campaignId = rand();
    emailId = rand();

    // 1. Tenant
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Stats Test Tenant',
      })
      .execute();

    // 2. Users
    await db
      .insertInto('authusers')
      .values([
        {
          id: user1Id,
          tenant_id: tenantId,
          email: `dana-${user1Id}@example.com`,
          password: 'password',
          first_name: 'Dana',
          last_name: 'Okonkwo',
          verified: true,
          createdby_id: user1Id,
          updatedby_id: user1Id,
        },
        {
          id: user2Id,
          tenant_id: tenantId,
          email: `priya-${user2Id}@example.com`,
          password: 'password',
          first_name: 'Priya',
          last_name: 'Ali',
          verified: true,
          createdby_id: user2Id,
          updatedby_id: user2Id,
        },
      ])
      .execute();

    // 3. Campaign (emails are campaign-scoped, §15)
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: user1Id,
        name: 'Stats Test Campaign',
        createdby_id: user1Id,
        updatedby_id: user1Id,
      })
      .execute();

    // 4. Email in Inbox (folder_id '11'), assigned to Priya (user2Id), but closed
    await db
      .insertInto('emails')
      .values({
        id: emailId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        folder_id: '11',
        from_email: 'customer@example.com',
        to_email: 'support@example.com',
        subject: 'Issue Inquiry',
        preview: 'Preview',
        is_favourite: false,
        status: 'closed',
        assigned_to: user2Id,
        createdby_id: user2Id,
        updatedby_id: user2Id,
      })
      .execute();

    // 5. Activity log recording that Dana (user1Id) closed the email
    await db
      .insertInto('user_activity')
      .values({
        tenant_id: tenantId,
        user_id: user1Id,
        activity: 'close',
        entity: 'email',
        entity_id: emailId,
        createdby_id: user1Id,
        updatedby_id: user1Id,
      })
      .execute();
  });

  afterEach(async () => {
    // getStats' first-view bootstrap enqueues a refresh job and the snapshot writer may land a
    // row — both must not leak into other specs (the shared test DB runs worker specs too).
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('dashboard_stats_snapshots').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('emails').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('attributes closed emails to the actual closer (Dana), not the assignee (Priya), in every snapshot window', async () => {
    // Closed-email attribution moved off the request path into the snapshot computation
    // (REVIEW6 T1-3); the semantic under test is unchanged.
    const snapshot = await computeDashboardSnapshot(db, tenantId);

    for (const key of ['d7', 'd30', 'd60', 'd90'] as const) {
      const window = snapshot.windows[key];
      expect(window.closedCount).toBe(1);
      const closer = window.perUser.find((u) => String(u.user_id) === user1Id);
      const assignee = window.perUser.find((u) => String(u.user_id) === user2Id);
      expect(closer?.closedCount).toBe(1);
      // Priya neither closed nor responded to anything, so she has no per-user row at all.
      expect(assignee).toBeUndefined();
    }
  });

  it('getStats serves live open counts, reports no snapshot yet, and queues the one-time bootstrap refresh', async () => {
    const auth = { tenant_id: tenantId, user_id: user1Id, name: 'Dana' } as any;
    const stats = await controller.getStats(auth);

    // The only seeded email is closed: nothing open, nothing unassigned.
    expect(stats.totalOpenCount).toBe(0);
    expect(stats.unassignedCount).toBe(0);
    // The field-operations counts ride the same response; an empty workspace reads all zeros.
    expect(stats.field).toEqual({
      doorsKnocked7d: 0,
      conversations7d: 0,
      turfsKnockingNow: 0,
      turfDoorsTotal: 0,
      turfDoorsKnocked: 0,
      signsDelivered7d: 0,
    });
    // Same for the money tile (same repo query as the Donations page tiles).
    expect(stats.donations).toEqual({ thisMonthCents: 0, thisMonthCount: 0, thisMonthByCurrency: [] });

    // No snapshot exists yet — the read reports that honestly and queues the coalesced bootstrap.
    expect(stats.snapshot.windows).toBeNull();
    expect(stats.snapshot.computedAt).toBeNull();
    expect(stats.snapshot.refreshPending).toBe(true);

    const job = await db
      .selectFrom('background_jobs')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    expect(job).toBeDefined();

    // A second read must coalesce, not stack a second job.
    await controller.getStats(auth);
    const jobs = await db.selectFrom('background_jobs').select('id').where('tenant_id', '=', tenantId).execute();
    expect(jobs.length).toBe(1);
  });
});

describe('DashboardController — field-ops coverage, delivered signs and money tiles', () => {
  const controller = new DashboardController();
  const db = (BaseRepository as any)._db;
  const rand = () => String(Math.floor(Math.random() * 100000000) + 10000000);
  let tenantId: string;
  let userId: string;
  let campaignId: string;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Tiles Test Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `tiles-${userId}@example.com`,
        password: 'x',
        first_name: 'Tile',
        last_name: 'Tester',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Tiles Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('dashboard_stats_snapshots').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('delivery_route_stops').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('delivery_routes').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('delivery_requests').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('turf_knocks').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('turf_households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('turfs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('donations').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('newsletters').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('counts covered doors on live turfs, delivered signs over both paths, and money this month', async () => {
    // Three doors on one live turf; door 1 knocked (a 'cleared' undo row must not count as
    // coverage on door 2).
    const turfId = rand();
    await db
      .insertInto('turfs')
      .values({
        id: turfId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Tile Turf',
        status: 'active',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const doorIds = [rand(), rand(), rand()];
    for (const [i, id] of doorIds.entries()) {
      await db
        .insertInto('households')
        .values({
          id,
          tenant_id: tenantId,
          campaign_id: campaignId,
          street_num: String(i + 1),
          street1: 'Tile St',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
      await db
        .insertInto('turf_households')
        .values({
          tenant_id: tenantId,
          turf_id: turfId,
          household_id: id,
          walk_order: i + 1,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }
    await db
      .insertInto('turf_knocks')
      .values([
        {
          tenant_id: tenantId,
          turf_id: turfId,
          household_id: doorIds[0],
          outcome: 'conversation',
          source: 'companion',
          knocked_at: new Date(),
          createdby_id: userId,
          updatedby_id: userId,
        },
        {
          tenant_id: tenantId,
          turf_id: turfId,
          household_id: doorIds[1],
          outcome: 'cleared',
          source: 'companion',
          knocked_at: new Date(),
          createdby_id: userId,
          updatedby_id: userId,
        },
        // Door 3: a result that was undone a moment later, so nobody has covered it.
        {
          tenant_id: tenantId,
          turf_id: turfId,
          household_id: doorIds[2],
          outcome: 'no_answer',
          source: 'companion',
          knocked_at: new Date(Date.now() - 1000),
          createdby_id: userId,
          updatedby_id: userId,
        },
        {
          tenant_id: tenantId,
          turf_id: turfId,
          household_id: doorIds[2],
          outcome: 'cleared',
          source: 'companion',
          knocked_at: new Date(),
          createdby_id: userId,
          updatedby_id: userId,
        },
      ])
      .execute();

    // Sign deliveries: one through a route stop (acted_at now), one direct flip with no stop.
    // delivery_requests.id is GENERATED ALWAYS AS IDENTITY, so the DB assigns the ids.
    const requestRows = await db
      .insertInto('delivery_requests')
      .values([
        {
          tenant_id: tenantId,
          campaign_id: campaignId,
          household_id: doorIds[0],
          source: 'manual',
          status: 'delivered',
          createdby_id: userId,
          updatedby_id: userId,
        },
        {
          tenant_id: tenantId,
          campaign_id: campaignId,
          household_id: doorIds[1],
          source: 'manual',
          status: 'delivered',
          createdby_id: userId,
          updatedby_id: userId,
        },
      ])
      .returning('id')
      .execute();
    const reqStop = String(requestRows[0]?.id);
    const routeRow = await db
      .insertInto('delivery_routes')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Tile Route',
        status: 'completed',
        start_address: '1 Tile Way',
        start_lat: 43.65,
        start_lng: -79.38,
        params: JSON.stringify({}),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('delivery_route_stops')
      .values({
        tenant_id: tenantId,
        route_id: String(routeRow.id),
        request_id: reqStop,
        seq: 1,
        status: 'delivered',
        acted_at: new Date(),
        acted_via: 'volunteer_link',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // Money: one $25 gift this month, one old gift that must not count.
    await db
      .insertInto('donations')
      .values([
        { tenant_id: tenantId, campaign_id: campaignId, amount: 2500, status: 'succeeded' },
        {
          tenant_id: tenantId,
          campaign_id: campaignId,
          amount: 9900,
          status: 'succeeded',
          created_at: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
        },
      ])
      .execute();

    const auth = { tenant_id: tenantId, user_id: userId, name: 'Tile' } as any;
    const stats = await controller.getStats(auth);

    expect(stats.field.turfDoorsTotal).toBe(3);
    expect(stats.field.turfDoorsKnocked).toBe(1);
    // mail2-9: the undone result at door 3 is no visit in the last 7 days either.
    expect(stats.field.doorsKnocked7d).toBe(1);
    expect(stats.field.conversations7d).toBe(1);

    // A turf whose only recent result was undone is still being worked.
    await db
      .deleteFrom('turf_knocks')
      .where('tenant_id', '=', tenantId)
      .where('household_id', '!=', doorIds[2])
      .execute();
    expect((await controller.getStats(auth)).field).toMatchObject({
      doorsKnocked7d: 0,
      conversations7d: 0,
      turfsKnockingNow: 1,
    });
    // One via the stop's acted_at, one via the direct flip — each request once.
    expect(stats.field.signsDelivered7d).toBe(2);
    expect(stats.donations).toEqual({
      thisMonthCents: 2500,
      thisMonthCount: 1,
      // money2-6: amounts in different currencies cannot be added up.
      thisMonthByCurrency: [{ currency: 'CAD', cents: 2500 }],
    });
  });

  // frontend2-11
  describe('new contacts by day', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;

    // Noon in the workspace (Toronto time), so that the UTC date is the same day. With the real clock
    // this failed every evening, when the UTC date is already tomorrow.
    beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-23T17:00:00Z'), toFake: ['Date'] }));
    afterEach(() => vi.useRealTimers());

    const growth = async () =>
      (await controller.getStats({ tenant_id: tenantId, user_id: userId, name: 'Tile' } as any)).contactsGrowth;

    it('lists every day up to today, with 0 for the days nobody was added', async () => {
      const now = Date.now();
      const householdId = rand();
      await db
        .insertInto('households')
        .values({
          id: householdId,
          tenant_id: tenantId,
          campaign_id: campaignId,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
      for (const daysAgo of [15, 5, 5]) {
        await db
          .insertInto('persons')
          .values({
            id: rand(),
            tenant_id: tenantId,
            household_id: householdId,
            first_name: 'New',
            created_at: new Date(now - daysAgo * DAY_MS),
            createdby_id: userId,
            updatedby_id: userId,
          })
          .execute();
      }
      const days = await growth();
      const dateOf = (daysAgo: number) => new Date(now - daysAgo * DAY_MS).toISOString().slice(0, 10);
      expect(days.map((d) => d.date)).toEqual(Array.from({ length: 31 }, (_, i) => dateOf(30 - i)));
      expect(days.filter((d) => d.count > 0)).toEqual([
        { date: dateOf(15), count: 1 },
        { date: dateOf(5), count: 2 },
      ]);
    });

    it('is empty when nobody was added, so the page shows its empty state', async () => {
      expect(await growth()).toEqual([]);
    });
  });

  describe('draft newsletter (mail-jobs-9)', () => {
    const auth = (): any => ({ tenant_id: tenantId, user_id: userId, name: 'Tile' });
    const audit = (): object => ({ createdby_id: userId, updatedby_id: userId });

    async function addNewsletter(values: object): Promise<string> {
      const id = rand();
      await db
        .insertInto('newsletters')
        .values({ id, tenant_id: tenantId, campaign_id: campaignId, name: 'N', subject: 'S', ...audit(), ...values })
        .execute();
      return id;
    }

    it('returns the saved draft, not a newsletter that was sent after it', async () => {
      const draftId = await addNewsletter({
        name: 'June update',
        status: 'draft',
        total_recipients: 12,
        updated_at: new Date('2026-06-01T00:00:00Z'),
      });
      await addNewsletter({ name: 'Sent one', status: 'sent', updated_at: new Date('2026-06-02T00:00:00Z') });

      const stats = await controller.getStats(auth());

      expect(stats.draftNewsletter).toEqual({ id: draftId, name: 'June update', total_recipients: 12 });
    });

    it('does not show a draft of another campaign to a user limited to one campaign', async () => {
      const otherCampaignId = rand();
      await db
        .insertInto('campaigns')
        .values({
          id: otherCampaignId,
          tenant_id: tenantId,
          admin_id: userId,
          name: 'Other',
          kind: 'election',
          ...audit(),
        })
        .execute();
      await addNewsletter({ status: 'draft', campaign_id: otherCampaignId });

      const pinned = await runWithTenant(tenantId, () => controller.getStats(auth()), campaignId);
      expect(pinned.draftNewsletter).toBeNull();
      expect((await controller.getStats(auth())).draftNewsletter).not.toBeNull(); // control
    });
  });
});
