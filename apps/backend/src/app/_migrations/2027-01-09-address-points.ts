import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Official address files of cities, counties and Statistics Canada, loaded by `address-data-cli.ts`, so
 * that most addresses there are placed on the map without a paid lookup. Public data, the same for every
 * workspace: neither table has a `tenant_id` or a row-level security policy, and nothing a workspace
 * enters is ever written to them.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE public.address_sources (
      slug         text PRIMARY KEY,
      country      text NOT NULL,
      region       text NOT NULL,
      places       text[] NOT NULL,
      approximate  boolean NOT NULL,
      point_count  integer NOT NULL,
      loaded_at    timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    COMMENT ON COLUMN public.address_sources.places IS
      'Names that stand for the whole area of this file, in the spelling of placeKey()'
  `.execute(db);
  await sql`
    COMMENT ON COLUMN public.address_sources.approximate IS
      'The positions may be well away from the door. Used only when nothing exact is known'
  `.execute(db);
  await sql`
    CREATE TABLE public.address_points (
      id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      source         text NOT NULL,
      street_number  text NOT NULL,
      street         text NOT NULL,
      places         text[] NOT NULL,
      postal_code    text,
      lat            double precision NOT NULL,
      lng            double precision NOT NULL,
      CONSTRAINT fk_address_points_source FOREIGN KEY (source)
        REFERENCES public.address_sources(slug) ON DELETE CASCADE,
      CONSTRAINT chk_address_points_position CHECK (lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180)
    )
  `.execute(db);
  await sql`CREATE INDEX idx_address_points_street ON public.address_points (street, street_number)`.execute(db);
  await sql`CREATE INDEX idx_address_points_source ON public.address_points (source)`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE IF EXISTS public.address_points`.execute(db);
  await sql`DROP TABLE IF EXISTS public.address_sources`.execute(db);
}
