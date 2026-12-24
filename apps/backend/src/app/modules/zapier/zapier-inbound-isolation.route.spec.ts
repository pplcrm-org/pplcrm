import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { generateApiKey, getKeyPreview, hashApiKey } from '../../lib/api-key';
import { BaseRepository } from '../../lib/base.repo';
import { trackRequestScope } from '../../lib/request-scope';
import zapierInboundRoute from './zapier-inbound.route';

/**
 * What one workspace's API key can reach, with the real key lookup and the real database. Both
 * workspaces hold a person with the SAME email address, so a query that forgets the workspace finds
 * the wrong one.
 */

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const SHARED = 'dana@example.com';

interface Workspace {
  tenantId: string;
  key: string;
  personId: string;
  /** Known to this workspace only. */
  ownEmail: string;
}

async function workspace(): Promise<Workspace> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();
  const key = generateApiKey();
  const ownEmail = `only-${tenantId}@example.com`;
  const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: `Workspace ${tenantId}`, subscription_plan: 'movement' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      ...by,
      id: userId,
      email: `owner-${userId}@example.com`,
      password: 'x',
      first_name: 'Olive',
      last_name: 'Owner',
      role: 'owner',
      verified: true,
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
    .updateTable('tenants')
    .set({ admin_id: userId, createdby_id: userId, placeholder_household_id: householdId })
    .where('id', '=', tenantId)
    .execute();
  // Adding a person asks for the current campaign.
  await db
    .insertInto('settings')
    .values({ ...by, key: 'current_campaign', value: { id: Number(campaignId) } })
    .execute();
  const person = async (email: string): Promise<string> => {
    const id = rand();
    await db
      .insertInto('persons')
      .values({ ...by, id, campaign_id: campaignId, household_id: householdId, first_name: `Dana ${tenantId}`, email })
      .execute();
    return id;
  };
  const personId = await person(SHARED);
  await person(ownEmail);
  await db
    .insertInto('workspace_api_keys')
    .values({ tenant_id: tenantId, key_hash: hashApiKey(key), key_preview: getKeyPreview(key) })
    .execute();
  return { tenantId, key, personId, ownEmail };
}

async function remove(tenantId: string): Promise<void> {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  for (const table of [
    'background_jobs',
    'workspace_api_keys',
    'map_peoples_tags',
    'user_activity',
    'persons',
    'tags',
    'households',
    'settings',
    'campaigns',
    'authusers',
  ] as const)
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('what a workspace API key can reach', () => {
  let app: FastifyInstance;
  let ours: Workspace;
  let theirs: Workspace;

  beforeAll(async () => {
    app = Fastify();
    trackRequestScope(app);
    await app.register(zapierInboundRoute);
    await app.ready();
  });
  afterAll(() => app.close());
  beforeEach(async () => {
    ours = await workspace();
    theirs = await workspace();
  });
  afterEach(async () => {
    await remove(ours.tenantId);
    await remove(theirs.tenantId);
  });

  const ask = async (method: 'GET' | 'POST', url: string, key: string, payload?: object) => {
    const res = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${key}` } });
    return { status: res.statusCode, body: res.json(), text: res.body };
  };
  const tagsOf = async (w: Workspace): Promise<string[]> =>
    (
      await db
        .selectFrom('map_peoples_tags')
        .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
        .select('tags.name')
        .where('map_peoples_tags.tenant_id', '=', w.tenantId)
        .where('map_peoples_tags.person_id', '=', w.personId)
        .execute()
    ).map((row) => String(row.name));
  const firstName = async (w: Workspace): Promise<string | null | undefined> =>
    (
      await db
        .selectFrom('persons')
        .select('first_name')
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', w.personId)
        .executeTakeFirst()
    )?.first_name;

  it('search and recent answer with the people of its own workspace', async () => {
    const search = await ask('GET', `/persons/search?email=${SHARED}`, ours.key);
    expect(search.body.map((p: { id: unknown }) => String(p.id))).toEqual([ours.personId]);
    expect((await ask('GET', `/persons/search?email=${theirs.ownEmail}`, ours.key)).body).toEqual([]);
    const recent = await ask('GET', '/persons/recent', ours.key);
    expect(recent.body).toHaveLength(2);
    expect(recent.text).not.toContain(theirs.tenantId);
  });

  it('upsert changes the person of its own workspace', async () => {
    const res = await ask('POST', '/persons/upsert', ours.key, { email: SHARED, first_name: 'Renamed' });
    expect([res.status, res.body.action]).toEqual([200, 'updated']);
    expect([await firstName(ours), await firstName(theirs)]).toEqual(['Renamed', `Dana ${theirs.tenantId}`]);
  });

  // C5:FORMS-8: upsert answered with every column of the row, among them the workspace id.
  it.each([
    ['updated', 200, SHARED],
    ['created', 201, 'new-person@example.com'],
  ])('upsert answers a person it %s with the fields that search answers with', async (action, status, email) => {
    const res = await ask('POST', '/persons/upsert', ours.key, { email, first_name: 'Renamed' });
    expect([res.status, res.body.action]).toEqual([status, action]);
    const [found] = (await ask('GET', `/persons/search?email=${email}`, ours.key)).body;
    expect(found).toMatchObject({ email, first_name: 'Renamed' });
    expect(res.body.person).toEqual(found);
  });

  // D4:12: the oldest administrator acted for the API key even after their account was closed.
  it.each(['deleted_at', 'deactivated_at'] as const)(
    'does not act as an administrator with %s set',
    async (closedAt) => {
      const admins = db.selectFrom('authusers').select('id').where('tenant_id', '=', ours.tenantId);
      const closed = String((await admins.executeTakeFirstOrThrow()).id);
      await db
        .updateTable('authusers')
        .set({ [closedAt]: new Date() })
        .where('tenant_id', '=', ours.tenantId)
        .where('id', '=', closed)
        .execute();
      const change = (first_name: string) =>
        ask('POST', '/persons/upsert', ours.key, { email: ours.ownEmail, first_name });
      expect(await change('Refused')).toMatchObject({
        status: 500,
        body: { error: 'Tenant has no admin user configured' },
      });

      const active = String(BigInt(closed) + 1n);
      await db
        .insertInto('authusers')
        .values({
          id: active,
          tenant_id: ours.tenantId,
          email: `active-${active}@example.com`,
          password: 'x',
          first_name: 'Ada',
          last_name: 'Active',
          role: 'admin',
          verified: true,
          createdby_id: active,
          updatedby_id: active,
        })
        .execute();
      expect((await change('Accepted')).status).toBe(200);
      const person = await db
        .selectFrom('persons')
        .select(['first_name', 'updatedby_id'])
        .where('tenant_id', '=', ours.tenantId)
        .where('email', '=', ours.ownEmail)
        .executeTakeFirstOrThrow();
      expect([person.first_name, String(person.updatedby_id)]).toEqual(['Accepted', active]);
    },
  );

  it('tag and untag change the person of its own workspace', async () => {
    const payload = { email: ' Dana@Example.com '.trim(), tag_name: 'donor' };
    for (const w of [ours, theirs]) expect((await ask('POST', '/persons/tag', w.key, payload)).status).toBe(200);
    expect([await tagsOf(ours), await tagsOf(theirs)]).toEqual([['donor'], ['donor']]);

    const removed = await ask('POST', '/persons/untag', ours.key, payload);
    expect([removed.status, removed.body]).toEqual([200, { success: true }]);
    expect([await tagsOf(ours), await tagsOf(theirs)]).toEqual([[], ['donor']]);
  });

  it.each(['/persons/tag', '/persons/untag'])('%s refuses bad input and people it does not have', async (url) => {
    const tag = (payload: object) => ask('POST', url, ours.key, payload);
    expect((await tag({ email: 'not-an-email', tag_name: 'donor' })).status).toBe(400);
    expect(await tag({ email: SHARED, tag_name: ' ' })).toMatchObject({
      status: 400,
      body: { error: 'Tag name cannot be empty' },
    });
    expect((await tag({ email: SHARED, tag_name: 'x'.repeat(51) })).status).toBe(400);
    expect(await tag({ email: theirs.ownEmail, tag_name: 'donor' })).toMatchObject({
      status: 404,
      body: { error: 'No person found with that email' },
    });
    expect([await tagsOf(ours), await tagsOf(theirs)]).toEqual([[], []]);
  });

  it.each(['suspended', 'on the free plan', 'using a key that does not exist'])(
    'a workspace that is %s reaches nothing',
    async (kind) => {
      if (kind === 'suspended')
        await db.updateTable('tenants').set({ suspended_at: new Date() }).where('id', '=', ours.tenantId).execute();
      if (kind === 'on the free plan')
        await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', ours.tenantId).execute();
      const key = kind.startsWith('using') ? generateApiKey() : ours.key;
      const payload = { email: SHARED, tag_name: 'donor' };
      for (const [method, url] of [
        ['POST', '/persons/tag'],
        ['POST', '/persons/untag'],
        ['POST', '/persons/upsert'],
        ['GET', `/persons/search?email=${SHARED}`],
        ['GET', '/persons/recent'],
      ] as const)
        expect(await ask(method, url, key, method === 'POST' ? payload : undefined), url).toMatchObject({
          status: 401,
          body: { error: 'Invalid or missing API key' },
        });
      expect(await tagsOf(ours)).toEqual([]);
    },
  );
});
