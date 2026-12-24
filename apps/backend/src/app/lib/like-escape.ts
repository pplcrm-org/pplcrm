/**
 * Make a value match only itself inside a SQL LIKE or ILIKE pattern.
 *
 * Binding a value as a parameter prevents SQL injection but not this: `%` and `_` in the bound text
 * are still wildcards, and a backslash still escapes the character after it. Uses backslash, which
 * is Postgres's escape character when the query names no other.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

/** What a person typed, as a pattern: `*` stands for any text, and every other character for itself. */
export function typedPattern(typed: string): string {
  return escapeLike(typed).replace(/\*/g, '%');
}
