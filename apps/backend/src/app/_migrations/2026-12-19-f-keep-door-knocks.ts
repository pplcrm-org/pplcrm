import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Keep the record of a door knock when its household is deleted.
 *
 * The foreign key deleted the knock with the household, so past field reports lost doors that had
 * been visited. The knock now stays, without the household. Two things happen as the link is cleared:
 *
 * - The old household id moves to `deleted_household_id`, so "doors knocked" can still count two
 *   visits to one deleted address as one door. It is only a number; nothing can be looked up by it.
 * - The free-text notes, phone and email taken at the door are erased, as they were before.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.turf_knocks ALTER COLUMN household_id DROP NOT NULL`.execute(db);
  await sql`ALTER TABLE public.turf_knocks ADD COLUMN deleted_household_id bigint`.execute(db);
  await sql`
    CREATE FUNCTION public.turf_knocks_forget_household() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      NEW.deleted_household_id = OLD.household_id;
      NEW.notes = NULL;
      NEW.contact_phone = NULL;
      NEW.contact_email = NULL;
      RETURN NEW;
    END;
    $$
  `.execute(db);
  await sql`
    CREATE TRIGGER trg_turf_knocks_forget_household BEFORE UPDATE ON public.turf_knocks
      FOR EACH ROW WHEN (OLD.household_id IS NOT NULL AND NEW.household_id IS NULL)
      EXECUTE FUNCTION public.turf_knocks_forget_household()
  `.execute(db);
  await sql`ALTER TABLE public.turf_knocks DROP CONSTRAINT fk_turf_knocks_household`.execute(db);
  await sql`
    ALTER TABLE public.turf_knocks ADD CONSTRAINT fk_turf_knocks_household
      FOREIGN KEY (household_id, tenant_id) REFERENCES public.households(id, tenant_id)
      ON DELETE SET NULL (household_id)
  `.execute(db);
}

/** Knocks whose household is gone cannot satisfy the old NOT NULL column, so they are deleted. */
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DELETE FROM public.turf_knocks WHERE household_id IS NULL`.execute(db);
  await sql`ALTER TABLE public.turf_knocks DROP CONSTRAINT fk_turf_knocks_household`.execute(db);
  await sql`
    ALTER TABLE public.turf_knocks ADD CONSTRAINT fk_turf_knocks_household
      FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE CASCADE
  `.execute(db);
  await sql`DROP TRIGGER trg_turf_knocks_forget_household ON public.turf_knocks`.execute(db);
  await sql`DROP FUNCTION public.turf_knocks_forget_household()`.execute(db);
  await sql`ALTER TABLE public.turf_knocks DROP COLUMN deleted_household_id`.execute(db);
  await sql`ALTER TABLE public.turf_knocks ALTER COLUMN household_id SET NOT NULL`.execute(db);
}
