import { Kysely, PostgresDialect } from 'kysely';
import type { ControlledTransaction } from 'kysely';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { allowAllTenants } from '../lib/all-tenants-connection';
import { env } from '../../env';
import { up } from '../_migrations/2026-12-23-form-notify-team';

/** Runs in one transaction that is rolled back, on a connection of the role that owns the tables. */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('migration 2026-12-23-form-notify-team', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a migration does not depend on the current models
  let db: Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
  let trx: ControlledTransaction<any>;

  beforeEach(async () => {
    db = new Kysely({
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

  it('turns alerts on for forms with "Notify the team" on, and never turns an alert off', async () => {
    const [tenant_id, user, campaign_id] = [rand(), rand(), rand()];
    const by = { createdby_id: user, updatedby_id: user };
    await trx.insertInto('tenants').values({ id: tenant_id, name: 'Form alert spec' }).execute();
    await trx
      .insertInto('authusers')
      .values({
        id: user,
        tenant_id,
        email: `fa-${user}@example.com`,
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
    const form = (name: string, notify_team_on: boolean, send_alert: boolean) => ({
      tenant_id,
      campaign_id,
      name,
      slug: `fa-${rand()}`,
      status: 'published',
      form_type: 'standard',
      notify_team_on,
      send_alert,
      ...by,
    });
    await trx
      .insertInto('web_forms')
      .values([
        form('1 asked for alerts', true, false),
        form('2 switched off', false, false),
        form('3 donation form', false, true),
      ])
      .execute();

    await up(trx);

    const forms = await trx
      .selectFrom('web_forms')
      .select('send_alert')
      .where('tenant_id', '=', tenant_id)
      .orderBy('name')
      .execute();
    expect(forms.map((row) => row.send_alert)).toEqual([true, false, true]);
  });
});
