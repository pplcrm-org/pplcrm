import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The addresses a workspace used before (`<slug>.pplforms.com`), so that a workspace can change its
 * address without breaking the links it has already shared. Each entry is `{ "slug", "at" }`. The
 * pages of a former address still open, and no other workspace can take it.
 *
 * A column of `tenants` and not a table of its own: it is looked up the way `tenants.slug` is, by
 * the address and before any workspace is known.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.tenants
      ADD COLUMN former_slugs jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD CONSTRAINT chk_tenants_former_slugs CHECK (jsonb_typeof(former_slugs) = 'array')
  `.execute(db);
  await sql`
    CREATE INDEX idx_tenants_former_slugs ON public.tenants USING gin (former_slugs jsonb_path_ops)
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX IF EXISTS public.idx_tenants_former_slugs`.execute(db);
  await sql`
    ALTER TABLE public.tenants
      DROP CONSTRAINT IF EXISTS chk_tenants_former_slugs,
      DROP COLUMN IF EXISTS former_slugs
  `.execute(db);
}
