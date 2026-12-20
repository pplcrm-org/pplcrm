import { Kysely, PostgresDialect } from 'kysely';
import type { ControlledTransaction } from 'kysely';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { allowAllTenants } from '../lib/all-tenants-connection';
import { env } from '../../env';
import { down, up } from '../_migrations/2026-12-19-h-volunteer-link-limits';

/**
 * The backfill in 2026-12-19-h: undo it, add links as the previous version stored them, run it again.
 * All in one transaction that is rolled back, on a connection of the role that owns the tables.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('migration 2026-12-19-h-volunteer-link-limits', () => {
  let db: Kysely<any>;
  let trx: ControlledTransaction<any>;

  beforeEach(async () => {
    db = new Kysely<any>({
      dialect: new PostgresDialect({
        pool: new Pool({ ...env.migrationDb, max: 1 }),
        onReserveConnection: allowAllTenants,
      }),
    });
    trx = await db.startTransaction().execute();
  });

  afterEach(async () => {
    await trx.rollback().execute();
    await db.destroy();
  });

  it('counts the people who verified and gives every link a limit from 1 to 500', async () => {
    const [tenant_id, user, campaign_id, household_id] = [rand(), rand(), rand(), rand()];
    const by = { createdby_id: user, updatedby_id: user };
    await trx.insertInto('tenants').values({ id: tenant_id, name: 'Backfill spec' }).execute();
    await trx
      .insertInto('authusers')
      .values({
        id: user,
        tenant_id,
        email: `bf-${user}@example.com`,
        password: 'x',
        role: 'admin',
        first_name: 'A',
        last_name: 'B',
        verified: true,
        ...by,
      })
      .execute();
    await trx
      .insertInto('campaigns')
      .values({ id: campaign_id, tenant_id, admin_id: user, name: 'C', ...by })
      .execute();
    await trx
      .insertInto('households')
      .values({ id: household_id, tenant_id, campaign_id, ...by })
      .execute();

    await down(trx);

    const before = new Date('2026-01-02T03:04:05Z');
    const links: Record<string, string> = {};
    for (const [name, max_uses] of [
      ['unlimited', null],
      ['above500', 10_000],
      ['usual', 500],
      ['belowCount', 2],
    ] as const) {
      const row = await trx
        .insertInto('campaign_join_codes')
        .values({ tenant_id, campaign_id, code: `BF${rand()}`, max_uses, use_count: 9, updated_at: before, ...by })
        .returning('id')
        .executeTakeFirstOrThrow();
      links[name] = String(row.id);
    }
    // Three people verified through `belowCount`; a fourth asked for a code and never confirmed it.
    for (const verified_at of [before, before, before, null]) {
      const person = await trx
        .insertInto('persons')
        .values({ tenant_id, household_id, first_name: 'V', ...by })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('companion_volunteers')
        .values({ tenant_id, person_id: String(person.id), join_code_id: links['belowCount'], verified_at, ...by })
        .execute();
    }

    await up(trx);

    const rows = await trx
      .selectFrom('campaign_join_codes')
      .select(['id', 'max_uses', 'verified_count', 'use_count', 'updated_at'])
      .where('tenant_id', '=', tenant_id)
      .execute();
    const of = (name: string) => rows.find((r: { id: unknown }) => String(r.id) === links[name]);
    expect(of('unlimited')).toMatchObject({ max_uses: 500, verified_count: 0, use_count: 9 });
    expect(of('above500')).toMatchObject({ max_uses: 500, verified_count: 0 });
    expect(of('usual')).toMatchObject({ max_uses: 500, verified_count: 0 });
    expect(of('belowCount')).toMatchObject({ max_uses: 3, verified_count: 3 });
    expect(new Date(of('usual')?.updated_at)).toEqual(before);
  });
});
