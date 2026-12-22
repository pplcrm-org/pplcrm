import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from './base.repo';

/**
 * Every stored email address is lowercase (migration 2026-12-22-store-emails-lowercase). Queries
 * compare addresses exactly, so an address stored with capitals would never be found.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the shared Kysely handle
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

/** Text columns whose name says email but which hold something else than an address. */
const NOT_ADDRESSES = ['donation_receipts.email_error'];

describe('email addresses are stored in lowercase', () => {
  let tenantId: string;

  beforeEach(async () => {
    tenantId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Lowercase' }).execute();
  });

  afterEach(async () => {
    await db.deleteFrom('email_suppressions').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('every column that holds an address has a trigger or a check that keeps it lowercase', async () => {
    const res = await sql<{ name: string; kept: boolean }>`
      SELECT c.relname || '.' || a.attname AS name,
        EXISTS (
          SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = c.oid AND t.tgenabled = 'O'
            AND p.prosrc LIKE '%NEW.' || a.attname || ' := lower(NEW.' || a.attname || ')%'
        ) OR EXISTS (
          SELECT 1 FROM pg_constraint k
          WHERE k.conrelid = c.oid AND k.contype = 'c' AND a.attnum = ANY (k.conkey)
            AND pg_get_constraintdef(k.oid) LIKE '%lower(%'
        ) AS kept
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
        AND a.atttypid IN ('text'::regtype, 'varchar'::regtype) AND a.attname ~ 'email'
      ORDER BY 1
    `.execute(db);
    const addresses = res.rows.filter((column) => !NOT_ADDRESSES.includes(column.name));
    expect(addresses.length).toBeGreaterThan(20);
    expect(addresses.filter((column) => !column.kept).map((column) => column.name)).toEqual([]);
  });

  it('lowercases on insert and on update, and a duplicate that differs only in capitals is one row', async () => {
    const suppress = (email: string): Promise<unknown> =>
      db
        .insertInto('email_suppressions')
        .values({ tenant_id: tenantId, email, reason: 'manual' })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- builder from the untyped handle
        .onConflict((oc: any) => oc.columns(['tenant_id', 'email', 'reason']).doNothing())
        .execute();
    const stored = async (): Promise<string[]> =>
      (await db.selectFrom('email_suppressions').select('email').where('tenant_id', '=', tenantId).execute()).map(
        (row: { email: string }) => row.email,
      );
    await suppress('Jane@Example.com');
    await suppress('JANE@example.com');
    expect(await stored()).toEqual(['jane@example.com']);

    await db
      .updateTable('email_suppressions')
      .set({ email: 'New@Example.com' })
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(await stored()).toEqual(['new@example.com']);
  });
});
