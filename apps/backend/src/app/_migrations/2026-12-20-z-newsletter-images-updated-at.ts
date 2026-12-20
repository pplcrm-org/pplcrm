import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Keep `newsletter_images.updated_at` current, like every table with that column
 * (schema-integrity.spec.ts checks for the `set_updated_at` trigger). Separate from
 * 2026-12-20-newsletter-images.ts because that migration had already run on a database.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TRIGGER trg_newsletter_images_updated_at BEFORE UPDATE ON public.newsletter_images
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TRIGGER IF EXISTS trg_newsletter_images_updated_at ON public.newsletter_images`.execute(db);
}
