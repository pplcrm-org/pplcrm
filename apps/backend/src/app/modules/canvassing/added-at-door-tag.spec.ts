import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CompanionOpType, IAuthKeyPayload } from '@common';

import { BaseRepository } from '../../lib/base.repo';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import {
  addPeople,
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { hashToken } from '../../lib/token-hash';
import { PersonsService } from '../persons/services/persons.service';
import { CanvassingController } from './controller';

/**
 * Tags are stored in lower case and looked up in lower case, so the tag a person added at the door gets
 * must be stored that way too. Otherwise nothing that looks a tag up by name finds it.
 */
describe('the tag "Added at door"', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const canvassing = new CanvassingController();
  const persons = new PersonsService();
  let w: AutomationWorkspace;
  let auth: IAuthKeyPayload;
  let turfId: string;
  let session: string;
  let opCount = 0;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    const by = { createdby_id: w.userId, updatedby_id: w.userId };
    const [volunteerId] = (await addPeople(w, 'Vera')) as [string];
    const volunteer = await db
      .insertInto('companion_volunteers')
      .values({ tenant_id: w.tenantId, person_id: volunteerId, status: 'approved', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    session = `session-${randomId()}`;
    await db
      .insertInto('companion_sessions')
      .values({
        tenant_id: w.tenantId,
        volunteer_id: volunteer.id,
        token_hash: hashToken(session),
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
      })
      .execute();
    turfId = randomId();
    await db
      .insertInto('turfs')
      .values({ id: turfId, tenant_id: w.tenantId, campaign_id: w.campaignId, name: 'Maple', status: 'active', ...by })
      .execute();
    await db
      .insertInto('turf_households')
      .values({ tenant_id: w.tenantId, turf_id: turfId, household_id: w.householdId, ...by })
      .execute();
    auth = {
      tenant_id: w.tenantId,
      user_id: w.userId,
      name: 'Sam Staff',
      session_id: 'sess',
      role: 'owner',
    };
    await canvassing.assignTurf(auth, { turf_id: turfId, team_id: null, volunteer_person_id: volunteerId });
  });

  afterEach(async () => {
    for (const table of [
      'map_peoples_tags',
      'tags',
      'companion_ops',
      'companion_sessions',
      'companion_volunteers',
      'turf_knocks',
      'canvass_shifts',
      'turf_assignments',
      'turf_households',
      'turfs',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeWorkspace(w);
  });

  const addDora = (household_id = w.householdId): CompanionOpType => ({
    op_id: `door-person-${w.tenantId}-${++opCount}`,
    type: 'person_create',
    payload: { household_id, name: 'Dora Door' },
  });
  const post = async (op: CompanionOpType) =>
    (await canvassing.postCompanionResultsBySession(session, turfId, [op])).acks[0];

  const tagsOf = async (personId: string): Promise<string[]> => {
    const rows = await db
      .selectFrom('map_peoples_tags')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .select('tags.name')
      .where('map_peoples_tags.tenant_id', '=', w.tenantId)
      .where('map_peoples_tags.person_id', '=', personId)
      .orderBy('tags.name')
      .execute();
    return rows.map((row: { name: string }) => row.name);
  };

  async function newcomer(): Promise<string> {
    const ack = await post(addDora());
    if (!ack?.person_id) throw new Error('The person was not added.');
    return String(ack.person_id);
  }

  async function newcomerFromStaff(): Promise<string> {
    const [personId] = (await addPeople(w, 'Sam')) as [string];
    return personId;
  }

  const detach = (person_id: string, name: string) =>
    persons.detachTag({ tenant_id: w.tenantId, person_id, name, type: 'tag', user_id: w.userId });

  it('leaves the door tag when another tag of the same person is removed', async () => {
    const dora = await newcomer();
    await persons.attachTag(dora, 'Neighbour', 'tag', auth);
    await detach(dora, 'neighbour');
    expect((await tagsOf(dora)).map((name) => name.toLowerCase())).toEqual(['added at door']);
  });

  it('can be removed from the person', async () => {
    const dora = await newcomer();
    await detach(dora, 'Added at door');
    expect(await tagsOf(dora)).toEqual([]);
  });

  it('goes on the tag the workspace already has', async () => {
    await persons.attachTag(await newcomerFromStaff(), 'Added at door', 'tag', auth);
    const dora = await newcomer();
    expect(await tagsOf(dora)).toEqual(['added at door']);
    const named = await db.selectFrom('tags').select('name').where('tenant_id', '=', w.tenantId).execute();
    expect(named).toEqual([{ name: 'added at door' }]);
  });

  it('is one tag, also when staff give it to somebody by hand', async () => {
    const dora = await newcomer();
    await persons.attachTag(dora, 'Added at door', 'tag', auth);
    expect(await tagsOf(dora)).toHaveLength(1);
  });
});
