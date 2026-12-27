import type { Readable } from 'stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleExportCsv } from '../jobs/handlers/export.handlers';
import { trpcRouter } from '../modules/trpc';
import { BaseRepository } from './base.repo';
import { TransactionalEmailService } from './mail/transactional-mail.service';
import { StorageService } from './storage.service';
import {
  addCaller,
  addCampaign,
  createCampaignWorkspace,
  deleteWorkspace,
  fillCampaign,
  type Caller,
  type CampaignRecords,
  type CampaignWorkspace,
} from './test-utils/campaign-workspace';
import { DB_TEST_LOCKS, useExclusiveDbLock } from './test-utils/exclusive-db-lock';

// A new list queues jobs.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

let w: CampaignWorkspace;
let editor: Caller;
let officeEditor: Caller;
let x: CampaignRecords;
let y: CampaignRecords;

const api = (caller: Caller) =>
  trpcRouter.createCaller({
    auth: { tenant_id: w.tenantId, user_id: caller.id, session_id: caller.session },
  } as any);

describe("another campaign's lists", () => {
  beforeAll(async () => {
    w = await createCampaignWorkspace();
    x = await fillCampaign(w, await addCampaign(w));
    y = await fillCampaign(w, await addCampaign(w));
    editor = await addCaller(w.tenantId, 'user', x.campaign);
    officeEditor = await addCaller(w.tenantId, 'user', null);
  }, 60_000);
  afterAll(() => deleteWorkspace(w.tenantId), 60_000);

  it('control: the list itself is closed to the Editor, and their own list filters', async () => {
    expect(await api(editor).lists.getMembersPersons(y.list)).toMatchObject({ count: 0 });
    expect(await api(editor).persons.getMatchingIds({ listId: x.list })).toMatchObject({ ids: [w.shared.person] });
    expect(await api(editor).households.getMatchingIds({ listId: x.householdList })).toMatchObject({
      ids: [w.shared.household],
    });
  });

  it('people cannot be filtered by it', async () => {
    const got = await api(editor)
      .persons.getMatchingIds({ listId: y.list })
      .catch(() => ({ ids: [] }));
    expect(got.ids).toEqual([]);
  });

  it('the people grid cannot be filtered by it', async () => {
    const got = await api(editor)
      .persons.getAllWithAddress({ listId: y.list })
      .catch(() => ({ rows: [] }));
    expect(got.rows).toEqual([]);
  });

  it('households cannot be filtered by it', async () => {
    const got = await api(editor)
      .households.getMatchingIds({ listId: y.householdList })
      .catch(() => ({ ids: [] }));
    expect(got.ids).toEqual([]);
  });

  it('the households grid cannot be filtered by it', async () => {
    const got = await api(editor)
      .households.getAllWithPeopleCount({ listId: y.householdList })
      .catch(() => ({ rows: [] }));
    expect(got.rows).toEqual([]);
  });

  it('the CSV export cannot be filtered by it', async () => {
    const got = await api(editor)
      .persons.exportCsv({ options: { listId: y.list } } as never)
      .catch(() => ({ status: 'refused' }));
    expect(JSON.stringify(got)).not.toContain('pat@example.com');
  });

  it('totals count only the lists and newsletters of their own campaign', async () => {
    expect(Number(await api(editor).newsletters.count())).toBe(2);
    expect(Number(await api(editor).lists.count())).toBe(2);
  });

  it('an Editor with no campaign of their own cannot filter by the list of an election', async () => {
    expect(await api(officeEditor).persons.getMatchingIds({ listId: x.list })).toMatchObject({ ids: [] });
    expect(await api(officeEditor).households.getMatchingIds({ listId: x.householdList })).toMatchObject({ ids: [] });
  });

  it('control: an Owner filters by the list of any campaign, and counts every campaign', async () => {
    for (const records of [x, y]) {
      expect(await api(w.admin).persons.getMatchingIds({ listId: records.list })).toMatchObject({
        ids: [w.shared.person],
      });
      expect(await api(w.admin).households.getMatchingIds({ listId: records.householdList })).toMatchObject({
        ids: [w.shared.household],
      });
    }
    const rows = await api(w.admin).persons.getAllWithAddress({ listId: y.list });
    expect(rows.rows.map((row) => String(row['id']))).toEqual([w.shared.person]);
    expect(Number(await api(w.admin).newsletters.count())).toBe(4);
    expect(Number(await api(w.admin).lists.count())).toBe(4);
  });

  describe('in the rules of a list', () => {
    const rules = (listId: string) => ({ object: 'people' as const, definition: { listId } });

    it('a new list cannot filter by it', async () => {
      for (const is_dynamic of [true, false]) {
        await expect(
          api(editor).lists.add({ name: `Copy ${is_dynamic}`, is_dynamic, ...rules(y.list) }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      expect(Number(await api(editor).lists.count())).toBe(2);
    });

    it('their own list cannot be changed to filter by it', async () => {
      await expect(
        api(editor).lists.update({ id: x.list, data: { definition: { listId: y.list } } }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('control: their own list can be filtered by, and an Owner filters by the list of any campaign', async () => {
      const own = await api(editor).lists.add({ name: 'Own copy', ...rules(x.list) });
      expect(await api(editor).lists.getMembersPersons(String(own.id))).toMatchObject({ count: 1 });
      const other = await api(w.admin).lists.add({ name: 'Other copy', campaign_id: x.campaign, ...rules(y.list) });
      expect(await api(w.admin).lists.getMembersPersons(String(other.id))).toMatchObject({ count: 1 });
      await api(w.admin).lists.deleteMany([String(own.id), String(other.id)]);
    });
  });

  describe('in an export that is made later', () => {
    const db = BaseRepository.dbInstance;
    let uploaded: string;

    beforeEach(() => {
      vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(
        async (_key: string, stream: Readable): Promise<void> => {
          for await (const chunk of stream) uploaded += String(chunk);
        },
      );
      vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
      vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    /** The ids in the file of an export that `caller` asked for, with the filter as it was stored. */
    async function exported(caller: Caller, table: 'persons' | 'households', listId: string): Promise<string[]> {
      const row = await db
        .insertInto('data_exports')
        .values({ tenant_id: w.tenantId, user_id: caller.id, entity: table, file_name: 'x.csv', status: 'pending' })
        .returning('id')
        .executeTakeFirstOrThrow();
      uploaded = '';
      await handleExportCsv(
        {
          type: 'export_csv',
          export_id: String(row.id),
          tenant_id: w.tenantId,
          user_id: caller.id,
          entity: table,
          table,
          options: { listId },
          columns: ['id'],
          file_name: 'x.csv',
        },
        db,
      );
      return uploaded.split('\n').slice(1).filter(Boolean);
    }

    it('people are not written for the list of another campaign', async () => {
      expect(await exported(editor, 'persons', y.list)).toEqual([]);
    });

    it('households are not written for the list of another campaign', async () => {
      expect(await exported(editor, 'households', y.householdList)).toEqual([]);
    });

    it('control: the list of their own campaign is written, and an Owner gets the list of any campaign', async () => {
      expect(await exported(editor, 'persons', x.list)).toEqual([w.shared.person]);
      expect(await exported(editor, 'households', x.householdList)).toEqual([w.shared.household]);
      expect(await exported(w.admin, 'persons', y.list)).toEqual([w.shared.person]);
      expect(await exported(w.admin, 'households', y.householdList)).toEqual([w.shared.household]);
    });
  });
});
