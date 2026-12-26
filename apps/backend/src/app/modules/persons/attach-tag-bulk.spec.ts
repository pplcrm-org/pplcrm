import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { PersonsController } from './controller';
import { PersonsService } from './services/persons.service';
import { HouseholdsController } from '../households/controller';

/**
 * Bulk "Add tag" (grid selection): one INSERT … SELECT round trip instead of one attachTag
 * mutation per selected row. These tests pin the semantics that matter: already-tagged members
 * are not duplicated, ids outside the tenant are ignored, the returned count is the number of
 * NEWLY tagged records, and the households variant skips the placeholder household instead of
 * refusing the whole batch.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('bulk tag attach', () => {
  let tenantId: string;
  let otherTenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let personA: string;
  let personB: string;
  let foreignPersonId: string;

  const auth = () => ({ tenant_id: tenantId, user_id: userId, name: 'Bulk Tagger', session_id: 's' });

  beforeEach(async () => {
    tenantId = rand();
    otherTenantId = rand();
    userId = rand();
    campaignId = rand();
    householdId = rand();

    for (const [id, name] of [
      [tenantId, 'Bulk Tag Tenant'],
      [otherTenantId, 'Bulk Tag Other Tenant'],
    ] as const) {
      await db.insertInto('tenants').values({ id, name, subscription_plan: 'grassroots' }).execute();
    }
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `bulk-${userId}@example.com`,
        first_name: 'Bulk',
        last_name: 'Tagger',
        verified: true,
        role: 'user',
        password: 'not-a-real-hash',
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
        name: 'Office',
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

    const seedPerson = async (tenant: string, first: string): Promise<string> => {
      const row = await db
        .insertInto('persons')
        .values({
          tenant_id: tenant,
          ...(tenant === tenantId ? { campaign_id: campaignId, household_id: householdId } : {}),
          first_name: first,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };
    personA = await seedPerson(tenantId, 'Alpha');
    personB = await seedPerson(tenantId, 'Beta');
    // A person in ANOTHER tenant: passing their id must tag nothing.
    const foreignCampaign = rand();
    const foreignHousehold = rand();
    await db
      .insertInto('campaigns')
      .values({
        id: foreignCampaign,
        tenant_id: otherTenantId,
        admin_id: userId,
        name: 'Foreign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('households')
      .values({
        id: foreignHousehold,
        tenant_id: otherTenantId,
        campaign_id: foreignCampaign,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const foreign = await db
      .insertInto('persons')
      .values({
        tenant_id: otherTenantId,
        campaign_id: foreignCampaign,
        household_id: foreignHousehold,
        first_name: 'Foreign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    foreignPersonId = String(foreign.id);
  });

  afterEach(async () => {
    // BOTH tenants' campaigns reference the first tenant's user as admin (fk_admin_id), so all
    // campaign rows must go before any authusers row does.
    for (const tid of [tenantId, otherTenantId]) {
      await db.deleteFrom('background_jobs').where('tenant_id', '=', tid).execute();
      await db.deleteFrom('zapier_subscriptions').where('tenant_id', '=', tid).execute();
      await db.deleteFrom('workflows').where('tenant_id', '=', tid).execute();
      await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tid).execute();
      await db.deleteFrom('map_households_tags').where('tenant_id', '=', tid).execute();
      await db.deleteFrom('user_activity').where('tenant_id', '=', tid).execute();
      await db.deleteFrom('persons').where('tenant_id', '=', tid).execute();
      await db.deleteFrom('tags').where('tenant_id', '=', tid).execute();
      await db.deleteFrom('households').where('tenant_id', '=', tid).execute();
      await db.deleteFrom('campaigns').where('tenant_id', '=', tid).execute();
    }
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    for (const tid of [tenantId, otherTenantId]) {
      await db.deleteFrom('tenants').where('id', '=', tid).execute();
    }
  });

  it('tags every selected person once, skipping the already-tagged and foreign-tenant ids', async () => {
    const svc = new PersonsService();
    // personA is tagged up front; a second bulk attach must not duplicate the mapping.
    await svc.attachTag(personA, 'bulk-tag', 'tag', auth());

    const result = await svc.attachTagToMany([personA, personB, foreignPersonId], 'bulk-tag', 'tag', auth());

    expect(result.tagged).toBe(1); // only personB is new

    const mappings = await db
      .selectFrom('map_peoples_tags')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .select(['map_peoples_tags.person_id'])
      .where('map_peoples_tags.tenant_id', '=', tenantId)
      .where('tags.name', '=', 'bulk-tag')
      .execute();
    const taggedIds = mappings.map((m: { person_id: unknown }) => String(m.person_id)).sort();
    expect(taggedIds).toEqual([personA, personB].sort());

    // The foreign tenant gained nothing — not a mapping, not a tag.
    const foreignRows = await db
      .selectFrom('map_peoples_tags')
      .select('person_id')
      .where('tenant_id', '=', otherTenantId)
      .execute();
    expect(foreignRows).toHaveLength(0);
  });

  const jobs = async (type: string): Promise<Record<string, unknown>[]> => {
    const rows = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    return rows
      .map((r: { payload: Record<string, unknown> }) => r.payload)
      .filter((p: Record<string, unknown>) => p['type'] === type);
  };

  const subscribe = (event_type: string) =>
    db
      .insertInto('zapier_subscriptions')
      .values({ tenant_id: tenantId, event_type, webhook_url: 'https://hooks.zapier.com/spec' })
      .execute();

  it('queues the automations and the Zapier messages for the newly tagged people only', async () => {
    const svc = new PersonsService();
    await svc.attachTag(personA, 'bulk-tag', 'tag', auth());
    await db
      .insertInto('workflows')
      .values({
        tenant_id: tenantId,
        name: 'Welcome',
        trigger_type: 'tag_added',
        status: 'active',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await subscribe('person_tag_added');

    await svc.attachTagToMany([personA, personB, foreignPersonId], 'bulk-tag', 'tag', auth());

    const automationJobs = await jobs('trigger_tag_added');
    expect(automationJobs).toHaveLength(1);
    expect(automationJobs[0]?.['pairs']).toEqual([
      expect.objectContaining({ person_id: personB, tag_name: 'bulk-tag' }),
    ]);
    expect((await jobs('zapier_trigger')).map((j) => j['data'])).toEqual([
      { person_id: personB, tag_name: 'bulk-tag', tag_type: 'tag' },
    ]);
  });

  it('removes the tag from the selected people of this workspace who have it, and logs and announces only them', async () => {
    const svc = new PersonsService();
    await svc.attachTagToMany([personA, foreignPersonId], 'bulk-tag', 'tag', auth());
    // The other workspace has a tag of the same name on its own person.
    await svc.attachTag(foreignPersonId, 'bulk-tag', 'tag', { ...auth(), tenant_id: otherTenantId });
    await subscribe('person_tag_removed');

    const remove = () => svc.detachTagFromMany([personA, personB, foreignPersonId], 'Bulk-Tag', 'tag', auth());
    expect(await remove()).toEqual({ removed: 1 });
    expect(await remove()).toEqual({ removed: 0 });

    const left = await db
      .selectFrom('map_peoples_tags')
      .select('person_id')
      .where('tenant_id', 'in', [tenantId, otherTenantId])
      .execute();
    expect(left.map((m: { person_id: unknown }) => String(m.person_id))).toEqual([foreignPersonId]);
    expect((await jobs('zapier_trigger')).map((j) => (j['data'] as { person_id: string }).person_id)).toEqual([
      personA,
    ]);
    const log = await db
      .selectFrom('user_activity')
      .select(['quantity', 'metadata'])
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'persons')
      .execute();
    const removals = log.filter(
      (l: { metadata: Record<string, unknown> }) => l.metadata['action'] === 'bulk_detach_tag',
    );
    expect(removals.map((l: { quantity: unknown }) => Number(l.quantity))).toEqual([1]);
  });

  it('removes a tag from the selected households only', async () => {
    const other = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, campaign_id: campaignId, createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const controller = new HouseholdsController();
    await controller.attachTagToMany([householdId, String(other.id)], 'bulk-hh-tag', 'tag', auth());

    expect(await controller.detachTagFromMany([householdId], 'bulk-hh-tag', 'tag', auth())).toEqual({ removed: 1 });

    const left = await db
      .selectFrom('map_households_tags')
      .select('household_id')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(left.map((m: { household_id: unknown }) => String(m.household_id))).toEqual([String(other.id)]);
  });

  // Sweep records2-2: the second insert broke the table's primary key and answered with a server error.
  it('adding one tag to a person who already has it succeeds, once, with nothing announced or logged again', async () => {
    const svc = new PersonsService();
    await subscribe('person_tag_added');

    await svc.attachTag(personA, 'donor', 'tag', auth());
    await svc.attachTag(personA, 'donor', 'tag', auth());

    const mappings = await db
      .selectFrom('map_peoples_tags')
      .select('person_id')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(mappings).toHaveLength(1);
    expect(await jobs('zapier_trigger')).toHaveLength(1);
    const log = await db
      .selectFrom('user_activity')
      .select('metadata')
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'persons')
      .execute();
    expect(log).toHaveLength(1);
  });

  it('still refuses to tag a person who does not exist', async () => {
    await expect(new PersonsService().attachTag('1', 'donor', 'tag', auth())).rejects.toMatchObject({ code: '23503' });
  });

  // Sweep frontend2-4: without a name in the log, the activity feed had none to show.
  it('logs the name of the person who was tagged, untagged or kept in a merge', async () => {
    const svc = new PersonsService();
    await svc.attachTag(personA, 'donor', 'tag', auth());
    await svc.detachTag({ tenant_id: tenantId, person_id: personA, name: 'donor', user_id: userId });
    await svc.mergePersons({ target_id: personA, source_id: personB }, auth());

    const log = await db
      .selectFrom('user_activity')
      .select(['activity', 'metadata'])
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'persons')
      .orderBy('id')
      .execute();
    expect(
      log.map((l: { activity: string; metadata: Record<string, unknown> }) => [l.activity, l.metadata['entity_label']]),
    ).toEqual([
      ['update', 'Alpha'],
      ['update', 'Alpha'],
      ['merge', 'Alpha'],
    ]);
  });

  it('queues nothing when no automation and no Zap listens', async () => {
    await new PersonsService().attachTagToMany([personA, personB], 'bulk-tag', 'tag', auth());
    expect(await jobs('trigger_tag_added')).toEqual([]);
    expect(await jobs('zapier_trigger')).toEqual([]);
  });

  it('bulk delete writes one activity entry with the count, and one Zapier message per person', async () => {
    await subscribe('person_deleted');

    await new PersonsController().deleteMany(tenantId, [personA, personB, foreignPersonId], false, userId);

    const log = await db
      .selectFrom('user_activity')
      .select(['activity', 'quantity', 'user_id'])
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'persons')
      .execute();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ activity: 'delete', user_id: userId });
    expect(Number(log[0].quantity)).toBe(2);
    expect((await jobs('zapier_trigger')).map((j) => (j['data'] as { id: string }).id).sort()).toEqual(
      [personA, personB].sort(),
    );
  });

  it('households variant skips the placeholder household instead of refusing the batch', async () => {
    // Mark the seeded household as the tenant's placeholder.
    await db.updateTable('tenants').set({ placeholder_household_id: householdId }).where('id', '=', tenantId).execute();
    const realHousehold = await db
      .insertInto('households')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const realId = String(realHousehold.id);

    const controller = new HouseholdsController();
    const result = await controller.attachTagToMany([householdId, realId], 'bulk-hh-tag', 'tag', auth());

    expect(result.tagged).toBe(1);
    const mappings = await db
      .selectFrom('map_households_tags')
      .select('household_id')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(mappings.map((m: { household_id: unknown }) => String(m.household_id))).toEqual([realId]);

    // Unmark before afterEach deletes the household (FK on tenants.placeholder_household_id).
    await db.updateTable('tenants').set({ placeholder_household_id: null }).where('id', '=', tenantId).execute();
  });
});
