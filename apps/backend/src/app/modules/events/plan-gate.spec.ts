import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { EventsRouter } from './trpc.router';

/** Events are part of volunteer management, which needs Grassroots (GATED_FEATURES.volunteers in plans.ts). */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);
type Context = Parameters<typeof EventsRouter.createCaller>[0];
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NEEDS_GRASSROOTS = { code: 'FORBIDDEN', message: expect.stringContaining('requires the Grassroots plan') };

describe('events and the plan of the workspace', () => {
  const tenantId = rand();
  const ownerId = rand();
  const token = `events-plan-${rand()}`;
  const by = { tenant_id: tenantId, createdby_id: ownerId, updatedby_id: ownerId };
  const caller = EventsRouter.createCaller({
    auth: { tenant_id: tenantId, user_id: ownerId, session_id: token },
    res: { status: () => undefined },
  } as unknown as Context);

  const setPlan = (subscription_plan: string, demo_mode_at: Date | null = null) =>
    db.updateTable('tenants').set({ subscription_plan, demo_mode_at }).where('id', '=', tenantId).execute();
  const addEvent = (name: string) =>
    caller.add({
      name,
      slug: `events-plan-${rand()}`,
      start_time: new Date(Date.now() + DAY_MS),
      end_time: new Date(Date.now() + DAY_MS + HOUR_MS),
    });
  const eventNames = async (): Promise<string[]> =>
    (await db.selectFrom('events').select('name').where('tenant_id', '=', tenantId).execute()).map((row) => row.name);

  beforeAll(async () => {
    await db.insertInto('tenants').values({ id: tenantId, name: 'Events plan', subscription_plan: 'free' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: ownerId,
        email: `events-plan-${ownerId}@example.com`,
        password: 'password',
        first_name: 'Olive',
        last_name: 'Owner',
        verified: true,
        role: 'owner',
      })
      .execute();
    await db
      .insertInto('sessions')
      .values({
        session_id: hashToken(token),
        user_id: ownerId,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + HOUR_MS),
      })
      .execute();
    await db
      .insertInto('profiles')
      .values({ ...by, auth_id: ownerId, preferences: JSON.stringify({}) })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...by, admin_id: ownerId, name: 'The office', kind: 'office' })
      .execute();
  });

  beforeEach(async () => {
    await db.deleteFrom('events').where('tenant_id', '=', tenantId).execute();
  });

  afterAll(async () => {
    for (const table of [
      'background_jobs',
      'user_activity',
      'events',
      'profiles',
      'sessions',
      'campaigns',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('refuses a new event on Free, and saves nothing', async () => {
    await setPlan('free');
    await expect(addEvent('Town hall')).rejects.toMatchObject(NEEDS_GRASSROOTS);
    expect(await eventNames()).toEqual([]);
  });

  it('keeps the events of a workspace that went back to Free readable, but not editable', async () => {
    await setPlan('grassroots');
    const { id } = await addEvent('Town hall');

    await setPlan('free');

    expect((await caller.getAll({})).rows.map((row) => row.name)).toEqual(['Town hall']);
    await expect(caller.update({ id: String(id), data: { name: 'Renamed' } })).rejects.toMatchObject(NEEDS_GRASSROOTS);
    expect(await eventNames()).toEqual(['Town hall']);
  });

  it('allows a new event on Grassroots, and on Free while the demo data is in place', async () => {
    await setPlan('grassroots');
    await addEvent('On Grassroots');
    await setPlan('free', new Date());
    await addEvent('In the demo');
    expect((await eventNames()).sort()).toEqual(['In the demo', 'On Grassroots']);
  });
});
