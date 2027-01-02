import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

import eventsPublicRoute from './events-public.route';
import { BaseRepository } from '../../../lib/base.repo';
import { EventsController } from '../controller';
import { trackRequestScope } from '../../../lib/request-scope';

/**
 * Public (no sign-in) event routes, mounted at /api/event-pages in routes.ts:
 *   GET  /e/:slug     — JSON config for the public event page
 *   POST /rsvp/:slug  — registration
 * The tenant is resolved from `?t=<tenantSlug>` or the Host subdomain, never from the event.
 * The model has no "archived" state: an event is served only when is_published = true.
 *
 * Both limiters are keyed by client IP and kept in module-level memory, so each request injects a
 * unique remoteAddress (except the tests that exercise the limit itself).
 */

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.77.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

interface Seed {
  tenantId: string;
  tenantSlug: string;
  userId: string;
  campaignId: string;
  otherTenantId: string;
  otherTenantSlug: string;
  otherUserId: string;
}

async function createTenant(
  tag: string,
): Promise<{ tenantId: string; slug: string; userId: string; campaignId: string }> {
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
  return { tenantId, slug, userId, campaignId };
}

async function createSeed(): Promise<Seed> {
  const a = await createTenant('a');
  const b = await createTenant('b');
  return {
    tenantId: a.tenantId,
    tenantSlug: a.slug,
    userId: a.userId,
    campaignId: a.campaignId,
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
  await db.deleteFrom('event_registrations').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('event_ticket_types').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('events').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('events public route (/api/event-pages)', () => {
  let app: FastifyInstance;
  let seed: Seed;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(eventsPublicRoute, { prefix: '/api/event-pages' });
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

  async function addEvent(
    tenantId: string,
    userId: string,
    campaignId: string,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const row = await db
      .insertInto('events')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Town hall',
        description: 'Come and talk.',
        location_address: '1 Main St',
        start_time: new Date(Date.now() + 7 * DAY_MS),
        end_time: new Date(Date.now() + 7 * DAY_MS + 2 * 60 * 60 * 1000),
        contact_email: 'host@example.com',
        slug: 'town-hall',
        is_published: true,
        createdby_id: userId,
        updatedby_id: userId,
        ...overrides,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  const get = (slug: string, tenantSlug: string, ip = nextIp()) =>
    app.inject({ method: 'GET', url: `/api/event-pages/e/${slug}?t=${tenantSlug}`, remoteAddress: ip });

  const rsvp = (slug: string, tenantSlug: string, payload: Record<string, unknown>, ip = nextIp()) =>
    app.inject({
      method: 'POST',
      url: `/api/event-pages/rsvp/${slug}?t=${tenantSlug}`,
      remoteAddress: ip,
      headers: { 'content-type': 'application/json' },
      payload,
    });

  const registrations = (tenantId = seed.tenantId) =>
    db.selectFrom('event_registrations').selectAll().where('tenant_id', '=', tenantId).execute();
  const persons = (tenantId = seed.tenantId) =>
    db.selectFrom('persons').selectAll().where('tenant_id', '=', tenantId).execute();

  describe('GET /e/:slug', () => {
    it('returns 404 with a fixed message for an unknown slug (no internal detail)', async () => {
      const res = await get('no-such-event', seed.tenantSlug);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'We couldn’t find that event. It may have been deleted.' });
    });

    it('returns 404 for an unknown tenant and when no tenant is given', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      expect((await get('town-hall', `nope${rand()}`)).statusCode).toBe(404);
      const noTenant = await app.inject({
        method: 'GET',
        url: '/api/event-pages/e/town-hall',
        remoteAddress: nextIp(),
      });
      expect(noTenant.statusCode).toBe(404);
      expect(noTenant.json()).toEqual({ error: 'We couldn’t find that event. It may have been deleted.' });
    });

    it('does not serve an unpublished (draft or withdrawn) event', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId, { slug: 'draft-event', is_published: false });
      const res = await get('draft-event', seed.tenantSlug);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'We couldn’t find that event. It may have been deleted.' });
    });

    describe('with the word of a private preview link', () => {
      const events = new EventsController();
      const auth = () => ({ tenant_id: seed.tenantId, user_id: seed.userId }) as never;
      const preview = (slug: string, word: string, tenantSlug = seed.tenantSlug) =>
        app.inject({
          method: 'GET',
          url: `/api/event-pages/e/${slug}?t=${tenantSlug}&preview=${word}`,
          remoteAddress: nextIp(),
        });
      const draft = () =>
        addEvent(seed.tenantId, seed.userId, seed.campaignId, { slug: 'draft-event', is_published: false });

      it('shows the unpublished event, marked as a preview and never cached, without the word in it', async () => {
        const { preview_token: word } = await events.sharePreview(await draft(), auth());
        expect(word.length).toBeGreaterThanOrEqual(32);

        const res = await preview('draft-event', word);

        expect(res.statusCode).toBe(200);
        expect(res.json().preview).toBe(true);
        expect(res.json().event.name).toBe('Town hall');
        expect(res.body).not.toContain(word);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.headers['x-robots-tag']).toBe('noindex');
      });

      it('gives the same link when asked again, and takes no registration through it', async () => {
        const id = await draft();
        const { preview_token: word } = await events.sharePreview(id, auth());
        expect((await events.sharePreview(id, auth())).preview_token).toBe(word);

        const res = await app.inject({
          method: 'POST',
          url: `/api/event-pages/rsvp/draft-event?t=${seed.tenantSlug}&preview=${word}`,
          remoteAddress: nextIp(),
          headers: { 'content-type': 'application/json' },
          payload: { email: 'a@example.com' },
        });
        expect(res.statusCode).toBe(404);
        expect(await registrations()).toHaveLength(0);
      });

      it('shows nothing with a wrong word, in another workspace, or once the link is turned off', async () => {
        const id = await draft();
        const { preview_token: word } = await events.sharePreview(id, auth());

        expect((await preview('draft-event', 'x'.repeat(word.length))).statusCode).toBe(404);
        expect((await preview('draft-event', word, seed.otherTenantSlug)).statusCode).toBe(404);

        await events.stopPreview(id, auth());
        expect((await preview('draft-event', word)).statusCode).toBe(404);
      });

      it('is not marked as a preview once the event is published', async () => {
        const id = await draft();
        const { preview_token: word } = await events.sharePreview(id, auth());
        await db.updateTable('events').set({ is_published: true }).where('id', '=', id).execute();

        const res = await preview('draft-event', word);
        expect(res.statusCode).toBe(200);
        expect(res.json().preview).toBeUndefined();
      });

      it('is not made or turned off for an event of another workspace', async () => {
        const id = await draft();
        const elsewhere = { tenant_id: seed.otherTenantId, user_id: seed.userId } as never;
        await expect(events.sharePreview(id, elsewhere)).rejects.toThrow(/couldn’t find that event/);
        await expect(events.stopPreview(id, elsewhere)).rejects.toThrow(/couldn’t find that event/);
      });
    });

    // X1:FE-05: the page shows the times on the workspace's clock, like the emails.
    it('names the time zone of the workspace, and the default one when none is set', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      expect((await get('town-hall', seed.tenantSlug)).json().timeZone).toBe('America/Toronto');
      await db
        .insertInto('settings')
        .values({ tenant_id: seed.tenantId, key: 'organization.timezone', value: JSON.stringify('America/Vancouver') })
        .execute();
      expect((await get('town-hall', seed.tenantSlug)).json().timeZone).toBe('America/Vancouver');
    });

    it('returns only public fields for a published event', async () => {
      const eventId = await addEvent(seed.tenantId, seed.userId, seed.campaignId, { capacity: 10 });
      await db
        .insertInto('event_ticket_types')
        .values({
          tenant_id: seed.tenantId,
          event_id: eventId,
          name: 'General',
          price_cents: 0,
          capacity: 5,
          createdby_id: seed.userId,
          updatedby_id: seed.userId,
        })
        .execute();

      const res = await get('town-hall', seed.tenantSlug);
      expect(res.statusCode).toBe(200);
      const body = res.json();

      expect(Object.keys(body).sort()).toEqual([
        'currency',
        'event',
        'isFull',
        'isPast',
        'orgName',
        'remaining',
        'tickets',
        'timeZone',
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
          'location_address',
          'name',
          'start_time',
        ].sort(),
      );
      expect(body.event.name).toBe('Town hall');
      expect(body.remaining).toBe(10);
      expect(body.tickets).toHaveLength(1);
      expect(Object.keys(body.tickets[0]).sort()).toEqual(['capacity', 'description', 'name', 'price_cents']);

      // Internal fields checked as ABSENT: id, tenant_id, campaign_id, createdby_id, updatedby_id,
      // created_at, updated_at, slug, is_published, send_reminder, send_registration_confirmation,
      // (event); id, tenant_id, event_id, createdby_id, updatedby_id (ticket).
      const internal = [
        'id',
        'tenant_id',
        'campaign_id',
        'createdby_id',
        'updatedby_id',
        'created_at',
        'updated_at',
        'slug',
        'is_published',
        'send_reminder',
        'send_registration_confirmation',
      ];
      for (const key of internal) {
        expect(body.event, `event.${key}`).not.toHaveProperty(key);
        expect(body, `body.${key}`).not.toHaveProperty(key);
      }
      for (const key of ['id', 'tenant_id', 'event_id', 'createdby_id', 'updatedby_id', 'created_at']) {
        expect(body.tickets[0], `ticket.${key}`).not.toHaveProperty(key);
      }
      // The raw tenant / creator ids must not appear anywhere in the serialized response.
      expect(res.body).not.toContain(seed.tenantId);
      expect(res.body).not.toContain(seed.userId);
      expect(res.body).not.toContain(seed.campaignId);
    });

    it("sends the workspace's own currency for the ticket prices, and CAD until one is chosen", async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      expect((await get('town-hall', seed.tenantSlug)).json().currency).toBe('CAD');

      const setCurrency = (tenantId: string, code: string): Promise<unknown> =>
        db
          .insertInto('settings')
          .values({ tenant_id: tenantId, key: 'organization.currency', value: JSON.stringify(code) })
          .execute();
      await setCurrency(seed.tenantId, 'GBP');
      await setCurrency(seed.otherTenantId, 'EUR');
      expect((await get('town-hall', seed.tenantSlug)).json().currency).toBe('GBP');
    });

    it("does not serve tenant A's event when the request resolves tenant B", async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId, { name: 'A only', slug: 'a-only' });
      const res = await get('a-only', seed.otherTenantSlug);
      expect(res.statusCode).toBe(404);
    });

    it('serves each tenant its own event when two tenants use the same slug', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId, { name: 'Event of A' });
      const other = await db
        .selectFrom('campaigns')
        .select('id')
        .where('tenant_id', '=', seed.otherTenantId)
        .executeTakeFirstOrThrow();
      await addEvent(seed.otherTenantId, seed.otherUserId, String(other.id), { name: 'Event of B' });

      expect((await get('town-hall', seed.tenantSlug)).json().event.name).toBe('Event of A');
      expect((await get('town-hall', seed.otherTenantSlug)).json().event.name).toBe('Event of B');
    });

    it('resolves the tenant from the Host subdomain when no ?t= is given', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      const res = await app.inject({
        method: 'GET',
        url: '/api/event-pages/e/town-hall',
        headers: { host: `${seed.tenantSlug}.localhost` },
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().event.name).toBe('Town hall');
    });

    it('rate limit: 60 reads per IP per minute are served, the 61st is refused', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      const ip = nextIp();
      for (let i = 0; i < 60; i += 1) {
        const ok = await get('town-hall', seed.tenantSlug, ip);
        if (ok.statusCode !== 200) throw new Error(`request ${i + 1} refused with ${ok.statusCode}`);
      }
      const refused = await get('town-hall', seed.tenantSlug, ip);
      expect(refused.statusCode).toBe(429);
      expect(refused.json()).toEqual({ error: 'We couldn’t load this event. Try again in a few minutes.' });
      // a different client is unaffected
      expect((await get('town-hall', seed.tenantSlug, nextIp())).statusCode).toBe(200);
    });
  });

  describe('POST /rsvp/:slug', () => {
    it('a valid RSVP writes one registration and one person for the right tenant', async () => {
      const eventId = await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      const res = await rsvp('town-hall', seed.tenantSlug, {
        email: 'Guest@Example.com',
        first_name: 'Gus',
        last_name: 'Guest',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });

      const regs = await registrations();
      expect(regs).toHaveLength(1);
      expect(String(regs[0].event_id)).toBe(eventId);
      expect(regs[0].status).toBe('registered');
      const people = await persons();
      expect(people).toHaveLength(1);
      expect(String(regs[0].person_id)).toBe(String(people[0].id));
      expect(people[0].email).toBe('guest@example.com');
      // nothing leaked to the other tenant
      expect(await registrations(seed.otherTenantId)).toHaveLength(0);
      expect(await persons(seed.otherTenantId)).toHaveLength(0);
    });

    it('a missing email is refused with 400 and nothing is written', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      const res = await rsvp('town-hall', seed.tenantSlug, { first_name: 'No', last_name: 'Email' });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'Email address is required.' });
      expect(await registrations()).toHaveLength(0);
      expect(await persons()).toHaveLength(0);
    });

    it('a blank (whitespace) email is refused with 400 and nothing is written', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      const res = await rsvp('town-hall', seed.tenantSlug, { email: '   ' });
      expect(res.statusCode).toBe(400);
      expect(await registrations()).toHaveLength(0);
    });

    it('a body over the 1 MiB server limit is refused (413) and nothing is written', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      const res = await rsvp('town-hall', seed.tenantSlug, {
        email: 'big@example.com',
        notes: 'x'.repeat(1_100_000),
      });
      expect(res.statusCode).toBe(413);
      expect(await registrations()).toHaveLength(0);
      expect(await persons()).toHaveLength(0);
    });

    it('an unknown slug returns 404 and writes nothing', async () => {
      const res = await rsvp('no-such-event', seed.tenantSlug, { email: 'a@example.com' });
      expect(res.statusCode).toBe(404);
      expect(await persons()).toHaveLength(0);
    });

    it('an unpublished event cannot be registered for', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId, { slug: 'draft-event', is_published: false });
      const res = await rsvp('draft-event', seed.tenantSlug, { email: 'a@example.com' });
      expect(res.statusCode).toBe(404);
      expect(await registrations()).toHaveLength(0);
      expect(await persons()).toHaveLength(0);
    });

    it("tenant B's host cannot register for tenant A's event", async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId, { slug: 'a-only' });
      const res = await rsvp('a-only', seed.otherTenantSlug, { email: 'a@example.com' });
      expect(res.statusCode).toBe(404);
      expect(await registrations()).toHaveLength(0);
      expect(await registrations(seed.otherTenantId)).toHaveLength(0);
      expect(await persons(seed.otherTenantId)).toHaveLength(0);
    });

    it('an event that has ended refuses registration (400) and writes nothing', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId, {
        slug: 'past',
        start_time: new Date(Date.now() - 2 * DAY_MS),
        end_time: new Date(Date.now() - DAY_MS),
      });
      const res = await rsvp('past', seed.tenantSlug, { email: 'late@example.com' });
      expect(res.statusCode).toBe(400);
      expect(await registrations()).toHaveLength(0);
    });

    it('registering the same email twice gives one registration and a 400 the second time', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      expect((await rsvp('town-hall', seed.tenantSlug, { email: 'twice@example.com' })).statusCode).toBe(200);
      const second = await rsvp('town-hall', seed.tenantSlug, { email: 'twice@example.com' });
      expect(second.statusCode).toBe(400);
      expect(await registrations()).toHaveLength(1);
    });

    it('capacity boundary: registrations up to capacity are accepted, the next is refused', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId, { capacity: 2 });
      expect((await rsvp('town-hall', seed.tenantSlug, { email: 'one@example.com' })).statusCode).toBe(200);
      expect((await rsvp('town-hall', seed.tenantSlug, { email: 'two@example.com' })).statusCode).toBe(200);
      const over = await rsvp('town-hall', seed.tenantSlug, { email: 'three@example.com' });
      expect(over.statusCode).toBe(409);
      expect(over.json()).toEqual({ error: 'This event is at full capacity.' });
      expect(await registrations()).toHaveLength(2);
      // the refused person was not created (the whole transaction rolled back)
      expect((await persons()).map((p: any) => p.email).sort()).toEqual(['one@example.com', 'two@example.com']);
    });

    it('rate limit: 5 RSVPs per IP per minute are accepted, the 6th is refused with 429', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      const ip = nextIp();
      for (let i = 1; i <= 5; i += 1) {
        const ok = await rsvp('town-hall', seed.tenantSlug, { email: `rl${i}@example.com` }, ip);
        if (ok.statusCode !== 200) throw new Error(`RSVP ${i} refused with ${ok.statusCode}`);
      }
      const refused = await rsvp('town-hall', seed.tenantSlug, { email: 'rl6@example.com' }, ip);
      expect(refused.statusCode).toBe(429);
      expect(await registrations()).toHaveLength(5);
      // a different IP is unaffected
      expect((await rsvp('town-hall', seed.tenantSlug, { email: 'other-ip@example.com' })).statusCode).toBe(200);
    });

    it('a filled honeypot reports success but writes nothing', async () => {
      await addEvent(seed.tenantId, seed.userId, seed.campaignId);
      const res = await rsvp('town-hall', seed.tenantSlug, { email: 'bot@example.com', _hp: 'gotcha' });
      expect(res.statusCode).toBe(200);
      expect(await registrations()).toHaveLength(0);
      expect(await persons()).toHaveLength(0);
    });
  });

  describe('what a visitor is told when a request fails', () => {
    it('says the event could not be loaded, not that it does not exist, when the server fails', async () => {
      vi.spyOn(EventsController.prototype, 'getPublicEventConfig').mockRejectedValue(
        new Error('relation "events" is locked'),
      );
      const res = await get('town-hall', seed.tenantSlug);
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'We couldn’t load this event. Try again in a few minutes.' });
    });

    it('says a refused submission was not submitted, and an unknown result could not be confirmed', async () => {
      const submit = vi.spyOn(EventsController.prototype, 'rsvpPublic');
      submit.mockRejectedValueOnce(Object.assign(new Error('internal detail'), { statusCode: 422 }));
      const refused = await rsvp('town-hall', seed.tenantSlug, {});
      expect(refused.statusCode).toBe(422);
      expect(refused.json().error).toBe('Your registration wasn’t submitted. Check your answers and try again.');

      submit.mockRejectedValueOnce(new Error('internal detail'));
      const unknown = await rsvp('town-hall', seed.tenantSlug, {});
      expect(unknown.statusCode).toBe(500);
      expect(unknown.json().error).toBe(
        'We couldn’t confirm your registration. Check with the organizer before registering again.',
      );
    });
  });
});
