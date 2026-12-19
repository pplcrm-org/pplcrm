import type { Kysely } from 'kysely';
import { sql } from 'kysely';

const TABLES = ['donations', 'donation_pledges', 'donation_receipts'] as const;

/**
 * Store the currency with each gift, pledge and receipt.
 *
 * Amounts were stored without one, and receipts printed whatever the workspace setting said when the
 * PDF was drawn, so changing the setting would have restated past gifts. Existing rows take their
 * workspace's current setting, or CAD (the application default) where none is set. The column keeps
 * CAD as its default only so the previous release can still insert while a deploy rolls out; the
 * application always writes the value.
 */
export async function up(db: Kysely<any>): Promise<void> {
  for (const table of TABLES) {
    await sql`ALTER TABLE ${sql.table(table)} ADD COLUMN currency text NOT NULL DEFAULT 'CAD'`.execute(db);
    await sql`
      ALTER TABLE ${sql.table(table)} ADD CONSTRAINT ${sql.ref(`chk_${table}_currency`)}
        CHECK (currency ~ '^[A-Z]{3}$')
    `.execute(db);
    await sql`ALTER TABLE ${sql.table(table)} DISABLE TRIGGER USER`.execute(db);
    await sql`
      UPDATE ${sql.table(table)} t
      SET currency = upper(trim(s.value #>> '{}'))
      FROM public.settings s
      WHERE s.tenant_id = t.tenant_id
        AND s.key = 'organization.currency'
        AND upper(trim(s.value #>> '{}')) IN ('CAD', 'USD', 'GBP', 'EUR', 'AUD', 'NZD')
    `.execute(db);
    await sql`ALTER TABLE ${sql.table(table)} ENABLE TRIGGER USER`.execute(db);
  }
}

export async function down(db: Kysely<any>): Promise<void> {
  for (const table of TABLES) {
    await sql`ALTER TABLE ${sql.table(table)} DROP COLUMN IF EXISTS currency`.execute(db);
  }
}
