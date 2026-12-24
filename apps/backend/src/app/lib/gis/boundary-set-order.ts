import type { RawBuilder } from 'kysely';
import { sql } from 'kysely';

/**
 * Order expressions for a query on `boundary_sets` that must choose the best map for an office. The
 * electoral area column, the campaign form and turf cutting share them, so that they agree.
 */

/**
 * Sets made from an imported column that can name any level of government: `level: null` in
 * `IMPORTED_AREA_SETS` (modules/households/electoral-areas.ts).
 */
export const GENERAL_IMPORT_SLUGS = [
  'imported-electoral-district',
  'imported-legislative-district',
  'imported-precinct',
] as const;

/** Orders the imported columns that can name any level of government after the ones with a known level. */
export const GENERAL_COLUMN_LAST = sql`(source = 'import' and slug in (${sql.join(
  GENERAL_IMPORT_SLUGS.map((slug) => sql.lit(slug)),
)}))`;

/** True for a set of exactly this chamber, or of none when the campaign has none. Order by it descending. */
export function exactChamberFirst(chamber: string | null): RawBuilder<boolean> {
  return sql<boolean>`(chamber is not distinct from ${chamber}::text)`;
}
