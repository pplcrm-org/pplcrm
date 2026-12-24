import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { PersonsService } from './persons.service';

const mocks = vi.hoisted(() => ({ queueZapierTrigger: vi.fn(() => Promise.resolve()) }));
vi.mock('../../zapier/zapier.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../zapier/zapier.service')>()),
  queueZapierTrigger: mocks.queueZapierTrigger,
}));

const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

// Sweep finding mail-jobs-12: a Zap that starts on "tag removed" and removes the same tag started
// itself without end, because removing an absent tag was announced as well.
describe('removing a tag from a person', () => {
  const db = (BaseRepository as any)._db;
  const service = new PersonsService();
  const tenantId = rand();
  const userId = rand();
  const audit = { createdby_id: userId, updatedby_id: userId };
  let personId: string;
  let tagId: string;

  beforeAll(async () => {
    const campaignId = rand();
    const householdId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Detach tag' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `detach-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...audit,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...audit })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...audit })
      .execute();
    const person = await db
      .insertInto('persons')
      .values({ tenant_id: tenantId, campaign_id: campaignId, household_id: householdId, first_name: 'Ada', ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    personId = String(person.id);
    const tag = await db
      .insertInto('tags')
      .values({ tenant_id: tenantId, name: 'donor', ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    tagId = String(tag.id);
  });

  afterAll(async () => {
    for (const table of [
      'user_activity',
      'map_teams_persons',
      'teams',
      'map_peoples_tags',
      'tags',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  beforeEach(() => mocks.queueZapierTrigger.mockClear());

  const remove = (name: string) =>
    service.detachTag({ tenant_id: tenantId, person_id: personId, name, type: 'tag', user_id: userId });

  const removalsLogged = async (): Promise<number> => {
    const rows: { metadata: { action?: string } | null }[] = await db
      .selectFrom('user_activity')
      .select('metadata')
      .where('tenant_id', '=', tenantId)
      .execute();
    return rows.filter((r) => r.metadata?.action === 'detach_tag').length;
  };

  it('announces and logs nothing when the person does not have the tag or the tag does not exist', async () => {
    await remove('donor');
    await remove('no-such-tag');

    expect(mocks.queueZapierTrigger).not.toHaveBeenCalled();
    expect(await removalsLogged()).toBe(0);
  });

  it('announces and logs a removal once, however often it is asked for', async () => {
    await db
      .insertInto('map_peoples_tags')
      .values({ tenant_id: tenantId, person_id: personId, tag_id: tagId, ...audit })
      .execute();

    await remove('donor');
    await remove('donor');

    expect(mocks.queueZapierTrigger).toHaveBeenCalledTimes(1);
    expect(mocks.queueZapierTrigger).toHaveBeenCalledWith(
      expect.anything(),
      tenantId,
      'person_tag_removed',
      expect.anything(),
    );
    expect(await removalsLogged()).toBe(1);
  });

  // Volunteer status decides who can be in a team. A public shift sign-up still adds the tag "volunteer".
  it.each([
    ['the tag "volunteer"', 'tag', true],
    ['a tag "volunteer" the person does not have', 'tag', false],
    ['an issue called "volunteer"', 'issue', true],
  ] as const)('keeps the teams of the person when the request removes %s', async (_what, type, hasIt) => {
    const team = await db
      .insertInto('teams')
      .values({ tenant_id: tenantId, name: `Door team ${rand()}`, team_captain_id: personId, ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('map_teams_persons')
      .values({ tenant_id: tenantId, team_id: team.id, person_id: personId, ...audit })
      .execute();
    if (hasIt) {
      await service.attachTag(personId, 'volunteer', type, {
        tenant_id: tenantId,
        user_id: userId,
        name: 'Test User',
        session_id: 'detach-spec',
      });
    }

    await service.detachTag({ tenant_id: tenantId, person_id: personId, name: 'volunteer', type, user_id: userId });

    const members = await db
      .selectFrom('map_teams_persons')
      .select('person_id')
      .where('tenant_id', '=', tenantId)
      .where('team_id', '=', team.id)
      .execute();
    const { team_captain_id } = await db
      .selectFrom('teams')
      .select('team_captain_id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', team.id)
      .executeTakeFirstOrThrow();
    expect({ members: members.length, captain: String(team_captain_id) }).toEqual({ members: 1, captain: personId });
  });
});
