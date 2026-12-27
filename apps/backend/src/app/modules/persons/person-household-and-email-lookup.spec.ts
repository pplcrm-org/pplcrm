import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { PersonsService } from './services/persons.service';

// Untyped on purpose: the fixtures leave out columns with a database default.
const db = BaseRepository.dbInstance as any;

describe('a person and the records of their workspace', () => {
  const persons = new PersonsService();
  let w: MergeWorkspace;
  let other: MergeWorkspace;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    other = await seedMergeWorkspace();
  });

  afterEach(async () => {
    await removeMergeWorkspace(w);
    await removeMergeWorkspace(other);
  });

  const householdOf = async (id: string): Promise<string> => {
    const row = await db.selectFrom('persons').select('household_id').where('id', '=', id).executeTakeFirstOrThrow();
    return String(row.household_id);
  };

  it('taking somebody out of their household moves them, and nobody else, to the people without an address', async () => {
    const home = await addRecord(w, 'households', { street_num: '1', street1: 'Main St' });
    const leaves = await addRecord(w, 'persons', { household_id: home });
    const stays = await addRecord(w, 'persons', { household_id: home });

    const result = await persons.removeHousehold(leaves, w.auth);

    expect(String(result.household_id)).toBe(w.placeholderId);
    expect(await householdOf(leaves)).toBe(w.placeholderId);
    expect(await householdOf(stays)).toBe(home);
    const households = await db.selectFrom('households').select('id').where('tenant_id', '=', w.tenantId).execute();
    expect(households.map((row: { id: unknown }) => String(row.id)).sort()).toEqual([w.placeholderId, home].sort());
  });

  // The import page shows these as "people you already have" before anything is stored.
  it('finds the people that an import would match by email, in any capitals, in this workspace only', async () => {
    const ann = await addRecord(w, 'persons', { first_name: 'Ann', last_name: 'Lee', email: 'ann@example.com' });
    await addRecord(w, 'persons', { email: 'not-asked@example.com' });
    await addRecord(other, 'persons', { email: 'zoe@example.com' });

    const emails = [' ANN@Example.com ', 'zoe@example.com', 'new@example.com', ''];
    expect(await persons.checkDuplicateEmails(w.auth, emails)).toEqual([
      { email: 'ann@example.com', person_id: ann, name: 'Ann Lee', slug: null },
    ]);
    expect(await persons.checkDuplicateEmails(w.auth, ['', ' '])).toEqual([]);
  });

  it('refuses a company or a household of another workspace, for a new person and for one on file', async () => {
    const person = await addRecord(w, 'persons');
    const own = await addRecord(w, 'companies');
    const foreign = {
      company_id: await addRecord(other, 'companies'),
      household_id: await addRecord(other, 'households'),
    };
    for (const [field, id] of Object.entries(foreign)) {
      const values = { first_name: 'Eve', [field]: id };
      await expect(persons.addPerson(values, w.auth)).rejects.toThrow(/does not belong to this workspace/);
      await expect(persons.updatePerson(person, values, w.auth)).rejects.toThrow(/does not belong to this workspace/);
    }
    expect(await db.selectFrom('persons').select('id').where('tenant_id', '=', w.tenantId).execute()).toHaveLength(1);

    await persons.updatePerson(person, { first_name: 'Eve', company_id: own }, w.auth);
    const saved = await db.selectFrom('persons').select('company_id').where('id', '=', person).executeTakeFirst();
    expect(String(saved.company_id)).toBe(own);
  });
});
