import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addRecord,
  connectionsWaitingFor,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { CompaniesController } from '../companies/controller';
import { HouseholdsController } from '../households/controller';
import { PersonsService } from '../persons/services/persons.service';

/**
 * What a merge must do for all three record types: refuse to merge a record into itself, and not lose
 * a change made to either record while the merge runs.
 */
const db = BaseRepository.dbInstance as any;
type RecordTable = 'companies' | 'households' | 'persons';

describe('merging two records', () => {
  let w: MergeWorkspace;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeMergeWorkspace(w);
  });

  const MERGE: Record<RecordTable, (target: string, source: string) => Promise<unknown>> = {
    companies: (target, source) => new CompaniesController().mergeCompanies(target, source, w.auth),
    households: (target, source) => new HouseholdsController().mergeHouseholds(target, source, w.auth),
    persons: (target_id, source_id) => new PersonsService().mergePersons({ target_id, source_id }, w.auth),
  };

  const idsOf = async (table: RecordTable): Promise<string[]> => {
    const rows = await db.selectFrom(table).select('id').where('tenant_id', '=', w.tenantId).orderBy('id').execute();
    return rows.map((row: { id: unknown }) => String(row.id)).filter((id: string) => id !== w.placeholderId);
  };

  const outcome = (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => 'done',
      () => 'refused',
    );

  /** Runs `during` in the merge's own transaction, right before it deletes the record `id`. */
  function beforeDeleting(ids: readonly string[], during: (trx: any) => Promise<unknown>): void {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = BaseRepository.prototype.delete;
    vi.spyOn(BaseRepository.prototype, 'delete').mockImplementation(async function (this: any, input: any, trx: any) {
      if (ids.includes(String(input.id))) await during(trx);
      return original.call(this, input, trx);
    } as any);
  }

  /**
   * Merges `source` into `target` and starts `write` on another connection just before the source is
   * deleted. The merge continues once the write is finished or is waiting for the merge.
   */
  async function mergeWhile(table: RecordTable, target: string, source: string, write: () => Promise<unknown>) {
    let written: Promise<string> = Promise.resolve('not started');
    beforeDeleting([source], async (trx) => {
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      let finished = false;
      written = outcome(write()).finally(() => (finished = true));
      await vi.waitFor(
        async () => expect(finished || (await connectionsWaitingFor(rows[0]?.pid ?? 0)) > 0).toBe(true),
        { timeout: 5000, interval: 25 },
      );
    });
    await MERGE[table](target, source);
    return written;
  }

  // D5:6
  describe.each(['persons', 'companies', 'households'] as const)('a record of %s merged into itself', (table) => {
    it('is refused and stays', async () => {
      const id = await addRecord(w, table);
      await expect(MERGE[table](id, id)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(MERGE[table](id, `0${id}`)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(await idsOf(table)).toEqual([id]);
    });
  });

  // D5:2, S5:SUSPECTED-1
  describe.each(['persons', 'companies', 'households'] as const)('two opposite merges of %s at once', (table) => {
    it('keep one of the two records', async () => {
      const [a, b] = [await addRecord(w, table), await addRecord(w, table)];
      let arrived = 0;
      let open = (): void => undefined;
      const both = new Promise<void>((resolve) => (open = resolve));
      // Each merge waits for the other one before it deletes, or for a second when the other is held back.
      beforeDeleting([a, b], async () => {
        if (++arrived === 2) open();
        await Promise.race([both, new Promise((resolve) => setTimeout(resolve, 1000))]);
      });

      const results = await Promise.allSettled([MERGE[table](a, b), MERGE[table](b, a)]);

      expect(await idsOf(table)).toHaveLength(1);
      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { code: 'NOT_FOUND' } });
    });
  });

  // The household of everyone without an address must never become do-not-contact.
  it('refuses to merge a do-not-contact household with the household of people without an address', async () => {
    const marked = await addRecord(w, 'households', { do_not_contact: true, do_not_contact_by: 'Sam' });
    await expect(MERGE.households(w.placeholderId, marked)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(MERGE.households(marked, w.placeholderId)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const households = await db
      .selectFrom('households')
      .select(['id', 'do_not_contact'])
      .where('tenant_id', '=', w.tenantId)
      .execute();
    expect(new Map(households.map((h: { id: string; do_not_contact: boolean }) => [h.id, h.do_not_contact]))).toEqual(
      new Map([
        [w.placeholderId, false],
        [marked, true],
      ]),
    );
  });

  // D5:2
  describe('work saved for the removed record while the merge runs is moved or refused, never lost', () => {
    const addGift = (person_id: string) =>
      db
        .insertInto('donations')
        .values({ tenant_id: w.tenantId, campaign_id: w.campaignId, person_id, amount: 5000, status: 'succeeded' })
        .execute();

    it('control: a gift entered before the merge moves to the kept person', async () => {
      const [target, source] = [await addRecord(w, 'persons'), await addRecord(w, 'persons')];
      await addGift(source);
      await MERGE.persons(target, source);
      const gifts = await db.selectFrom('donations').select('person_id').where('tenant_id', '=', w.tenantId).execute();
      expect(gifts.map((gift: { person_id: unknown }) => String(gift.person_id))).toEqual([target]);
    });

    it('a gift for the removed person', async () => {
      const [target, source] = [await addRecord(w, 'persons'), await addRecord(w, 'persons')];
      expect(await mergeWhile('persons', target, source, () => addGift(source))).toBe('refused');
      expect(await db.selectFrom('donations').selectAll().where('tenant_id', '=', w.tenantId).execute()).toEqual([]);
    });

    it('an event registration for the removed person', async () => {
      const [target, source] = [await addRecord(w, 'persons'), await addRecord(w, 'persons')];
      const by = { tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId };
      const event = await db
        .insertInto('events')
        .values({
          ...by,
          campaign_id: w.campaignId,
          name: 'Picnic',
          slug: `merge-${w.tenantId}`,
          start_time: new Date('2026-03-01T10:00:00Z'),
          end_time: new Date('2026-03-01T12:00:00Z'),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const register = () =>
        db
          .insertInto('event_registrations')
          .values({ ...by, event_id: event.id, person_id: source })
          .execute();
      expect(await mergeWhile('persons', target, source, register)).toBe('refused');
    });

    it('a person given the removed company', async () => {
      const [target, source] = [await addRecord(w, 'companies'), await addRecord(w, 'companies')];
      const person = await addRecord(w, 'persons');
      const setCompany = () =>
        db
          .updateTable('persons')
          .set({ company_id: source })
          .where('tenant_id', '=', w.tenantId)
          .where('id', '=', person)
          .execute();
      expect(await mergeWhile('companies', target, source, setCompany)).toBe('refused');
    });

    it('a delivery request for the removed household', async () => {
      const [target, source] = [await addRecord(w, 'households'), await addRecord(w, 'households')];
      const addRequest = () =>
        db
          .insertInto('delivery_requests')
          .values({
            tenant_id: w.tenantId,
            campaign_id: w.campaignId,
            household_id: source,
            createdby_id: w.userId,
            updatedby_id: w.userId,
          })
          .execute();
      expect(await mergeWhile('households', target, source, addRequest)).toBe('refused');
    });

    it('a delivery request for the household that a person merge leaves empty', async () => {
      const home = await addRecord(w, 'households');
      const target = await addRecord(w, 'persons');
      const source = await addRecord(w, 'persons', { household_id: home });
      const addRequest = () =>
        db
          .insertInto('delivery_requests')
          .values({
            tenant_id: w.tenantId,
            campaign_id: w.campaignId,
            household_id: home,
            createdby_id: w.userId,
            updatedby_id: w.userId,
          })
          .execute();
      expect(await mergeWhile('persons', target, source, addRequest)).toBe('done');
      const requests = await db
        .selectFrom('delivery_requests')
        .select('household_id')
        .where('tenant_id', '=', w.tenantId)
        .execute();
      expect(requests).toHaveLength(1);
    });
  });

  // E1:EV-07
  describe('merging two people with a Zapier webhook for deleted people', () => {
    beforeEach(async () => {
      await db
        .insertInto('zapier_subscriptions')
        .values({ tenant_id: w.tenantId, event_type: 'person_deleted', webhook_url: 'https://hooks.zapier.test/x' })
        .execute();
    });
    const announced = async (): Promise<unknown[]> => {
      const jobs = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', w.tenantId)
        .execute();
      return jobs.map((job: { payload: { type: string; data?: unknown } }) => job.payload.data);
    };

    it('announces that the removed person is gone', async () => {
      const target = await addRecord(w, 'persons');
      const source = await addRecord(w, 'persons', { first_name: 'Bob', last_name: 'Lee', email: 'bob@example.com' });
      await MERGE.persons(target, source);
      expect(await announced()).toEqual([
        { id: source, email: 'bob@example.com', first_name: 'Bob', last_name: 'Lee' },
      ]);
    });

    it('announces nothing when the merge is refused', async () => {
      const target = await addRecord(w, 'persons');
      await expect(MERGE.persons(target, '1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await announced()).toEqual([]);
    });
  });
});
