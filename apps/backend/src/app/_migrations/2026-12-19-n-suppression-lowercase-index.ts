import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Index suppressed addresses by their lowercase form, which is how every lookup now compares them.
 * The unique constraint on (tenant_id, email, reason) stays: the writers rely on it, and they store
 * addresses in lowercase.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE INDEX idx_esup_tenant_lower_email ON public.email_suppressions (tenant_id, lower(email))
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX IF EXISTS public.idx_esup_tenant_lower_email`.execute(db);
}
