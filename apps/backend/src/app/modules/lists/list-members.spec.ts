import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChangeListMembersObj, MAX_SELECT_ALL_IDS } from '../../../../../../libs/common/src';
import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { runWithTenant } from '../../lib/tenant-context';
import {
  addList,
  addSubscriber,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../newsletters/test-utils/newsletter-workspace';
import type { NewsletterWorkspace } from '../newsletters/test-utils/newsletter-workspace';
import { ListsController } from './controller';
import { ListsRepo } from './repositories/lists.repo';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fixtures leave out columns with a database default
const db = BaseRepository.dbInstance as any;

describe('changing who is on a static list', () => {
  const lists = new ListsController();
  let w: NewsletterWorkspace;
  let other: NewsletterWorkspace;
  let auth: IAuthKeyPayload;
  let ann: string;
  let ben: string;
  let listId: string;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    other = await seedNewsletterWorkspace();
    auth = { tenant_id: w.tenantId, user_id: w.userId, name: 'Test', session_id: 's' };
    ann = await addSubscriber(w, 'ann');
    ben = await addSubscriber(w, 'ben');
    listId = await addList(w, 'Door knockers', [ann]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeNewsletterWorkspace(w);
    await removeNewsletterWorkspace(other);
  });

  const members = async (id = listId): Promise<string[]> => {
    const rows: { person_id: string }[] = await db
      .selectFrom('map_lists_persons')
      .select('person_id')
      .where('list_id', '=', id)
      .execute();
    return rows.map((row) => String(row.person_id)).sort();
  };
  const joinedJobs = async (): Promise<string[][]> => {
    const rows: { payload: { type: string; person_ids: string[] } }[] = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', w.tenantId)
      .execute();
    return rows.filter((row) => row.payload.type === 'trigger_list_joined').map((row) => row.payload.person_ids);
  };
  const activity = (): Promise<{ metadata: unknown; quantity: number }[]> =>
    db
      .selectFrom('user_activity')
      .select(['metadata', 'quantity'])
      .where('tenant_id', '=', w.tenantId)
      .where('entity', '=', 'lists')
      .where('entity_id', '=', listId)
      .execute();

  it('adds people, starts the joined-list automations for the new ones only, and logs it', async () => {
    const result = await lists.addMembers(auth, { list_id: listId, member_ids: [ann, ben, ben] });

    expect(result).toEqual({ added: 1, already: 1 });
    expect(await members()).toEqual([ann, ben].sort());
    expect(await joinedJobs()).toEqual([[ben]]);
    expect(await activity()).toEqual([
      expect.objectContaining({ metadata: expect.objectContaining({ action: 'add_members', count: 1 }) }),
    ]);
  });

  it('changes and starts nothing when everybody is on the list already', async () => {
    expect(await lists.addMembers(auth, { list_id: listId, member_ids: [ann] })).toEqual({ added: 0, already: 1 });
    expect(await members()).toEqual([ann]);
    expect(await joinedJobs()).toEqual([]);
    expect(await activity()).toEqual([]);
  });

  it('adds somebody once when two people add them at the same time', async () => {
    const results = await Promise.all([
      lists.addMembers(auth, { list_id: listId, member_ids: [ben] }),
      lists.addMembers(auth, { list_id: listId, member_ids: [ben] }),
    ]);
    expect(results.map((result) => result.added).sort()).toEqual([0, 1]);
    expect(await joinedJobs()).toEqual([[ben]]);
  });

  it('removes people from the list and keeps the people', async () => {
    expect(await lists.removeMembers(auth, { list_id: listId, member_ids: [ann, ben] })).toEqual({ removed: 1 });
    expect(await members()).toEqual([]);
    const people: { id: string }[] = await db
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .where('id', 'in', [ann, ben])
      .execute();
    expect(people).toHaveLength(2);
  });

  it('adds and removes households on a list of households', async () => {
    const households = await addList(w, 'Yard signs', [], 'households');
    const input = { list_id: households, member_ids: [w.householdId] };
    expect(await lists.addMembers(auth, input)).toEqual({ added: 1, already: 0 });
    expect(await lists.addMembers(auth, input)).toEqual({ added: 0, already: 1 });
    expect(await joinedJobs()).toEqual([]);
    expect(await lists.removeMembers(auth, input)).toEqual({ removed: 1 });
  });

  it('refuses a smart list, for both', async () => {
    await db.updateTable('lists').set({ is_dynamic: true }).where('id', '=', listId).execute();
    const input = { list_id: listId, member_ids: [ben] };
    await expect(lists.addMembers(auth, input)).rejects.toThrow(/smart list/);
    await expect(lists.removeMembers(auth, { list_id: listId, member_ids: [ann] })).rejects.toThrow(/smart list/);
    expect(await members()).toEqual([ann]);
  });

  it('refuses a list of another workspace, and leaves out a person of another workspace', async () => {
    const foreignPerson = await addSubscriber(other, 'zoe');
    const foreignList = await addList(other, 'Theirs', [foreignPerson]);

    await expect(lists.addMembers(auth, { list_id: foreignList, member_ids: [ben] })).rejects.toThrow(/no longer/);
    await expect(lists.removeMembers(auth, { list_id: foreignList, member_ids: [foreignPerson] })).rejects.toThrow(
      /no longer/,
    );
    expect(await members(foreignList)).toEqual([foreignPerson]);

    expect(await lists.addMembers(auth, { list_id: listId, member_ids: [foreignPerson] })).toEqual({
      added: 0,
      already: 0,
    });
    expect(await members()).toEqual([ann]);
  });

  it('refuses a list of another campaign to somebody limited to one campaign', async () => {
    const input = { list_id: listId, member_ids: [ben] };
    await expect(runWithTenant(w.tenantId, () => lists.addMembers(auth, input), w.otherCampaignId)).rejects.toThrow(
      /in your campaign/,
    );
    expect(await members()).toEqual([ann]);
  });

  describe('reading who is on a list', () => {
    let friends: string;
    let homes: string;

    beforeEach(async () => {
      friends = await addList(w, 'Friends', [ann, ben]);
      homes = await addList(w, 'Yard signs', [], 'households');
      await lists.addMembers(auth, { list_id: homes, member_ids: [w.householdId] });
      const theirs = await addList(other, 'Theirs', [], 'households');
      await lists.addMembers(other.auth, { list_id: theirs, member_ids: [other.householdId] });
    });

    const idsOf = (page: { rows: Record<string, unknown>[] }): string[] => page.rows.map((row) => String(row['id']));

    it('returns and counts the people of that list only', async () => {
      const page = await lists.getPersonsByListId(auth, listId);
      expect(page).toMatchObject({ count: 1, rows: [{ first_name: 'ann', email: 'ann@example.com' }] });
      const both = await lists.getPersonsByListId(auth, friends);
      expect(both.count).toBe(2);
      expect(idsOf(both).sort()).toEqual([ann, ben].sort());
      expect(await lists.getMemberCount(auth, listId)).toBe(1);
      expect(await lists.getMemberCount(auth, friends)).toBe(2);
    });

    it('returns and counts the households of that list only', async () => {
      const empty = await addList(w, 'Nobody yet', [], 'households');
      const page = await lists.getHouseholdsByListId(auth, homes);
      expect({ ids: idsOf(page), count: page.count }).toEqual({ ids: [w.householdId], count: 1 });
      expect(await lists.getHouseholdsByListId(auth, empty)).toEqual({ rows: [], count: 0 });
      expect(await lists.getMemberCount(auth, homes)).toBe(1);
      expect(await lists.getMemberCount(auth, empty)).toBe(0);
    });

    it('returns nobody to another workspace', async () => {
      expect(await lists.getPersonsByListId(other.auth, listId)).toEqual({ rows: [], count: 0 });
      expect(await lists.getHouseholdsByListId(other.auth, homes)).toEqual({ rows: [], count: 0 });
    });

    it('returns nobody to somebody limited to another campaign, and everybody to one of its own', async () => {
      const asMemberOf = <T>(campaignId: string, read: () => Promise<T>): Promise<T> =>
        runWithTenant(w.tenantId, read, campaignId);
      for (const read of [
        () => lists.getPersonsByListId(auth, listId),
        () => lists.getHouseholdsByListId(auth, homes),
      ]) {
        expect((await asMemberOf(w.otherCampaignId, read)).count).toBe(0);
        expect((await asMemberOf(w.campaignId, read)).count).toBe(1);
      }
    });
  });

  describe('creating a static list', () => {
    const householdsOn = async (id: string): Promise<string[]> => {
      const rows: { household_id: string }[] = await db
        .selectFrom('map_lists_households')
        .select('household_id')
        .where('list_id', '=', id)
        .execute();
      return rows.map((row) => String(row.household_id));
    };

    it('puts the selected households on it, and none of another workspace', async () => {
      const created = await lists.addList(
        { name: 'Selected', object: 'households', member_ids: [w.householdId, other.householdId] },
        auth,
      );
      expect(await householdsOn(String(created.id))).toEqual([w.householdId]);
    });

    it('says that the name is in use when somebody else takes it at the same moment', async () => {
      // Both requests looked before either list was stored.
      vi.spyOn(ListsRepo.prototype, 'findIdByName').mockResolvedValueOnce(undefined);
      await expect(
        lists.addList({ name: 'Door knockers', object: 'people', member_ids: [ben] }, auth),
      ).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/already exists/) });
      const stored: { id: string }[] = await db
        .selectFrom('lists')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('name', '=', 'Door knockers')
        .execute();
      expect(stored.map((row) => String(row.id))).toEqual([listId]);
    });
  });

  it('takes as many records as "Select all matching" holds, and not none', () => {
    const accepts = (count: number): boolean =>
      ChangeListMembersObj.safeParse({
        list_id: '1',
        member_ids: Array.from({ length: count }, (_, i) => String(i + 1)),
      }).success;
    expect(accepts(0)).toBe(false);
    expect(accepts(MAX_SELECT_ALL_IDS)).toBe(true);
    expect(accepts(MAX_SELECT_ALL_IDS + 1)).toBe(false);
  });
});
