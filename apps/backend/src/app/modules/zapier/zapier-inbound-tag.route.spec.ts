import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';

// Only the key lookup and the rate limiter are replaced; tagging runs against the real database.
vi.mock('../../lib/rate-limiter', () => ({ checkRateLimit: vi.fn() }));
vi.mock('../../lib/validate-api-key', () => ({ lookupTenantByApiKey: vi.fn() }));

import { BaseRepository } from '../../lib/base.repo';
import { trackRequestScope } from '../../lib/request-scope';
import { bindRequestTenant } from '../../lib/tenant-context';
import { lookupTenantByApiKey } from '../../lib/validate-api-key';
import zapierInboundRoute from './zapier-inbound.route';

/** Sweep records2-2: a Zap adds the same tag on every purchase, so a repeat has to succeed. */
describe('POST /persons/tag for a person who already has the tag', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test access to the shared Kysely instance
  const db = (BaseRepository as any)._db;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();
  const email = `buyer-${userId}@example.com`;

  beforeAll(async () => {
    vi.mocked(lookupTenantByApiKey).mockImplementation(() => {
      bindRequestTenant(tenantId);
      return Promise.resolve(tenantId);
    });
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Zapier tag spec' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `owner-${userId}@example.com`,
        first_name: 'Olive',
        last_name: 'Owner',
        verified: true,
        role: 'owner',
        password: 'not-a-real-hash',
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...by, id: campaignId, admin_id: userId, name: 'Office' })
      .execute();
    await db
      .insertInto('households')
      .values({ ...by, id: householdId, campaign_id: campaignId })
      .execute();
    await db
      .insertInto('persons')
      .values({ ...by, campaign_id: campaignId, household_id: householdId, first_name: 'Bea', email })
      .execute();
  });

  afterAll(async () => {
    for (const table of [
      'background_jobs',
      'map_peoples_tags',
      'user_activity',
      'persons',
      'tags',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('answers 200 both times and keeps one copy of the tag', async () => {
    const app = Fastify();
    trackRequestScope(app);
    await app.register(zapierInboundRoute, { prefix: '/api/zapier' });
    const tag = () =>
      app.inject({
        method: 'POST',
        url: '/api/zapier/persons/tag',
        headers: { authorization: 'Bearer good-key' },
        payload: { email, tag_name: 'donor' },
      });

    const first = await tag();
    const second = await tag();
    await app.close();

    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    const rows = await db.selectFrom('map_peoples_tags').select('tag_id').where('tenant_id', '=', tenantId).execute();
    expect(rows).toHaveLength(1);
  });
});
