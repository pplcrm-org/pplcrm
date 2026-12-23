/**
 * Regression for commit 14232470: `user_activity` keys history by a plain (entity, entity_id) text
 * pair with no foreign key, so merging two persons (or two households) left the duplicate's logged
 * activity pointing at an id that no longer existed. Both merges must re-point the rows onto the
 * surviving record, and only inside the merging tenant.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { PersonsRepo } from './persons.repo';

const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

interface Tenant {
  tenantId: string;
  userId: string;
  campaignId: string;
}

describe('merging re-points user_activity onto the surviving record', () => {
  const persons = new PersonsRepo();
  const households = new HouseholdRepo();
  const db = (BaseRepository as any)._db;
  const mine: Tenant = { tenantId: rand(), userId: rand(), campaignId: rand() };
  const other: Tenant = { tenantId: rand(), userId: rand(), campaignId: rand() };

  async function createTenant(t: Tenant): Promise<void> {
    await db.insertInto('tenants').values({ id: t.tenantId, name: 'Merge Activity Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: t.userId,
        tenant_id: t.tenantId,
        email: `merge-act-${t.userId}@example.com`,
        password: 'password',
        first_name: 'Merge',
        last_name: 'Activity',
        verified: true,
        createdby_id: t.userId,
        updatedby_id: t.userId,
      })
      .execute();
    await db
      .updateTable('tenants')
      .set({ admin_id: t.userId, createdby_id: t.userId })
      .where('id', '=', t.tenantId)
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        id: t.campaignId,
        tenant_id: t.tenantId,
        admin_id: t.userId,
        name: 'Merge Activity Campaign',
        createdby_id: t.userId,
        updatedby_id: t.userId,
      })
      .execute();
  }

  async function dropTenant(t: Tenant): Promise<void> {
    await db
      .updateTable('tenants')
      .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
      .where('id', '=', t.tenantId)
      .execute();
    for (const table of [
      'user_activity',
      'potential_duplicates',
      'persons',
      'households',
      'campaigns',
      'sessions',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', t.tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', t.tenantId).execute();
  }

  beforeAll(async () => {
    await createTenant(mine);
    await createTenant(other);
  });

  afterAll(async () => {
    await dropTenant(mine);
    await dropTenant(other);
  });

  async function addHousehold(): Promise<string> {
    const id = rand();
    await db
      .insertInto('households')
      .values({
        id,
        tenant_id: mine.tenantId,
        campaign_id: mine.campaignId,
        createdby_id: mine.userId,
        updatedby_id: mine.userId,
      })
      .execute();
    return id;
  }

  async function addPerson(householdId: string, firstName: string): Promise<string> {
    const row = await persons.add({
      row: {
        tenant_id: mine.tenantId,
        campaign_id: mine.campaignId,
        household_id: householdId,
        first_name: firstName,
        last_name: 'Duplicate',
        createdby_id: mine.userId,
        updatedby_id: mine.userId,
      },
    });
    return String(row.id);
  }

  async function addActivity(t: Tenant, entity: string, entityId: string, activity: string): Promise<string> {
    const row = await db
      .insertInto('user_activity')
      .values({
        tenant_id: t.tenantId,
        user_id: t.userId,
        activity,
        entity,
        entity_id: entityId,
        quantity: 1,
        createdby_id: t.userId,
        updatedby_id: t.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function entityIdOf(t: Tenant, activityRowId: string): Promise<string | null> {
    const row = await db
      .selectFrom('user_activity')
      .select('entity_id')
      .where('tenant_id', '=', t.tenantId)
      .where('id', '=', activityRowId)
      .executeTakeFirstOrThrow();
    return row.entity_id;
  }

  it('mergePersons moves the duplicate person’s activity to the survivor, in this tenant only', async () => {
    const hh = await addHousehold();
    const target = await addPerson(hh, 'Survivor');
    const source = await addPerson(hh, 'Duplicate');
    const sourceCall = await addActivity(mine, 'persons', source, 'call');
    const sourceNote = await addActivity(mine, 'persons', source, 'note');
    // S6:FIELD-3 — older entries carry the singular name, and the record's page shows both.
    const olderEntry = await addActivity(mine, 'person', source, 'note');
    const targetOwn = await addActivity(mine, 'persons', target, 'call');
    // Same entity + same id text, but another workspace's history: must not be touched.
    const otherTenant = await addActivity(other, 'persons', source, 'call');
    // Same id text under a different entity name: not a person's activity, must not be touched.
    const otherEntity = await addActivity(mine, 'households', source, 'note');

    await persons.mergePersons({
      tenant_id: mine.tenantId,
      target_id: target,
      source_id: source,
      user_id: mine.userId,
    });

    expect(await entityIdOf(mine, sourceCall)).toBe(target);
    expect(await entityIdOf(mine, sourceNote)).toBe(target);
    expect(await entityIdOf(mine, olderEntry)).toBe(target);
    expect(await entityIdOf(mine, targetOwn)).toBe(target);
    expect(await entityIdOf(other, otherTenant)).toBe(source);
    expect(await entityIdOf(mine, otherEntity)).toBe(source);
  });

  it('mergeHouseholds moves the duplicate household’s activity to the survivor, in this tenant only', async () => {
    const target = await addHousehold();
    const source = await addHousehold();
    const sourceVisit = await addActivity(mine, 'households', source, 'knock');
    const sourceNote = await addActivity(mine, 'households', source, 'note');
    // S6:FIELD-3 — older entries carry the singular name, and the record's page shows both.
    const olderEntry = await addActivity(mine, 'household', source, 'note');
    const targetOwn = await addActivity(mine, 'households', target, 'knock');
    const otherTenant = await addActivity(other, 'households', source, 'knock');
    const otherEntity = await addActivity(mine, 'persons', source, 'note');

    await households.mergeHouseholds({
      tenant_id: mine.tenantId,
      target_id: target,
      source_id: source,
      user_id: mine.userId,
    });

    expect(await entityIdOf(mine, sourceVisit)).toBe(target);
    expect(await entityIdOf(mine, sourceNote)).toBe(target);
    expect(await entityIdOf(mine, olderEntry)).toBe(target);
    expect(await entityIdOf(mine, targetOwn)).toBe(target);
    expect(await entityIdOf(other, otherTenant)).toBe(source);
    expect(await entityIdOf(mine, otherEntity)).toBe(source);
  });
});
