import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql, type Transaction } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../lib/base.repo';
import {
  addRecord,
  connectionsWaitingFor,
  removeMergeWorkspace,
  seedMergeWorkspace,
  type MergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { HouseholdsController } from '../households/controller';
import { PersonsService } from '../persons/services/persons.service';
import { TagsRepo } from './repositories/tags.repo';

const MAX_POLLS = 200;
const POLL_MS = 10;

/** Another request that adds a tag has written its rows and has not committed them yet. */
describe('a tag that another request is adding at the same moment', () => {
  const db = BaseRepository.dbInstance;
  let w: MergeWorkspace;
  let personId: string;
  let householdId: string;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    personId = await addRecord(w, 'persons');
    householdId = await addRecord(w, 'households');
  });

  afterEach(async () => {
    for (const table of ['map_peoples_tags', 'map_households_tags', 'tags'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeMergeWorkspace(w);
  });

  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  const addTag = async (name: string): Promise<string> => {
    const row = await db
      .insertInto('tags')
      .values({ name, type: 'tag', ...by() })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  /** Returns once another connection waits for a row that `trx` holds. */
  const waitUntilBlockedBy = async (trx: Transaction<Models>): Promise<void> => {
    const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
    for (let i = 0; (await connectionsWaitingFor(rows[0]?.pid ?? 0)) === 0; i++) {
      if (i === MAX_POLLS) throw new Error('nothing waited for the open transaction');
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  };

  /** Runs `action` while an open transaction has given the tag to the person and the household. */
  const whileTagIsBeingAdded = async <T>(tag_id: string, action: () => Promise<T>): Promise<T> => {
    let running: Promise<T> | undefined;
    await db.transaction().execute(async (trx: Transaction<Models>) => {
      await trx
        .insertInto('map_peoples_tags')
        .values({ person_id: personId, tag_id, ...by() })
        .execute();
      await trx
        .insertInto('map_households_tags')
        .values({ household_id: householdId, tag_id, ...by() })
        .execute();
      running = action();
      running.catch(() => undefined); // read below, after this transaction has ended
      await waitUntilBlockedBy(trx);
    });
    if (!running) throw new Error('the action did not start');
    return running;
  };

  const tagsOf = async (): Promise<{ person: string[]; household: string[] }> => {
    const people = await db
      .selectFrom('map_peoples_tags as m')
      .innerJoin('tags as t', 't.id', 'm.tag_id')
      .select('t.name')
      .where('m.tenant_id', '=', w.tenantId)
      .where('m.person_id', '=', personId)
      .execute();
    const households = await db
      .selectFrom('map_households_tags as m')
      .innerJoin('tags as t', 't.id', 'm.tag_id')
      .select('t.name')
      .where('m.tenant_id', '=', w.tenantId)
      .where('m.household_id', '=', householdId)
      .execute();
    return { person: people.map((r) => r.name), household: households.map((r) => r.name) };
  };

  it('does not stop a bulk tag of people, which counts only the people it tagged', async () => {
    const tag = await addTag('gala');
    const other = await addRecord(w, 'persons');
    const result = await whileTagIsBeingAdded(tag, () =>
      new PersonsService().attachTagToMany([personId, other], 'gala', 'tag', w.auth),
    );
    expect(result).toEqual({ tagged: 1 });
  });

  it('does not stop a bulk tag of households, which counts only the households it tagged', async () => {
    const tag = await addTag('gala');
    const other = await addRecord(w, 'households');
    const result = await whileTagIsBeingAdded(tag, () =>
      new HouseholdsController().attachTagToMany([householdId, other], 'gala', 'tag', w.auth),
    );
    expect(result).toEqual({ tagged: 1 });
  });

  it('is replaced by the kept tag when it is merged away', async () => {
    const [source_id, target_id] = [await addTag('old'), await addTag('new')];
    await whileTagIsBeingAdded(source_id, () =>
      new TagsRepo().mergeTags({ tenant_id: w.tenantId, source_id, target_id, user_id: w.userId }),
    );
    expect(await tagsOf()).toEqual({ person: ['new'], household: ['new'] });
  });

  it('is kept once when a tag the record already has is merged into it', async () => {
    const [source_id, target_id] = [await addTag('old'), await addTag('new')];
    await db
      .insertInto('map_peoples_tags')
      .values({ person_id: personId, tag_id: source_id, ...by() })
      .execute();
    await whileTagIsBeingAdded(target_id, () =>
      new TagsRepo().mergeTags({ tenant_id: w.tenantId, source_id, target_id, user_id: w.userId }),
    );
    expect(await tagsOf()).toEqual({ person: ['new'], household: ['new'] });
  });

  // An import locks its own row first and tags people after that. Merging and deleting a tag change that
  // row too, so they must not hold the tag while they wait for the row: the database would end one of the
  // two, and an import that is ended loses the rows of that part of the file.
  /** Runs `action` while an import that names the tag has locked its own row; then the import adds the tag. */
  const whileImportAdds = async (tag_id: string, action: () => Promise<unknown>): Promise<void> => {
    const importRow = await db
      .insertInto('data_imports')
      .values({
        ...by(),
        file_name: 'people.csv',
        source: 'persons',
        status: 'processing',
        row_count: 1,
        inserted_count: 0,
        error_count: 0,
        skipped_count: 0,
        households_created: 0,
        processed_at: new Date(),
        tag_id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    let running: Promise<unknown> | undefined;
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('data_imports')
        .set({ processed_row_offset: 1 })
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', importRow.id)
        .execute();
      running = action();
      running.catch(() => undefined); // read below, after this transaction has ended
      await waitUntilBlockedBy(trx);
      await trx
        .insertInto('map_peoples_tags')
        .values({ person_id: personId, tag_id, ...by() })
        .execute();
    });
    await running;
  };

  it('is replaced by the kept tag when the import that adds it is still running', async () => {
    const [source_id, target_id] = [await addTag('old'), await addTag('new')];
    await whileImportAdds(source_id, () =>
      new TagsRepo().mergeTags({ tenant_id: w.tenantId, source_id, target_id, user_id: w.userId }),
    );
    expect((await tagsOf()).person).toEqual(['new']);
  });

  it('is gone from the person when it is deleted while the import that adds it is still running', async () => {
    const tag = await addTag('old');
    await whileImportAdds(tag, () => new TagsRepo().deleteMany({ tenant_id: w.tenantId, ids: [tag] }));
    expect((await tagsOf()).person).toEqual([]);
    const left = await db.selectFrom('tags').select('id').where('tenant_id', '=', w.tenantId).execute();
    expect(left).toEqual([]);
  });
});
