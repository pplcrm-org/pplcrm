import type * as PgModule from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * DATA-7: the nightly duplicate rebuild replaces a workspace's queue in one transaction, so a
 * rebuild that fails leaves the previous queue in place.
 *
 * `pg` is the real driver with two additions: every checkout from the pool is counted, and a test
 * can run code just before a statement is sent (to fail it, or to act in the middle of a rebuild).
 */
const driver = vi.hoisted(() => ({
  checkouts: 0,
  beforeStatement: undefined as ((sql: string) => Promise<void> | void) | undefined,
}));

vi.mock('pg', async (importOriginal) => {
  const actual = await importOriginal<typeof PgModule>();
  const patched = new WeakSet<object>();
  class ObservedPool extends actual.Pool {
    constructor(config?: PgModule.PoolConfig) {
      super(config);
      const connect = this.connect.bind(this) as () => Promise<PgModule.PoolClient>;
      (this as any).connect = async (): Promise<PgModule.PoolClient> => {
        const client = await connect();
        driver.checkouts += 1;
        if (!patched.has(client)) {
          patched.add(client);
          const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
          (client as any).query = async (...args: unknown[]): Promise<unknown> => {
            if (typeof args[0] === 'string') await driver.beforeStatement?.(args[0]);
            return query(...args);
          };
        }
        return client;
      };
    }
  }
  return { ...actual, default: { ...actual, Pool: ObservedPool }, Pool: ObservedPool };
});

import { BaseRepository } from '../../../lib/base.repo';
import { DuplicatesRepo } from '../../duplicates/repositories/duplicates.repo';
import { PersonsRepo } from '../repositories/persons.repo';
import { DuplicateMaintenanceService } from './duplicate-maintenance.service';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const INSERT_QUEUE = 'insert into "potential_duplicates"';
const DELETE_QUEUE = 'delete from "potential_duplicates"';

describe('rebuilding the duplicate queue (DATA-7)', () => {
  const db = (BaseRepository as any)._db;
  const service = new DuplicateMaintenanceService();
  let tenantId: string;
  let userId: string;
  let householdId: string;
  let by: { createdby_id: string; updatedby_id: string };

  const addPerson = async (first_name: string): Promise<string> => {
    const id = rand();
    await db
      .insertInto('persons')
      .values({ id, tenant_id: tenantId, household_id: householdId, first_name, last_name: 'Dup', ...by })
      .execute();
    return id;
  };
  const addCompany = async (name: string): Promise<void> => {
    await db
      .insertInto('companies')
      .values({ tenant_id: tenantId, name, ...by })
      .execute();
  };
  const queuedPeople = async (): Promise<string[]> => {
    const rows = await db
      .selectFrom('potential_duplicates')
      .select('person_id')
      .where('tenant_id', '=', tenantId)
      .where('person_id', 'is not', null)
      .execute();
    return rows.map((r: { person_id: string }) => String(r.person_id)).sort();
  };
  /** Runs `action` once, just before the first statement that starts with `prefix`. */
  const onceBefore = (prefix: string, action: () => Promise<void> | void): void => {
    driver.beforeStatement = (text) => {
      if (!text.startsWith(prefix)) return undefined;
      driver.beforeStatement = undefined;
      return action();
    };
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    householdId = rand();
    by = { createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Duplicates' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `t-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
        verified: true,
        ...by,
      })
      .execute();
    const campaign = await db
      .insertInto('campaigns')
      .values({ tenant_id: tenantId, admin_id: userId, name: 'C', kind: 'office', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaign.id, ...by })
      .execute();
  });

  afterEach(async () => {
    driver.beforeStatement = undefined;
    for (const table of [
      'potential_duplicates',
      'dismissed_duplicate_groups',
      'user_activity',
      'persons',
      'companies',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('keeps the previous queue when the rebuild fails', async () => {
    const before = [await addPerson('Ann'), await addPerson('ann')].sort();
    await service.recomputeAllDuplicates(tenantId);
    expect(await queuedPeople()).toEqual(before);

    const third = await addPerson('ANN');
    onceBefore(INSERT_QUEUE, () => {
      throw new Error('insert failed');
    });
    await expect(service.recomputeAllDuplicates(tenantId)).rejects.toThrow('insert failed');
    expect(await queuedPeople()).toEqual(before);

    await service.recomputeAllDuplicates(tenantId);
    expect(await queuedPeople()).toEqual([...before, third].sort());
  });

  it('lets several rebuilds of one workspace run at once', async () => {
    const people = [await addPerson('Ann'), await addPerson('ann')].sort();
    await addCompany('Acme');
    await addCompany(' acme');
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => service.recomputeAllDuplicates(tenantId)));
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(await queuedPeople()).toEqual(people);
    const all = await db.selectFrom('potential_duplicates').select('id').where('tenant_id', '=', tenantId).execute();
    expect(all).toHaveLength(4);
  });

  it('uses a single connection from the pool', async () => {
    await addPerson('Ann');
    await addPerson('ann');
    driver.checkouts = 0;
    await service.recomputeAllDuplicates(tenantId);
    expect(driver.checkouts).toBe(1);
  });

  it('skips a person deleted after the duplicates were read', async () => {
    const people = [await addPerson('Ann'), await addPerson('ann'), await addPerson('ANN')];
    const gone = people.pop();
    // The last read in the rebuild; everything about people has been read by then.
    onceBefore('select lower(trim(name))', async () => {
      await db.deleteFrom('persons').where('tenant_id', '=', tenantId).where('id', '=', gone).execute();
    });
    await service.recomputeAllDuplicates(tenantId);
    expect(await queuedPeople()).toEqual(people.sort());
  });

  it('honours a dismissal made after the duplicates were read', async () => {
    await addPerson('Ann');
    await addPerson('ann');
    onceBefore('select lower(trim(name))', () =>
      new DuplicatesRepo().dismissGroups({
        tenant_id: tenantId,
        group_keys: [`household:${householdId}:ann:dup`],
        user_id: userId,
      }),
    );
    await service.recomputeAllDuplicates(tenantId);
    expect(await queuedPeople()).toEqual([]);
  });

  it('does not block editing a person, and a merge at the same time finishes', async () => {
    const [target, source] = [await addPerson('Ann'), await addPerson('ann')];
    await service.recomputeAllDuplicates(tenantId);

    let merge: Promise<unknown> | undefined;
    onceBefore(DELETE_QUEUE, async () => {
      // The rebuild now holds its locks. This edit would hang here if they blocked it.
      await db.updateTable('persons').set({ first_name: 'Anna' }).where('id', '=', source).execute();
      merge = new PersonsRepo().mergePersons({
        tenant_id: tenantId,
        target_id: String(target),
        source_id: String(source),
        user_id: userId,
      });
      // Observed below; this only stops an early rejection from being reported as unhandled.
      merge.catch(() => undefined);
    });
    await service.recomputeAllDuplicates(tenantId);
    await merge;
    const left = await db.selectFrom('persons').select('id').where('tenant_id', '=', tenantId).execute();
    expect(left.map((r: { id: string }) => String(r.id))).toEqual([target]);
    expect(await queuedPeople()).toEqual([target]);
  });
});
