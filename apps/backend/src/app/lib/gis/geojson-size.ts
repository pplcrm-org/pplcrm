/** What a GeoJSON file will need in memory once it is read, counted on its bytes. */
export interface GeoJsonSize {
  /** Lists that begin with a number. In GeoJSON that is a position: one point of an outline. */
  points: number;
  /** Lists, objects and the values in them. Each takes memory, however short its text is. */
  values: number;
}

const QUOTE = 0x22; // "
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const OPEN_LIST = 0x5b; // [
const OPEN_OBJECT = 0x7b; // {
const MINUS = 0x2d;
const ZERO = 0x30;
const NINE = 0x39;
/** Space, tab and line breaks all have codes up to this one. */
const LAST_WHITESPACE = 0x20;

/**
 * Count the points and values of a JSON file without reading it as JSON.
 *
 * Reading a file takes up to twenty times its size in memory when it consists of very short values, so
 * a limit on the bytes alone does not limit the memory. This looks at each byte once and keeps nothing.
 */
export function measureGeoJson(bytes: Uint8Array): GeoJsonSize {
  let points = 0;
  let values = 0;
  let inText = false;
  let listJustOpened = false;

  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    if (inText) {
      if (byte === BACKSLASH) i++;
      else if (byte === QUOTE) inText = false;
      continue;
    }
    if (byte <= LAST_WHITESPACE) continue;
    if (listJustOpened && (byte === MINUS || (byte >= ZERO && byte <= NINE))) points++;
    listJustOpened = byte === OPEN_LIST;
    if (byte === QUOTE) inText = true;
    else if (byte === COMMA || byte === OPEN_LIST || byte === OPEN_OBJECT) values++;
  }
  return { points, values };
}

/** How many positions a GeoJSON `coordinates` value holds, before it is known to be valid. */
export function countPositions(coordinates: unknown): number {
  if (!Array.isArray(coordinates)) return 0;
  if (typeof coordinates[0] === 'number') return 1;
  let count = 0;
  for (const part of coordinates) count += countPositions(part);
  return count;
}
