/**
 * The text of a GeoJSON property that names or codes an area: a non-blank string, trimmed, or a
 * number (publishers often store ward 7 as the number 7). Anything else is null.
 *
 * The upload screen's preview and the server's import both read names through this, so the names a
 * person is shown are the names that are stored.
 */
export function boundaryPropertyText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}
