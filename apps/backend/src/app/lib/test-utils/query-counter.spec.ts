import { describe, expect, it } from 'vitest';

import { BaseRepository } from '../base.repo';
import { countQueries, withCounter } from './query-counter';

describe('countQueries', () => {
  const db = () => BaseRepository.dbInstance;

  it('counts one select as one round trip, with kind and table', async () => {
    const counts = await countQueries(async () => {
      await BaseRepository.dbInstance.selectFrom('tenants').select('id').limit(1).execute();
    });
    expect(counts.total).toBe(1);
    expect(counts.byKind.select).toBe(1);
    expect(counts.statements[0]).toEqual({ kind: 'select', table: 'tenants' });
  });

  it('counts a loop of N selects as N', async () => {
    const N = 7;
    const counts = await countQueries(async () => {
      for (let i = 0; i < N; i++) await db().selectFrom('tenants').select('id').limit(1).execute();
    });
    expect(counts.total).toBe(N);
  });

  it('counts queries inside a transaction started from the shared handle, including writes', async () => {
    const counts = await countQueries(async () => {
      await db()
        .transaction()
        .execute(async (trx) => {
          await trx.selectFrom('tenants').select('id').limit(1).execute();
          await trx.deleteFrom('rate_limits').where('key', '=', 'query-counter-spec-nonexistent').execute();
        });
    });
    expect(counts.byKind.select).toBe(1);
    expect(counts.byKind.delete).toBe(1);
    expect(counts.total).toBe(2);
  });

  it('counts an explicit connection through withCounter, and restores the shared handle afterwards', async () => {
    const before = BaseRepository.dbInstance;
    await countQueries(async () => {
      await db().selectFrom('tenants').select('id').limit(1).execute();
    });
    expect(BaseRepository.dbInstance).toBe(before);

    const wrapped = withCounter(before);
    await wrapped.db.selectFrom('tenants').select('id').limit(1).execute();
    expect(wrapped.statements).toHaveLength(1);

    // Queries made after the helper returned are not counted by an earlier run.
    const idle = await countQueries(async () => undefined);
    expect(idle.total).toBe(0);
  });
});
