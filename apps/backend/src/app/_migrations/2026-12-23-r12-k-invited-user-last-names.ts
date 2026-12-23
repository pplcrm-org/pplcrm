import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Copy the last name of invited users to their account. An invitation saved it only on the profile,
 * while the user list and every "assigned to" menu read it from the account, so they showed no last
 * name. An account that has a last name keeps it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  // Nobody edited these accounts, so updated_at stays.
  await sql`ALTER TABLE public.authusers DISABLE TRIGGER trg_authusers_updated_at`.execute(db);
  await sql`
    UPDATE public.authusers u
    SET last_name = btrim(p.last_name)
    FROM public.profiles p
    WHERE p.auth_id = u.id AND btrim(COALESCE(u.last_name, '')) = '' AND btrim(COALESCE(p.last_name, '')) <> ''
  `.execute(db);
  await sql`ALTER TABLE public.authusers ENABLE TRIGGER trg_authusers_updated_at`.execute(db);
}

export async function down(): Promise<void> {
  // Intentionally empty: the copied names are correct, and which accounts had none is not stored.
}
