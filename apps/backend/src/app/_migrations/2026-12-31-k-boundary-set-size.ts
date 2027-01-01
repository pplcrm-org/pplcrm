import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * `boundary_features.geometry_bytes`: the length of an area's outline written as JSON without spaces.
 *
 * The matcher reads the outlines of a map in groups of a limited size, and a workspace's maps may
 * hold a limited total. Both need the size of an outline without reading the outline itself. The
 * database computes it, so every way of storing an area sets it. It is 0 for a value that is no
 * outline, which is how a map without a single usable area is recognised.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.boundary_features ADD COLUMN geometry_bytes integer NOT NULL
      GENERATED ALWAYS AS (
        CASE
          WHEN geometry->>'type' IN ('Polygon', 'MultiPolygon') AND jsonb_typeof(geometry->'coordinates') = 'array'
            THEN octet_length(replace(geometry::text, ' ', ''))
          ELSE 0
        END
      ) STORED
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.boundary_features DROP COLUMN IF EXISTS geometry_bytes`.execute(db);
}
