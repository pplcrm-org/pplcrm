import { sql, type RawBuilder } from 'kysely';

/**
 * The full name of the person or user joined as `alias`, in SQL: the first and the last name with one
 * space between them, only the one that is filled in, or '' with neither (also when no row was joined).
 *
 * Do not write `first_name || ' ' || last_name`: in SQL that is NULL as soon as one of the two is NULL,
 * so somebody without a last name has no name at all, is not found by a search and is sorted wrongly.
 */
export function fullNameSql(alias: string): RawBuilder<string> {
  const part = (column: 'first_name' | 'last_name'): RawBuilder<string | null> =>
    sql<string | null>`NULLIF(TRIM(${sql.ref(`${alias}.${column}`)}), '')`;
  return sql<string>`CONCAT_WS(' ', ${part('first_name')}, ${part('last_name')})`;
}
