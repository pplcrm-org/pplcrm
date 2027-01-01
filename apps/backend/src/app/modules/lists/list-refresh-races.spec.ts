import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { getAllOptionsType } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import {
  addSubscriber,
  removeNewsletterWorkspace,
  seedNewsletterWorkspace,
} from '../newsletters/test-utils/newsletter-workspace';
import type { NewsletterWorkspace } from '../newsletters/test-utils/newsletter-workspace';
import { PersonsController } from '../persons/controller';
import { ListsController } from './controller';
import { ListsService } from './services/lists.service';

/**
 * A refresh reads who matches first and saves the members afterwards. These tests change something
 * between the two: the rules (D2:9, P6:GRID-2), a matching person, or the members themselves (P6:GRID-3).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fixtures leave out columns with a database default
const db = BaseRepository.dbInstance as any;

const firstNameIs = (value: string): getAllOptionsType => ({
  advancedFilterModel: { conjunction: 'AND', rules: [{ field: 'first_name', op: 'startsWith', value }] },
});

/** The membership scans of the controller. They are private; replacing one stops a refresh in the middle. */
interface Scans {
  scanMatchingPersonIds(tenantId: string, definition: getAllOptionsType): Promise<string[]>;
}

describe('a smart list that changes while it is refreshed', () => {
  let w: NewsletterWorkspace;
  let listId: string;
  let people: Record<string, string>;

  beforeEach(async () => {
    w = await seedNewsletterWorkspace();
    people = {
      old1: await addSubscriber(w, 'old1'),
      old2: await addSubscriber(w, 'old2'),
      new1: await addSubscriber(w, 'new1'),
    };
    const list = await db
      .insertInto('lists')
      .values({
        tenant_id: w.tenantId,
        campaign_id: w.campaignId,
        createdby_id: w.userId,
        updatedby_id: w.userId,
        name: 'Smart',
        object: 'people',
        is_dynamic: true,
        status: 'idle',
        definition: JSON.stringify(firstNameIs('old')),
        last_refreshed_at: new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    listId = String(list.id);
  });

  afterEach(async () => {
    await removeNewsletterWorkspace(w);
  });

  const names = (ids: string[]): string[] =>
    ids.map((id) => Object.keys(people).find((name) => people[name] === id) ?? id).sort();
  const members = async (id = listId): Promise<string[]> => {
    const rows: { person_id: string }[] = await db
      .selectFrom('map_lists_persons')
      .select('person_id')
      .where('tenant_id', '=', w.tenantId)
      .where('list_id', '=', id)
      .execute();
    return names(rows.map((row) => String(row.person_id)));
  };
  const status = async (): Promise<string> =>
    (await db.selectFrom('lists').select('status').where('id', '=', listId).executeTakeFirstOrThrow()).status;
  const changeRules = (value: string) =>
    db
      .updateTable('lists')
      .set({ definition: JSON.stringify(firstNameIs(value)) })
      .where('tenant_id', '=', w.tenantId)
      .where('id', '=', listId)
      .execute();
  const refresh = (controller = new ListsController()) =>
    controller.executeListRefresh(w.tenantId, listId, w.userId) as Promise<unknown>;

  /** A controller that does `between` after its first scan and before it saves the members. */
  function stopAfterScan(between: () => Promise<unknown>): ListsController {
    const controller = new ListsController();
    const scans = controller as unknown as Scans;
    const scan = scans.scanMatchingPersonIds.bind(controller);
    let isFirst = true;
    scans.scanMatchingPersonIds = async (tenantId, definition) => {
      const ids = await scan(tenantId, definition);
      if (isFirst) {
        isFirst = false;
        await between();
      }
      return ids;
    };
    return controller;
  }

  it('saves the members of the new rules when one refresh follows the change', async () => {
    await changeRules('new');
    await refresh();
    expect(await members()).toEqual(['new1']);
  });

  it('does not let an older refresh put back the members of the old rules', async () => {
    await refresh(
      stopAfterScan(async () => {
        await changeRules('new');
        await refresh();
        expect(await members()).toEqual(['new1']);
      }),
    );
    expect(await members()).toEqual(['new1']);
    expect(await status()).toBe('idle');
  });

  it('does not let an older refresh put back the members of an older scan of the same rules', async () => {
    await refresh(
      stopAfterScan(async () => {
        people['old3'] = await addSubscriber(w, 'old3');
        await refresh();
      }),
    );
    expect(await members()).toEqual(['old1', 'old2', 'old3']);
  });

  it('leaves out a person who is deleted between the scan and the save', async () => {
    const deleted = people['old2'] ?? '';
    await refresh(stopAfterScan(() => new PersonsController().deleteMany(w.tenantId, [deleted], true, w.userId)));
    expect(await members()).toEqual(['old1']);
    expect(await status()).toBe('idle');
  });

  it('lets two refreshes save at the same time', async () => {
    let waiting = 0;
    let open: () => void = () => undefined;
    const bothScanned = new Promise<void>((resolve) => (open = resolve));
    const together = () => {
      waiting += 1;
      if (waiting === 2) open();
      return bothScanned;
    };
    const results = await Promise.allSettled([refresh(stopAfterScan(together)), refresh(stopAfterScan(together))]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await members()).toEqual(['old1', 'old2']);
  });

  it('stops without an error when the list is deleted, or made static, between the scan and the save', async () => {
    const makeStatic = () =>
      db.updateTable('lists').set({ is_dynamic: false }).where('id', '=', listId).execute() as Promise<unknown>;
    await refresh(stopAfterScan(makeStatic));
    expect(await members()).toEqual([]);

    await db.updateTable('lists').set({ is_dynamic: true }).where('id', '=', listId).execute();
    await refresh(stopAfterScan(() => new ListsController().delete(w.tenantId, listId)));
    const left = await db.selectFrom('lists').select('id').where('tenant_id', '=', w.tenantId).execute();
    expect(left).toEqual([]);
  });

  it('creates a static list without a person who is deleted during the scan', async () => {
    const service = new ListsService();
    const scan = service.scanMatchingPersonIds.bind(service);
    service.scanMatchingPersonIds = async (tenantId, definition) => {
      const ids = await scan(tenantId, definition);
      await new PersonsController().deleteMany(w.tenantId, [people['old2'] ?? ''], true, w.userId);
      return ids;
    };
    const list = await service.addList(
      { name: 'Snapshot', object: 'people', is_dynamic: false, definition: firstNameIs('old') },
      w.auth,
    );
    const created = String((list as { id: unknown }).id);
    expect(await members(created)).toEqual(['old1']);
    const jobs = await sql<{ ids: string[] }>`
      select payload -> 'person_ids' as ids from background_jobs
      where tenant_id = ${w.tenantId} and payload ->> 'type' = 'trigger_list_joined'`.execute(db);
    expect(jobs.rows.map((row) => names(row.ids))).toEqual([['old1']]);
  });
});
