import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { trackRequestScope } from '../../lib/request-scope';
import volunteerEventsPublicRoute from '../volunteer-events/routes/volunteer-events-public.route';
import {
  removeFormWorkspace,
  seedFormWorkspace,
  type FormWorkspace,
} from '../web-forms/test-utils/public-form-workspace';
import eventsPublicRoute from './routes/events-public.route';

const db = BaseRepository.dbInstance;
const TIMES = { start_time: '2099-06-10T18:00:00Z', end_time: '2099-06-10T20:00:00Z' };

/** Events and shifts need Grassroots. Pages published before a move to Free must not keep taking sign-ups. */
describe('the public event and shift pages of a workspace on Free', () => {
  let w: FormWorkspace;
  let app: FastifyInstance;
  let visitor = 0;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(eventsPublicRoute, { prefix: '/api/event-pages' });
    await app.register(volunteerEventsPublicRoute, { prefix: '/api/events' });
    await app.ready();
  });
  afterAll(() => app.close());

  beforeEach(async () => {
    w = await seedFormWorkspace();
    const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
    await db
      .insertInto('events')
      .values({ ...by, ...TIMES, campaign_id: w.officeId, name: 'Rally', slug: 'rally', is_published: true })
      .execute();
    await db
      .insertInto('volunteer_events')
      .values({ ...by, ...TIMES, name: 'Phone bank', slug: 'phone-bank', is_private: false })
      .execute();
  });
  afterEach(async () => {
    for (const table of ['event_registrations', 'events', 'volunteer_shifts', 'volunteer_events'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeFormWorkspace(w);
  });

  const setPlan = (subscription_plan: string, demo_mode_at: Date | null = null) =>
    db.updateTable('tenants').set({ subscription_plan, demo_mode_at }).where('id', '=', w.tenantId).execute();
  const nextIp = (): string => `10.89.0.${(visitor += 1)}`;
  const get = async (path: string) =>
    (await app.inject({ method: 'GET', url: `/api/${path}?t=${w.slug}`, remoteAddress: nextIp() })).json();
  const send = async (path: string) => {
    const payload = { email: 'late@example.com', first_name: 'Lena' };
    const url = `/api/${path}?t=${w.slug}`;
    const res = await app.inject({ method: 'POST', url, payload, remoteAddress: nextIp() });
    return { status: res.statusCode, body: res.json() };
  };
  const people = async (): Promise<number> =>
    (await db.selectFrom('persons').select('id').where('tenant_id', '=', w.tenantId).execute()).length;
  const listed = async (): Promise<string[]> =>
    (await get('events/org')).events.map((shift: { name: string }) => shift.name);
  const listedEvents = async (): Promise<string[]> =>
    (await get('event-pages/org')).events.map((event: { name: string }) => event.name);

  it('say that they are closed, and list no shifts', async () => {
    await setPlan('free');
    expect(await get('event-pages/e/rally')).toEqual({ status: 'closed', orgName: 'Public forms', name: 'Rally' });
    expect(await get('events/v/phone-bank')).toEqual({
      status: 'closed',
      orgName: 'Public forms',
      name: 'Phone bank',
    });
    expect(await listed()).toEqual([]);
    expect(await listedEvents()).toEqual([]);
  });

  it('list the upcoming published events of open campaigns, soonest first, and no others', async () => {
    const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId, campaign_id: w.officeId };
    const soon = { start_time: '2098-01-05T18:00:00Z', end_time: '2098-01-05T20:00:00Z' };
    const past = { start_time: '2020-01-05T18:00:00Z', end_time: '2020-01-05T20:00:00Z' };
    await db
      .insertInto('events')
      .values([
        { ...by, ...soon, name: 'Town hall', slug: 'town-hall', is_published: true },
        { ...by, ...soon, name: 'Not announced', slug: 'not-announced', is_published: false },
        { ...by, ...past, name: 'Last year', slug: 'last-year', is_published: true },
        { ...by, ...soon, campaign_id: w.electionId, name: 'Old race', slug: 'old-race', is_published: true },
      ])
      .execute();
    expect(await listedEvents()).toEqual(['Town hall', 'Old race', 'Rally']);

    await db.updateTable('campaigns').set({ status: 'archived' }).where('id', '=', w.electionId).execute();
    const listing = await get('event-pages/org');
    expect(listing.orgName).toBe('Public forms');
    expect(listing.events.map((event: { slug: string }) => event.slug)).toEqual(['town-hall', 'rally']);
    expect(Object.keys(listing.events[0]).sort()).toEqual(
      ['description', 'end_time', 'location_address', 'name', 'slug', 'start_time'].sort(),
    );
  });

  it('refuse a visitor who still has the page open, and save nobody', async () => {
    await setPlan('free');
    expect(await send('event-pages/rsvp/rally')).toEqual({
      status: 403,
      body: { error: 'Registration is closed. Your registration was not saved.' },
    });
    expect(await send('events/signup/phone-bank')).toEqual({
      status: 403,
      body: { error: 'Sign-up is closed. Your sign-up was not saved.' },
    });
    expect(await people()).toBe(0);
  });

  it.each([
    ['after an upgrade', 'grassroots', null],
    ['while the demo data is in place', 'free', new Date()],
  ])('take sign-ups %s', async (_when, plan, demoModeAt) => {
    await setPlan('free');
    await setPlan(plan, demoModeAt);
    expect((await get('event-pages/e/rally')).event.name).toBe('Rally');
    expect((await get('events/v/phone-bank')).event.name).toBe('Phone bank');
    expect(await listed()).toEqual(['Phone bank']);
    expect(await listedEvents()).toEqual(['Rally']);
    expect((await send('event-pages/rsvp/rally')).status).toBe(200);
    expect((await send('events/signup/phone-bank')).status).toBe(200);
    expect(await people()).toBe(1);
  });
});
