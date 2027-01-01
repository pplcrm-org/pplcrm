import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AddTicketTypeObj, type IAuthKeyPayload } from '@common';
import { EventsController } from './controller';
import { WorkflowsController } from '../workflows/controller';
import { BaseRepository } from '../../lib/base.repo';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

async function createTestSeed(db: any) {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();

  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'Events Test Tenant', subscription_plan: 'grassroots' })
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

  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Test Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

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

  await db
    .updateTable('tenants')
    .set({ admin_id: userId, createdby_id: userId, placeholder_household_id: householdId })
    .where('id', '=', tenantId)
    .execute();

  return { tenantId, userId, campaignId, householdId };
}

async function cleanTenant(db: any, tenantId: string) {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();

  await db.deleteFrom('event_registrations').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('event_ticket_types').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('events').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('EventsController', () => {
  const controller = new EventsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let auth: IAuthKeyPayload;

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    userId = seed.userId;
    campaignId = seed.campaignId;
    householdId = seed.householdId;
    auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', session_id: 'test-session' };
  });

  afterEach(async () => {
    await cleanTenant(db, tenantId);
  });

  function eventPayload(overrides: Record<string, unknown> = {}) {
    const now = Date.now();
    return {
      name: 'Community Fair',
      slug: `community-fair-${rand()}`,
      start_time: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
      end_time: new Date(now + 26 * 60 * 60 * 1000).toISOString(),
      ...overrides,
    };
  }

  it('creates an event with default fields', async () => {
    const payload = eventPayload();
    const event = await controller.addEvent(payload, auth);

    expect(event).toBeDefined();
    expect(event.name).toBe('Community Fair');
    expect(event.slug).toBe(payload.slug);
    expect(event.is_published).toBe(false);
    expect(event.fields).toEqual(['first_name', 'last_name', 'email', 'mobile', 'notes']);
  });

  it('rejects creating an event with a duplicate slug', async () => {
    const payload = eventPayload();
    await controller.addEvent(payload, auth);

    await expect(controller.addEvent(eventPayload({ slug: payload.slug }), auth)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('rejects creating an event whose end time is before its start time', async () => {
    const now = Date.now();
    const payload = eventPayload({
      start_time: new Date(now + 26 * 60 * 60 * 1000).toISOString(),
      end_time: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
    });

    await expect(controller.addEvent(payload, auth)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('checks slug uniqueness, excluding the current event id when updating', async () => {
    const event = await controller.addEvent(eventPayload(), auth);

    const takenResult = await controller.checkSlugUnique(event.slug, null, auth);
    expect(takenResult.unique).toBe(false);

    const selfExcludedResult = await controller.checkSlugUnique(event.slug, String(event.id), auth);
    expect(selfExcludedResult.unique).toBe(true);

    const freeResult = await controller.checkSlugUnique(`free-slug-${rand()}`, null, auth);
    expect(freeResult.unique).toBe(true);
  });

  it('updates an event and rejects a duplicate slug on update', async () => {
    const eventA = await controller.addEvent(eventPayload(), auth);
    const eventB = await controller.addEvent(eventPayload(), auth);

    const updated = await controller.updateEvent(String(eventA.id), { name: 'Updated Name' }, auth);
    expect(updated?.name).toBe('Updated Name');

    await expect(controller.updateEvent(String(eventB.id), { slug: eventA.slug }, auth)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('rejects updating an event so its end time precedes its start time', async () => {
    const event = await controller.addEvent(eventPayload(), auth);
    const now = Date.now();

    await expect(
      controller.updateEvent(
        String(event.id),
        {
          start_time: new Date(now + 48 * 60 * 60 * 1000).toISOString(),
          end_time: new Date(now + 1 * 60 * 60 * 1000).toISOString(),
        },
        auth,
      ),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('lists events with registration counts', async () => {
    await controller.addEvent(eventPayload(), auth);
    await controller.addEvent(eventPayload(), auth);

    const result = await controller.getAllEvents(auth, {});
    expect(result.count).toBeGreaterThanOrEqual(2);
    expect(result.rows.every((r: any) => 'registrations_count' in r)).toBe(true);
  });

  it('lists the next event first, and the most recent first among past events', async () => {
    const at = (name: string, days: number): Record<string, unknown> => ({
      name,
      start_time: new Date(Date.now() + days * 86_400_000).toISOString(),
      end_time: new Date(Date.now() + days * 86_400_000 + 3_600_000).toISOString(),
    });
    for (const event of [at('In 9 days', 9), at('In 2 days', 2), at('9 days ago', -9), at('2 days ago', -2)]) {
      await controller.addEvent(eventPayload(event), auth);
    }
    const names = async (options: Record<string, unknown>): Promise<unknown[]> =>
      (await controller.getAllEvents(auth, options)).rows.map((row: Record<string, unknown>) => row['name']);

    expect(await names({})).toEqual(['In 2 days', 'In 9 days']);
    expect(await names({ includeArchived: true })).toEqual(['2 days ago', '9 days ago']);
    expect(await names({ filterModel: { name: { op: 'contains', value: 'in 9' } } })).toEqual(['In 9 days']);
    expect(
      await names({
        sortModel: [
          { colId: 'registrations_count', sort: 'desc' },
          { colId: 'name', sort: 'desc' },
        ],
      }),
    ).toEqual(['In 9 days', 'In 2 days']);
  });

  it('manages ticket types for an event', async () => {
    const event = await controller.addEvent(eventPayload(), auth);

    const ticketType = await controller.addTicketType(
      { event_id: String(event.id), name: 'General', price_cents: 1000, capacity: 2 },
      auth,
    );
    expect(ticketType).toBeDefined();

    const list = await controller.getTicketTypesForEvent(String(event.id), auth);
    expect(list).toHaveLength(1);

    const updated = await controller.updateTicketType(String(ticketType.id), { name: 'VIP' }, auth);
    expect(updated?.name).toBe('VIP');

    const deleted = await controller.deleteTicketType(String(ticketType.id), auth);
    expect(deleted).toBe(true);

    const listAfterDelete = await controller.getTicketTypesForEvent(String(event.id), auth);
    expect(listAfterDelete).toHaveLength(0);
  });

  it('persists a drag-to-reorder of ticket types as sort_order and honors it on read', async () => {
    const event = await controller.addEvent(eventPayload(), auth);
    const eventId = String(event.id);
    const a = await controller.addTicketType({ event_id: eventId, name: 'A', price_cents: 0 }, auth);
    const b = await controller.addTicketType({ event_id: eventId, name: 'B', price_cents: 0 }, auth);
    const c = await controller.addTicketType({ event_id: eventId, name: 'C', price_cents: 0 }, auth);
    const ids = [String(a.id), String(b.id), String(c.id)];

    // Reverse the order: C, B, A.
    const reversed = [ids[2], ids[1], ids[0]] as string[];
    const res = await controller.reorderTicketTypes({ event_id: eventId, ordered_ids: reversed }, auth);
    expect(res).toEqual({ reordered: 3 });

    // getTicketTypesForEvent orders by sort_order asc — the public read path uses the same order.
    const listed = await controller.getTicketTypesForEvent(eventId, auth);
    expect(listed.map((t) => String(t.id))).toEqual(reversed);
    expect(listed.map((t) => t.sort_order)).toEqual([0, 1, 2]);

    const publicList = await controller.getTicketTypesByEventId(eventId, tenantId);
    expect(publicList.map((t) => t.name)).toEqual(['C', 'B', 'A']);
  });

  // C5:FORMS-7: a new ticket type was stored at position 0, before or between the ordered ones.
  it('lists a new ticket type last, for staff and on the public page', async () => {
    const event = await controller.addEvent(eventPayload(), auth);
    const event_id = String(event.id);
    const add = (name: string, more: { sort_order?: number } = {}) =>
      controller.addTicketType(AddTicketTypeObj.parse({ event_id, name, price_cents: 0, ...more }), auth);
    const names = async (): Promise<string[][]> => [
      (await controller.getTicketTypesForEvent(event_id, auth)).map((t) => t.name),
      (await controller.getTicketTypesByEventId(event_id, tenantId)).map((t) => t.name),
    ];
    const general = await add('General');
    const student = await add('Student');
    await controller.reorderTicketTypes({ event_id, ordered_ids: [String(student.id), String(general.id)] }, auth);

    await add('VIP');
    const inOrder = ['Student', 'General', 'VIP'];
    expect(await names()).toEqual([inOrder, inOrder]);

    // A position that is given is kept. Equal positions list the older one first.
    await add('Press', { sort_order: 0 });
    const withPress = ['Student', 'Press', 'General', 'VIP'];
    expect(await names()).toEqual([withPress, withPress]);
  });

  it('rejects a ticket reorder whose ids are not exactly the event’s ticket types', async () => {
    const event = await controller.addEvent(eventPayload(), auth);
    const eventId = String(event.id);
    const a = await controller.addTicketType({ event_id: eventId, name: 'A', price_cents: 0 }, auth);
    const b = await controller.addTicketType({ event_id: eventId, name: 'B', price_cents: 0 }, auth);

    // A foreign id / missing id both fail the set-equality check.
    await expect(
      controller.reorderTicketTypes({ event_id: eventId, ordered_ids: [String(a.id), '999999999'] }, auth),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      controller.reorderTicketTypes({ event_id: eventId, ordered_ids: [String(a.id)] }, auth),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    // A different tenant cannot see or reorder these tickets (its ticket set is empty here).
    const seedB = await createTestSeed(db);
    const authB: IAuthKeyPayload = {
      tenant_id: seedB.tenantId,
      user_id: seedB.userId,
      name: 'Tenant B User',
      session_id: 'session-b',
    };
    try {
      await expect(
        controller.reorderTicketTypes({ event_id: eventId, ordered_ids: [String(a.id), String(b.id)] }, authB),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      // The original order is untouched after the rejected foreign attempt.
      const listed = await controller.getTicketTypesForEvent(eventId, auth);
      expect(listed.map((t) => String(t.id))).toEqual([String(a.id), String(b.id)]);
    } finally {
      await cleanTenant(db, seedB.tenantId);
    }
  });

  it('adds a person, registers them, checks them in, and cleans up on delete', async () => {
    const event = await controller.addEvent(eventPayload({ capacity: 1 }), auth);

    const personId = rand();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'Reggie',
        last_name: 'Strant',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    const registration = await controller.addRegistration({ event_id: String(event.id), person_id: personId }, auth);
    expect(registration?.status).toBe('registered');

    // Capacity is 1 and already full -> a second registration must fail
    const personId2 = rand();
    await db
      .insertInto('persons')
      .values({
        id: personId2,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'Second',
        last_name: 'Person',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await expect(
      controller.addRegistration({ event_id: String(event.id), person_id: personId2 }, auth),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    const checkedIn = await controller.checkIn(String(registration.id), auth);
    expect(checkedIn?.status).toBe('attended');

    const updatedReg = await controller.updateRegistration(String(registration.id), { notes: 'VIP guest' }, auth);
    expect(updatedReg?.notes).toBe('VIP guest');

    const registrations = await controller.getRegistrationsForEvent(String(event.id), auth);
    expect(registrations).toHaveLength(1);

    const deleted = await controller.deleteRegistration(String(registration.id), auth);
    expect(deleted).toBe(true);
  });

  it('rejects registration for a non-existent event', async () => {
    const personId = rand();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'Nobody',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    await expect(
      controller.addRegistration({ event_id: '999999999', person_id: personId }, auth),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reports history and stats for a person', async () => {
    const event = await controller.addEvent(eventPayload(), auth);
    const personId = rand();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'History',
        last_name: 'Person',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    const registration = await controller.addRegistration({ event_id: String(event.id), person_id: personId }, auth);
    await controller.checkIn(String(registration.id), auth);

    const history = await controller.getHistoryForPerson(personId, auth);
    expect(history).toHaveLength(1);

    const stats = await controller.getEventStats(personId, auth);
    expect(stats.events_count).toBe(1);
  });

  describe('rsvpPublic', () => {
    it.each([
      ['an address that is not an email', { email: 'x' }],
      ['an answer longer than 2,000 characters', { email: 'long@example.com', notes: 'n'.repeat(2001) }],
      ['an answer that is not text', { email: { $ne: '' } }],
    ])('refuses %s and saves nobody', async (_name, body) => {
      const event = await controller.addEvent(eventPayload({ is_published: true }), auth);
      const people = () =>
        db
          .selectFrom('persons')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .execute()
          .then((rows) => rows.length);
      const before = await people();

      await expect(
        controller.rsvpPublic(tenantId, event.slug, body, `bad-${rand()}-${Math.random()}`),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(await people()).toBe(before);
    });

    it('keeps a visitor’s notes on the registration and leaves the person’s own notes alone', async () => {
      const email = `notes-${rand()}@example.com`;
      const first = await controller.addEvent(eventPayload({ is_published: true }), auth);
      await controller.rsvpPublic(tenantId, first.slug, { email, notes: 'First' }, `notes-a-${rand()}`);
      const second = await controller.addEvent(
        eventPayload({ is_published: true, slug: `notes-second-${rand()}-${Date.now()}` }),
        auth,
      );
      await controller.rsvpPublic(tenantId, second.slug, { email, notes: 'Second' }, `notes-b-${rand()}`);

      const person = await db
        .selectFrom('persons')
        .select(['id', 'notes'])
        .where('tenant_id', '=', tenantId)
        .where('email', '=', email)
        .executeTakeFirstOrThrow();
      expect(person.notes).toBe('First');
      const registration = await db
        .selectFrom('event_registrations')
        .select('notes')
        .where('tenant_id', '=', tenantId)
        .where('event_id', '=', String(second.id))
        .executeTakeFirstOrThrow();
      expect(registration.notes).toBe('Second');
    });

    it('registers a new public RSVP for a published event', async () => {
      const event = await controller.addEvent(eventPayload({ is_published: true }), auth);
      const ip = `10.0.0.${rand().slice(-2)}`;

      const result = await controller.rsvpPublic(
        tenantId,
        event.slug,
        { email: `rsvp-${rand()}@example.com`, first_name: 'Rae', last_name: 'Svp' },
        ip,
      );

      expect(result).toEqual({ success: true });

      const personRow = await db
        .selectFrom('persons')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .where('first_name', '=', 'Rae')
        .executeTakeFirst();
      expect(personRow).toBeDefined();

      const regRow = await db
        .selectFrom('event_registrations')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .where('event_id', '=', event.id)
        .executeTakeFirst();
      expect(regRow).toBeDefined();
    });

    it('rejects RSVP for an unpublished/unknown slug', async () => {
      await controller.addEvent(eventPayload({ is_published: false }), auth);
      const ip = `10.0.1.${rand().slice(-2)}`;

      await expect(
        controller.rsvpPublic(tenantId, 'non-existent-slug', { email: 'x@example.com' }, ip),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('rejects an RSVP that is missing an email address', async () => {
      const event = await controller.addEvent(eventPayload({ is_published: true }), auth);
      const ip = `10.0.2.${rand().slice(-2)}`;

      await expect(controller.rsvpPublic(tenantId, event.slug, {}, ip)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    });

    it('silently succeeds when the honeypot field is filled', async () => {
      const event = await controller.addEvent(eventPayload({ is_published: true }), auth);
      const ip = `10.0.3.${rand().slice(-2)}`;

      const result = await controller.rsvpPublic(
        tenantId,
        event.slug,
        { email: 'bot@example.com', _hp: 'i-am-a-bot' },
        ip,
      );
      expect(result).toEqual({ success: true });

      const personRow = await db
        .selectFrom('persons')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .where('email', '=', 'bot@example.com')
        .executeTakeFirst();
      expect(personRow).toBeUndefined();
    });

    it('rejects duplicate RSVP registrations for the same person', async () => {
      const event = await controller.addEvent(eventPayload({ is_published: true }), auth);
      const ip = `10.0.4.${rand().slice(-2)}`;
      const email = `dup-${rand()}@example.com`;

      await controller.rsvpPublic(tenantId, event.slug, { email, first_name: 'Dup' }, ip);
      await expect(
        controller.rsvpPublic(tenantId, event.slug, { email, first_name: 'Dup' }, ip + '-b'),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    });

    it('rate-limits repeated RSVP attempts from the same IP', async () => {
      const event = await controller.addEvent(eventPayload({ is_published: true }), auth);
      const ip = `10.0.5.${rand()}`;

      for (let i = 0; i < 5; i++) {
        await controller
          .rsvpPublic(tenantId, event.slug, { email: `limit-${i}-${rand()}@example.com` }, ip)
          .catch(() => {
            /* capacity/other errors are fine, we only care about the 6th call */
          });
      }

      await expect(
        controller.rsvpPublic(tenantId, event.slug, { email: `limit-final-${rand()}@example.com` }, ip),
      ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    });
  });

  it('resolves the same event slug per tenant (no cross-tenant misrouting)', async () => {
    const seedB = await createTestSeed(db);
    const authB: IAuthKeyPayload = {
      tenant_id: seedB.tenantId,
      user_id: seedB.userId,
      name: 'Tenant B User',
      session_id: 'session-b',
    };
    try {
      const a = await controller.addEvent(eventPayload({ slug: 'summer-bbq', is_published: true }), auth);
      const b = await controller.addEvent(eventPayload({ slug: 'summer-bbq', is_published: true }), authB);

      const ra = await controller.getEventBySlug(tenantId, 'summer-bbq');
      const rb = await controller.getEventBySlug(seedB.tenantId, 'summer-bbq');
      expect(String(ra?.id)).toBe(String(a.id));
      expect(String(rb?.id)).toBe(String(b.id));
      expect(String(ra?.id)).not.toBe(String(rb?.id));
    } finally {
      await cleanTenant(db, seedB.tenantId);
    }
  });
});

describe('EventsController — event_registered automation trigger', () => {
  const controller = new EventsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let auth: IAuthKeyPayload;
  let triggerSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    userId = seed.userId;
    auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', session_id: 'test-session' };
    // Pin the workflow side shut: these tests assert WHEN the trigger fires and with what
    // event id, not what enrollment does with it.
    triggerSpy = vi.spyOn(WorkflowsController.prototype, 'triggerWorkflow').mockResolvedValue(undefined) as ReturnType<
      typeof vi.spyOn
    >;
  });

  afterEach(async () => {
    triggerSpy.mockRestore();
    await cleanTenant(db, tenantId);
  });

  function eventPayload(overrides: Record<string, unknown> = {}) {
    const now = Date.now();
    return {
      name: 'Trigger Fair',
      slug: `trigger-fair-${rand()}`,
      start_time: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
      end_time: new Date(now + 26 * 60 * 60 * 1000).toISOString(),
      is_published: true,
      ...overrides,
    };
  }

  it('a public RSVP from an EXISTING person fires event_registered with the event id', async () => {
    const event = await controller.addEvent(eventPayload(), auth);
    const email = `existing-${rand()}@example.com`;
    // First RSVP creates the person (fires contact_created + event_registered)…
    await controller.rsvpPublic(tenantId, event.slug, { email, first_name: 'Exi' }, `10.9.0.${rand().slice(-2)}`);
    triggerSpy.mockClear();

    // …then the same person registers for a SECOND event: no contact_created, but the
    // registration itself must still start automations — that is the whole point (§16).
    const second = await controller.addEvent(eventPayload({ slug: `trigger-fair-b-${rand()}` }), auth);
    await controller.rsvpPublic(tenantId, second.slug, { email }, `10.9.1.${rand().slice(-2)}`);

    const person = await db
      .selectFrom('persons')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(triggerSpy).toHaveBeenCalledWith(
      tenantId,
      String(person.id),
      'event_registered',
      String(second.id),
      expect.anything(),
    );
  });

  it('a public RSVP from a NEW person fires both contact_created and event_registered', async () => {
    const event = await controller.addEvent(eventPayload(), auth);
    const email = `newbie-${rand()}@example.com`;
    await controller.rsvpPublic(tenantId, event.slug, { email, first_name: 'New' }, `10.9.2.${rand().slice(-2)}`);

    const triggers = triggerSpy.mock.calls.map((c) => c[2]);
    expect(triggers).toContain('contact_created');
    expect(triggers).toContain('event_registered');
  });

  it('a staff-recorded registration fires event_registered for the chosen person', async () => {
    const event = await controller.addEvent(eventPayload(), auth);
    const personId = rand();
    const seedRow = await db
      .selectFrom('tenants')
      .select(['placeholder_household_id'])
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow();
    const campaign = await db
      .selectFrom('campaigns')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        campaign_id: String(campaign.id),
        household_id: String(seedRow.placeholder_household_id),
        first_name: 'Stafford',
        last_name: 'Added',
        email: `staff-${rand()}@example.com`,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    await controller.addRegistration({ event_id: String(event.id), person_id: personId }, auth);

    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(triggerSpy).toHaveBeenCalledWith(tenantId, personId, 'event_registered', String(event.id));

    // Marking the guest attended is announced once, and a correction is a new result.
    const [registration] = await db
      .selectFrom('event_registrations')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .execute();
    triggerSpy.mockClear();
    await controller.checkIn(String(registration.id), auth);
    await controller.updateRegistration(String(registration.id), { notes: 'Came early' }, auth);
    await controller.updateRegistration(String(registration.id), { status: 'no_show' }, auth);
    expect(triggerSpy.mock.calls.map((c) => [c[1], c[2], c[3], c[5]])).toEqual([
      [personId, 'event_attendance', 'attended', `attendance:${registration.id}:attended`],
      [personId, 'event_attendance', 'no_show', `attendance:${registration.id}:no_show`],
    ]);
  });
});
