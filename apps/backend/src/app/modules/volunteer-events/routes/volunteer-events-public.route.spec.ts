import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

import volunteerEventsPublicRoute from './volunteer-events-public.route';
import { BaseRepository } from '../../../lib/base.repo';
import { VolunteerEventsController } from '../controller';
import { trackRequestScope } from '../../../lib/request-scope';

/**
 * Public (no sign-in) volunteer-event routes, mounted at /api/events in routes.ts:
 *   GET  /org           — upcoming, non-private events for the tenant's listing page
 *   GET  /v/:slug       — JSON config for the sign-up page
 *   POST /signup/:slug  — volunteer sign-up
 * The tenant comes from `?t=<tenantSlug>` or the Host subdomain. This model has no draft or
 * archived state: is_private hides an event from the listing but not from its direct link, and a
 * finished event drops out of the listing.
 *
 * Limiters are keyed by client IP in module memory, so each request injects a unique remoteAddress
 * except in the tests that exercise a limit.
 */

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.78.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

interface Seed {
  tenantId: string;
  tenantSlug: string;
  userId: string;
  otherTenantId: string;
  otherTenantSlug: string;
  otherUserId: string;
}

async function createTenant(tag: string): Promise<{ tenantId: string; slug: string; userId: string }> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();
  const slug = `spec${tag}${tenantId}`;
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: `Spec ${tag}`, slug, subscription_plan: 'grassroots' })
    .execute();
  await db
    .insertInto('settings')
    .values({ tenant_id: tenantId, key: 'organization.name', value: JSON.stringify(`Org ${tag}`) })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `spec-${userId}@example.com`,
      password: 'password',
      first_name: 'Spec',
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
      name: 'Spec Campaign',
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
  return { tenantId, slug, userId };
}

async function createSeed(): Promise<Seed> {
  const a = await createTenant('a');
  const b = await createTenant('b');
  return {
    tenantId: a.tenantId,
    tenantSlug: a.slug,
    userId: a.userId,
    otherTenantId: b.tenantId,
    otherTenantSlug: b.slug,
    otherUserId: b.userId,
  };
}

async function cleanTenant(tenantId: string): Promise<void> {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('volunteer_shifts').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('volunteer_events').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tags').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('volunteer events public route (/api/events)', () => {
  let app: FastifyInstance;
  let seed: Seed;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(volunteerEventsPublicRoute, { prefix: '/api/events' });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    seed = await createSeed();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanTenant(seed.tenantId);
    await cleanTenant(seed.otherTenantId);
  });

  async function addEvent(tenantId: string, userId: string, overrides: Record<string, unknown> = {}): Promise<string> {
    const row = await db
      .insertInto('volunteer_events')
      .values({
        tenant_id: tenantId,
        name: 'Phone bank',
        description: 'Call voters.',
        location_address: '2 Side St',
        start_time: new Date(Date.now() + 7 * DAY_MS),
        end_time: new Date(Date.now() + 7 * DAY_MS + 2 * 60 * 60 * 1000),
        contact_email: 'lead@example.com',
        slug: 'phone-bank',
        is_private: false,
        createdby_id: userId,
        updatedby_id: userId,
        ...overrides,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  const getEvent = (slug: string, tenantSlug: string, ip = nextIp()) =>
    app.inject({ method: 'GET', url: `/api/events/v/${slug}?t=${tenantSlug}`, remoteAddress: ip });

  const getListing = (tenantSlug: string, ip = nextIp()) =>
    app.inject({ method: 'GET', url: `/api/events/org?t=${tenantSlug}`, remoteAddress: ip });

  const signup = (slug: string, tenantSlug: string, payload: Record<string, unknown>, ip = nextIp()) =>
    app.inject({
      method: 'POST',
      url: `/api/events/signup/${slug}?t=${tenantSlug}`,
      remoteAddress: ip,
      headers: { 'content-type': 'application/json' },
      payload,
    });

  const shifts = (tenantId = seed.tenantId) =>
    db.selectFrom('volunteer_shifts').selectAll().where('tenant_id', '=', tenantId).execute();
  const persons = (tenantId = seed.tenantId) =>
    db.selectFrom('persons').selectAll().where('tenant_id', '=', tenantId).execute();

  describe('GET /v/:slug', () => {
    it('returns 404 with a fixed message for an unknown slug (no internal detail)', async () => {
      const res = await getEvent('no-such-event', seed.tenantSlug);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'We couldn’t find that shift. It may have been deleted.' });
    });

    it('returns 404 for an unknown tenant and when no tenant is given', async () => {
      await addEvent(seed.tenantId, seed.userId);
      expect((await getEvent('phone-bank', `nope${rand()}`)).statusCode).toBe(404);
      const none = await app.inject({ method: 'GET', url: '/api/events/v/phone-bank', remoteAddress: nextIp() });
      expect(none.statusCode).toBe(404);
      expect(none.json()).toEqual({ error: 'We couldn’t find that shift. It may have been deleted.' });
    });

    // X1:FE-05: the pages show the times on the workspace's clock, like the emails.
    it('names the time zone of the workspace, and the default one when none is set, also in the listing', async () => {
      await addEvent(seed.tenantId, seed.userId);
      const zones = async () => [
        (await getEvent('phone-bank', seed.tenantSlug)).json().timeZone,
        (await getListing(seed.tenantSlug)).json().timeZone,
      ];
      expect(await zones()).toEqual(['America/Toronto', 'America/Toronto']);
      await db
        .insertInto('settings')
        .values({ tenant_id: seed.tenantId, key: 'organization.timezone', value: JSON.stringify('America/Vancouver') })
        .execute();
      expect(await zones()).toEqual(['America/Vancouver', 'America/Vancouver']);
    });

    it('returns only public fields for an event', async () => {
      const eventId = await addEvent(seed.tenantId, seed.userId, { capacity: 4 });
      const res = await getEvent('phone-bank', seed.tenantSlug);
      expect(res.statusCode).toBe(200);
      const body = res.json();

      expect(Object.keys(body).sort()).toEqual([
        'event',
        'isFull',
        'isPast',
        'orgName',
        'remaining',
        'timeZone',
        'volunteersCount',
      ]);
      expect(body.orgName).toBe('Org a');
      expect(Object.keys(body.event).sort()).toEqual(
        [
          'capacity',
          'contact_email',
          'contact_phone',
          'description',
          'end_time',
          'fields',
          'is_private',
          'location_address',
          'name',
          'start_time',
        ].sort(),
      );
      expect(body.remaining).toBe(4);
      expect(body.volunteersCount).toBe(0);

      // Internal fields checked as ABSENT: id, tenant_id, createdby_id, updatedby_id, created_at,
      // updated_at, slug, send_reminder, send_signup_confirmation, send_volunteer_alert,
      // volunteers_count (raw column).
      for (const key of [
        'id',
        'tenant_id',
        'createdby_id',
        'updatedby_id',
        'created_at',
        'updated_at',
        'slug',
        'send_reminder',
        'send_signup_confirmation',
        'send_volunteer_alert',
        'volunteers_count',
      ]) {
        expect(body.event, `event.${key}`).not.toHaveProperty(key);
        expect(body, `body.${key}`).not.toHaveProperty(key);
      }
      expect(res.body).not.toContain(seed.tenantId);
      expect(res.body).not.toContain(seed.userId);
      expect(res.body).not.toContain(`"${eventId}"`);
    });

    it("does not serve tenant A's event when the request resolves tenant B", async () => {
      await addEvent(seed.tenantId, seed.userId, { slug: 'a-only' });
      expect((await getEvent('a-only', seed.otherTenantSlug)).statusCode).toBe(404);
    });

    it('serves each tenant its own event when two tenants use the same slug', async () => {
      await addEvent(seed.tenantId, seed.userId, { name: 'Event of A' });
      await addEvent(seed.otherTenantId, seed.otherUserId, { name: 'Event of B' });
      expect((await getEvent('phone-bank', seed.tenantSlug)).json().event.name).toBe('Event of A');
      expect((await getEvent('phone-bank', seed.otherTenantSlug)).json().event.name).toBe('Event of B');
    });

    it('serves a private event by direct link and marks it private', async () => {
      await addEvent(seed.tenantId, seed.userId, { slug: 'secret', is_private: true });
      const res = await getEvent('secret', seed.tenantSlug);
      expect(res.statusCode).toBe(200);
      expect(res.json().event.is_private).toBe(true);
    });

    it('resolves the tenant from the Host subdomain when no ?t= is given', async () => {
      await addEvent(seed.tenantId, seed.userId);
      const res = await app.inject({
        method: 'GET',
        url: '/api/events/v/phone-bank',
        headers: { host: `${seed.tenantSlug}.localhost` },
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(200);
    });

    it('rate limit: 60 reads per IP per minute are served, the 61st is refused', async () => {
      await addEvent(seed.tenantId, seed.userId);
      const ip = nextIp();
      for (let i = 0; i < 60; i += 1) {
        const ok = await getEvent('phone-bank', seed.tenantSlug, ip);
        if (ok.statusCode !== 200) throw new Error(`request ${i + 1} refused with ${ok.statusCode}`);
      }
      const refused = await getEvent('phone-bank', seed.tenantSlug, ip);
      expect(refused.statusCode).toBe(429);
      expect(refused.json()).toEqual({ error: 'We couldn’t load this shift. Try again in a few minutes.' });
      expect((await getEvent('phone-bank', seed.tenantSlug, nextIp())).statusCode).toBe(200);
    });
  });

  describe('GET /org (listing)', () => {
    it('lists only upcoming, non-private events of the resolved tenant, with public fields only', async () => {
      await addEvent(seed.tenantId, seed.userId, { slug: 'open-one', name: 'Open one' });
      await addEvent(seed.tenantId, seed.userId, { slug: 'private-one', is_private: true });
      await addEvent(seed.tenantId, seed.userId, {
        slug: 'finished',
        start_time: new Date(Date.now() - 2 * DAY_MS),
        end_time: new Date(Date.now() - DAY_MS),
      });
      await addEvent(seed.otherTenantId, seed.otherUserId, { slug: 'b-event', name: 'B event' });

      const res = await getListing(seed.tenantSlug);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.events.map((e: any) => e.slug)).toEqual(['open-one']);
      expect(Object.keys(body.events[0]).sort()).toEqual(
        [
          'capacity',
          'description',
          'end_time',
          'isFull',
          'location_address',
          'name',
          'remaining',
          'slug',
          'start_time',
        ].sort(),
      );
      for (const key of ['id', 'tenant_id', 'createdby_id', 'updatedby_id', 'is_private', 'contact_email']) {
        expect(body.events[0], `listing.${key}`).not.toHaveProperty(key);
      }
      expect(res.body).not.toContain(seed.tenantId);
      expect(res.body).not.toContain(seed.userId);
    });

    it('returns 404 for an unknown tenant', async () => {
      const res = await getListing(`nope${rand()}`);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Organization not found.' });
    });
  });

  describe('POST /signup/:slug', () => {
    it('a valid sign-up writes one shift and one person for the right tenant', async () => {
      const eventId = await addEvent(seed.tenantId, seed.userId);
      const res = await signup('phone-bank', seed.tenantSlug, {
        email: 'Vol@Example.com',
        first_name: 'Val',
        last_name: 'Volunteer',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });

      const rows = await shifts();
      expect(rows).toHaveLength(1);
      expect(String(rows[0].event_id)).toBe(eventId);
      expect(rows[0].status).toBe('signed_up');
      const people = await persons();
      expect(people).toHaveLength(1);
      expect(String(rows[0].person_id)).toBe(String(people[0].id));
      expect(await shifts(seed.otherTenantId)).toHaveLength(0);
      expect(await persons(seed.otherTenantId)).toHaveLength(0);
    });

    it('a missing email is refused with 400 and nothing is written', async () => {
      await addEvent(seed.tenantId, seed.userId);
      const res = await signup('phone-bank', seed.tenantSlug, { first_name: 'No', last_name: 'Email' });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'Email address is required.' });
      expect(await shifts()).toHaveLength(0);
      expect(await persons()).toHaveLength(0);
    });

    it('a body over the 1 MiB server limit is refused (413) and nothing is written', async () => {
      await addEvent(seed.tenantId, seed.userId);
      const res = await signup('phone-bank', seed.tenantSlug, {
        email: 'big@example.com',
        notes: 'x'.repeat(1_100_000),
      });
      expect(res.statusCode).toBe(413);
      expect(await shifts()).toHaveLength(0);
      expect(await persons()).toHaveLength(0);
    });

    it('an unknown slug returns 404 and writes nothing', async () => {
      const res = await signup('no-such-event', seed.tenantSlug, { email: 'a@example.com' });
      expect(res.statusCode).toBe(404);
      expect(await persons()).toHaveLength(0);
    });

    it("tenant B's host cannot sign anyone up to tenant A's event", async () => {
      await addEvent(seed.tenantId, seed.userId, { slug: 'a-only' });
      const res = await signup('a-only', seed.otherTenantSlug, { email: 'a@example.com' });
      expect(res.statusCode).toBe(404);
      expect(await shifts()).toHaveLength(0);
      expect(await shifts(seed.otherTenantId)).toHaveLength(0);
      expect(await persons(seed.otherTenantId)).toHaveLength(0);
    });

    it('signing up the same email twice gives one shift and a 400 the second time', async () => {
      await addEvent(seed.tenantId, seed.userId);
      expect((await signup('phone-bank', seed.tenantSlug, { email: 'twice@example.com' })).statusCode).toBe(200);
      const second = await signup('phone-bank', seed.tenantSlug, { email: 'twice@example.com' });
      expect(second.statusCode).toBe(400);
      expect(await shifts()).toHaveLength(1);
    });

    it('capacity boundary: sign-ups up to capacity are accepted, the next is refused', async () => {
      await addEvent(seed.tenantId, seed.userId, { capacity: 2 });
      expect((await signup('phone-bank', seed.tenantSlug, { email: 'one@example.com' })).statusCode).toBe(200);
      expect((await signup('phone-bank', seed.tenantSlug, { email: 'two@example.com' })).statusCode).toBe(200);
      const over = await signup('phone-bank', seed.tenantSlug, { email: 'three@example.com' });
      expect(over.statusCode).toBe(400);
      expect(over.json()).toEqual({ error: 'This shift is full. No spots are left.' });
      expect(await shifts()).toHaveLength(2);
      expect((await persons()).map((p: any) => p.email).sort()).toEqual(['one@example.com', 'two@example.com']);
    });

    it('rate limit: 5 sign-ups per IP per minute are accepted, the 6th is refused with 429', async () => {
      await addEvent(seed.tenantId, seed.userId);
      const ip = nextIp();
      for (let i = 1; i <= 5; i += 1) {
        const ok = await signup('phone-bank', seed.tenantSlug, { email: `rl${i}@example.com` }, ip);
        if (ok.statusCode !== 200) throw new Error(`sign-up ${i} refused with ${ok.statusCode}`);
      }
      const refused = await signup('phone-bank', seed.tenantSlug, { email: 'rl6@example.com' }, ip);
      expect(refused.statusCode).toBe(429);
      expect(await shifts()).toHaveLength(5);
      expect((await signup('phone-bank', seed.tenantSlug, { email: 'other-ip@example.com' })).statusCode).toBe(200);
    });

    it('a filled honeypot reports success but writes nothing', async () => {
      await addEvent(seed.tenantId, seed.userId);
      const res = await signup('phone-bank', seed.tenantSlug, { email: 'bot@example.com', _hp: 'gotcha' });
      expect(res.statusCode).toBe(200);
      expect(await shifts()).toHaveLength(0);
      expect(await persons()).toHaveLength(0);
    });
  });

  describe('what a visitor is told when a request fails', () => {
    it('says the event could not be loaded, not that it does not exist, when the server fails', async () => {
      vi.spyOn(VolunteerEventsController.prototype, 'getPublicEventConfig').mockRejectedValue(
        new Error('relation "events" is locked'),
      );
      const res = await getEvent('phone-bank', seed.tenantSlug);
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'We couldn’t load this shift. Try again in a few minutes.' });
    });

    it('says a refused submission was not submitted, and an unknown result could not be confirmed', async () => {
      const submit = vi.spyOn(VolunteerEventsController.prototype, 'signupVolunteerPublic');
      submit.mockRejectedValueOnce(Object.assign(new Error('internal detail'), { statusCode: 422 }));
      const refused = await signup('phone-bank', seed.tenantSlug, {});
      expect(refused.statusCode).toBe(422);
      expect(refused.json().error).toBe('Your signup wasn’t submitted. Check your answers and try again.');

      submit.mockRejectedValueOnce(new Error('internal detail'));
      const unknown = await signup('phone-bank', seed.tenantSlug, {});
      expect(unknown.statusCode).toBe(500);
      expect(unknown.json().error).toBe(
        'We couldn’t confirm your signup. Check with the organizer before signing up again.',
      );
    });
  });
});
