import { Kysely, PostgresDialect, sql } from 'kysely';
import type { ControlledTransaction } from 'kysely';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { allowAllTenants } from '../lib/all-tenants-connection';
import { env } from '../../env';
import { down, up } from '../_migrations/2026-12-19-m-one-shift-per-volunteer';

/**
 * The clean-up in 2026-12-19-m: undo it, add duplicates as the old sign-up could, run it again. All in
 * one transaction that is rolled back, on a connection of the role that owns the tables.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('migration 2026-12-19-m-one-shift-per-volunteer', () => {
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

  it('keeps the best shift of each person, with every note and the most hours, and logs the rest', async () => {
    const [tenant_id, user, campaign_id, household_id] = [rand(), rand(), rand(), rand()];
    const by = { createdby_id: user, updatedby_id: user };
    await trx.insertInto('tenants').values({ id: tenant_id, name: 'Shift spec' }).execute();
    await trx
      .insertInto('authusers')
      .values({
        id: user,
        tenant_id,
        email: `sh-${user}@example.com`,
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
    const event = await trx
      .insertInto('volunteer_events')
      .values({
        tenant_id,
        name: 'E',
        slug: `e-${rand()}`,
        start_time: new Date('2025-05-01T15:00:00Z'),
        end_time: new Date('2025-05-01T18:00:00Z'),
        ...by,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const person = async (): Promise<string> => {
      const row = await trx
        .insertInto('persons')
        .values({ tenant_id, household_id, first_name: 'V', ...by })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };
    const [twice, returned, once] = [await person(), await person(), await person()];

    await down(trx);

    const shift = async (person_id: string, status: string, hours_worked: number | null, notes: string | null) => {
      const row = await trx
        .insertInto('volunteer_shifts')
        .values({ tenant_id, event_id: event.id, person_id, status, hours_worked, notes, ...by })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };
    const signedUp = await shift(twice, 'signed_up', 5, 'Has a car');
    const attended = await shift(twice, 'attended', 3, 'Came early');
    const sameNote = await shift(twice, 'cancelled', null, 'Has a car');
    const cancelled = await shift(returned, 'cancelled', null, null);
    const older = await shift(returned, 'signed_up', null, null);
    const newer = await shift(returned, 'signed_up', null, null);
    const alone = await shift(once, 'no_show', 1, 'Alone');

    await up(trx);

    const kept = await trx
      .selectFrom('volunteer_shifts')
      .select(['id', 'status', 'hours_worked', 'notes'])
      .where('tenant_id', '=', tenant_id)
      .orderBy('id')
      .execute();
    expect(
      kept.map((r) => ({ ...r, id: String(r.id), hours_worked: r.hours_worked && Number(r.hours_worked) })),
    ).toEqual([
      { id: attended, status: 'attended', hours_worked: 5, notes: 'Came early\n\nHas a car' },
      { id: older, status: 'signed_up', hours_worked: null, notes: null },
      { id: alone, status: 'no_show', hours_worked: 1, notes: 'Alone' },
    ]);

    const logged = await trx
      .selectFrom('user_activity')
      .select(['entity_id', 'metadata'])
      .where('tenant_id', '=', tenant_id)
      .where('entity', '=', 'volunteer_shifts')
      .orderBy(sql`entity_id::bigint`)
      .execute();
    expect(logged.map((l) => [l.entity_id, l.metadata.merged_into, l.metadata.status])).toEqual([
      [signedUp, attended, 'signed_up'],
      [sameNote, attended, 'cancelled'],
      [cancelled, older, 'cancelled'],
      [newer, older, 'signed_up'],
    ]);
    expect(logged[0]?.metadata).toMatchObject({ hours_worked: 5, notes: 'Has a car', person_id: twice });
    await expect(shift(once, 'signed_up', null, null)).rejects.toThrow('uq_volunteer_shifts_person');
  });
});
