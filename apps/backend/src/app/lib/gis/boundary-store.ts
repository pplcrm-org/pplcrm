import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import type { PublishedBoundaryEntry } from '../../../../../../libs/common/src/lib/boundaries/catalog';
import {
  findPublishedBoundary,
  publishedBoundaryStorageKey,
} from '../../../../../../libs/common/src/lib/boundaries/catalog';
import type {
  BoundaryBBoxType,
  BoundaryGeometryType,
} from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { boundaryBBoxOf, countBoundaryVertices } from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { logger } from '../../logger';
import { StorageService } from '../storage.service';
import { WorkSlots } from '../work-slots';
import { isPointInMultiPolygon, isPointInPolygon } from './point-in-polygon';

/**
 * The outlines this process keeps in memory: the published maps, and a limited number of outlines from
 * the maps of workspaces. `boundary-areas.ts` decides which outlines are needed.
 */

/** What an area is called. A household's answer for a map consists of exactly this. */
export interface BoundaryAreaName {
  name: string;
  code: string | null;
}

/** One named area of one layer, ready to be tested against a point. */
export interface LoadedBoundaryFeature extends BoundaryAreaName {
  /** [minLng, minLat, maxLng, maxLat]. Tested before the ray cast; rejects almost every point. */
  bbox: BoundaryBBoxType;
  geometry: BoundaryGeometryType;
}

/**
 * Where a published boundary file is looked for.
 *
 * A `bundled` layer's polygons come from one GeoJSON file per catalog entry rather than from rows,
 * because a national map is millions of coordinates that nobody edits and that every workspace
 * adding the same map would otherwise store its own copy of.
 *
 * Resolution order, first hit wins:
 *  1. `GIS_BOUNDARY_DATA_DIR`, for an operator who mounts the data outside the image.
 *  2. `gis-boundaries/` next to the running bundle — where `apps/backend/project.json` copies it.
 *  3. `boundary-data/` next to this source file — where tests and `nx serve` from source find it.
 *  4. Blob storage, under the reserved `catalog/boundaries/` prefix, downloaded on demand.
 *
 * Step 4 is what lets the catalog cover every province and state without any of those files being
 * in the container image: a workspace that adds the Ontario map causes the Ontario file to be
 * fetched once per process, and a workspace that adds nothing causes no download at all. Steps 1–3
 * still come first so a developer can drop a file in and an operator can mount a directory.
 *
 * Whichever step supplies the bytes, they are checked against the SHA-256 the catalog records
 * before they are parsed. A file that does not match what the catalog describes is refused rather
 * than trusted, because the catalog is what told the workspace how many areas it was getting and
 * who published them.
 *
 * The catalog ships six published maps (libs/common/src/lib/boundaries/catalog/catalog.entries.ts).
 * Their files are NOT in the repo or the image — an operator must run
 * `npm run boundary-catalog -- build` / `-- upload` against the production storage account, or
 * every attempt to add a catalog map fails (GO-LIVE-CHECKLIST §8). No coordinates are invented
 * here; every file is the published source's, verified by the catalog's SHA-256.
 */
const BOUNDARY_ASSET_ENV_VAR = 'GIS_BOUNDARY_DATA_DIR';
const HERE = path.dirname(fileURLToPath(import.meta.url));

function boundaryAssetCandidates(): string[] {
  const configured = process.env[BOUNDARY_ASSET_ENV_VAR];
  const candidates = [path.join(HERE, 'gis-boundaries'), path.join(HERE, 'boundary-data')];
  return configured ? [configured, ...candidates] : candidates;
}

/**
 * Built on first use, not at module load.
 *
 * A process that never touches a published map — which is every process until a workspace adds one
 * — should not construct a blob client or read storage configuration at import time. The worker and
 * the tRPC server both import this module unconditionally.
 */
/** All this module needs of blob storage: the bytes of one key. */
interface CatalogFileReader {
  download(key: string): Promise<Buffer>;
}

let storageService: CatalogFileReader | null = null;
function catalogStorage(): CatalogFileReader {
  storageService ??= new StorageService();
  return storageService;
}

/**
 * Replace the reader used to fetch published files from storage. Tests only.
 *
 * Without this a test covering a local file that fails its checksum falls through to a real blob
 * client and waits out its retry schedule, which turns a one-millisecond assertion into a timeout.
 * Pass null to restore the real client.
 */
export function setCatalogFileReaderForTests(reader: CatalogFileReader | null): void {
  storageService = reader;
}

interface CacheEntry<T> {
  version: string;
  value: T;
  estimatedBytes: number;
}

/** The memory a published map takes for each byte of its file. Measured: 20 MB of outlines take 56 MB. */
const FILE_BYTES_TO_HEAP_FACTOR = 3;

/** The memory one point of an outline takes, however few digits it was written with. */
const HEAP_BYTES_PER_POINT = 72;

/**
 * Least-recently-used cache with both an entry count and a byte budget.
 *
 * The byte budget matters more than the entry count: an outline has from four to 50,000 points and a
 * published map several megabytes, so a count alone would say little about the memory used.
 */
class BoundaryLruCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private bytes = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
  ) {}

  public get(key: string, version: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry || entry.version !== version) return undefined;
    // Re-insert so Map iteration order tracks recency; the oldest key is evicted first below.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  public put(key: string, version: string, value: T, estimatedBytes: number): void {
    this.delete(key);
    this.entries.set(key, { version, value, estimatedBytes });
    this.bytes += estimatedBytes;
    // Evict oldest-first, but NEVER the entry just inserted. Self-eviction made any layer whose
    // estimate alone exceeded the budget permanently uncacheable — every nightly match pass then
    // re-downloaded, re-checksummed and re-parsed the same multi-megabyte file once per
    // 500-household page (REVIEW7 B2). One oversized entry may now hold the cache over budget;
    // that is bounded by the largest published map and far cheaper than the re-parse loop.
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done || oldest.value === key) break;
      this.delete(oldest.value);
    }
  }

  public delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.bytes -= entry.estimatedBytes;
    this.entries.delete(key);
  }

  public clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }
}

/**
 * Outlines of uploaded and drawn areas, keyed by area id. Matching goes through the households of a
 * workspace page by page and meets the same areas again on each page.
 *
 * The version is the time of the row's last change, which a database trigger maintains. It is read from
 * Postgres on every use, so an outline edited by any process is read again by all of them.
 */
const OUTLINE_CACHE_MAX_AREAS = 20_000;
// 48 MB + 48 MB (published, below) in a container whose whole Node heap is capped at 768 MB (see
// apps/backend/Dockerfile). An evicted outline is read again on next use: slower, never wrong.
const OUTLINE_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const outlineCache = new BoundaryLruCache<BoundaryGeometryType>(OUTLINE_CACHE_MAX_AREAS, OUTLINE_CACHE_MAX_BYTES);

export function cachedOutline(areaId: string, version: string): BoundaryGeometryType | undefined {
  return outlineCache.get(areaId, version);
}

export function rememberOutline(areaId: string, version: string, geometry: BoundaryGeometryType): void {
  outlineCache.put(areaId, version, geometry, (countBoundaryVertices(geometry) + 1) * HEAP_BYTES_PER_POINT);
}

/**
 * Published layers, keyed by CATALOG SLUG rather than by boundary set id.
 *
 * This is the difference that makes the published catalog affordable. Every workspace that adds
 * "Canada — federal ridings" gets its own `boundary_sets` row with its own id, but all of those
 * rows name the same file with the same checksum. Keyed by set id, two hundred workspaces would
 * hold two hundred separately parsed copies of one national map. Keyed by slug there is exactly one
 * parsed copy per published layer per process.
 *
 * The version is the catalog entry's SHA-256. A published file is never rewritten in place — a new
 * edition is a new slug — so this entry needs no invalidation, and a file whose bytes stopped
 * matching their checksum is refused before it ever reaches the cache.
 *
 * The two budgets are deliberately equal halves of a small total.
 */
const PUBLISHED_CACHE_MAX_SETS = 32;
const PUBLISHED_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const publishedFeatureCache = new BoundaryLruCache<readonly LoadedBoundaryFeature[]>(
  PUBLISHED_CACHE_MAX_SETS,
  PUBLISHED_CACHE_MAX_BYTES,
);

/** Published files are read and parsed one at a time, whoever asks. */
const publishedLoads = new WorkSlots(1);

/**
 * Forget every outline held in memory. No write path needs it: a published file never changes under its
 * slug, and an outline is kept together with the time of its last change. For tests that put another
 * file under the same slug.
 */
export function invalidateBoundarySetCache(): void {
  outlineCache.clear();
  publishedFeatureCache.clear();
}

/**
 * A fixed order for the areas of a layer.
 *
 * Hand-drawn polygons overlap, and the matcher takes the first area that contains the point. With
 * no defined order, "first" is whatever Postgres returned or whatever order the file happened to
 * list, which can change between runs — so the same household could land in one ward today and the
 * neighbouring one tomorrow, with nothing in the data changed. Sorting by name and then by code
 * makes the answer the same every time. Overlaps are then surfaced honestly through the validation
 * counts rather than resolved silently.
 *
 * The comparison is on code points rather than `localeCompare`, because a locale collation can
 * differ between Node builds and ICU versions, which would reintroduce exactly the instability this
 * exists to remove.
 */
export function compareAreas(a: BoundaryAreaName, b: BoundaryAreaName): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  const aCode = a.code ?? '';
  const bCode = b.code ?? '';
  if (aCode !== bCode) return aCode < bCode ? -1 : 1;
  return 0;
}

/**
 * The geometry check for checksum-verified published files.
 *
 * These bytes already passed the SHA-256 the catalog records, which vouches that they are exactly
 * what the preparation script produced — so running the per-vertex Zod schema over a national map
 * (hundreds of thousands of positions) re-verifies the script's output on the shared event loop,
 * for seconds, on every cache miss. This checks only what the matcher and the bbox pass index into:
 * a recognised type and an array where the rings belong. Stored outlines keep the full check
 * (`isBoundaryGeometry`) because their rows come from user uploads.
 */
function isChecksummedGeometry(value: unknown): value is BoundaryGeometryType {
  if (typeof value !== 'object' || value === null) return false;
  const geometry = value as { type?: unknown; coordinates?: unknown };
  return (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') && Array.isArray(geometry.coordinates);
}

/** Lowercase hex SHA-256, the same form the catalog records and the conversion script writes. */
function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The bytes of one published file, from the first source that supplies them intact.
 *
 * A local file whose checksum does not match is skipped rather than fatal: a stale copy in a
 * mounted directory should not stop the correct file being fetched from storage. A storage file
 * whose checksum does not match is fatal for that layer, because there is nowhere left to look and
 * matching households against unverified boundaries is worse than matching them against none.
 */
async function readPublishedFile(entry: PublishedBoundaryEntry): Promise<Buffer | null> {
  for (const dir of boundaryAssetCandidates()) {
    const filePath = path.join(dir, `${entry.slug}.geojson`);
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(filePath);
    } catch {
      continue; // Not in this directory — try the next candidate.
    }
    const digest = sha256Of(bytes);
    if (digest === entry.sha256) return bytes;
    logger.error(
      { slug: entry.slug, filePath, expected: entry.sha256, actual: digest },
      'Local boundary file does not match the checksum the catalog records for it, and was skipped',
    );
  }

  const key = publishedBoundaryStorageKey(entry.slug);
  let bytes: Buffer;
  try {
    bytes = await catalogStorage().download(key);
  } catch (err) {
    logger.error({ err, slug: entry.slug, key }, 'Failed to download the published boundary file from storage');
    return null;
  }

  const digest = sha256Of(bytes);
  if (digest !== entry.sha256) {
    logger.error(
      { slug: entry.slug, key, expected: entry.sha256, actual: digest },
      'Published boundary file in storage does not match the checksum the catalog records for it, and was refused',
    );
    return null;
  }
  return bytes;
}

/**
 * Turn a published file's bytes into named areas.
 *
 * Returns null — never an empty list — when the bytes cannot be read as a FeatureCollection or when
 * the collection has entries but none of them yielded a usable geometry. An empty list is a real,
 * cacheable answer ("this map has no areas") that a re-match is allowed to store by deleting every
 * household's rows for the map. A checksum only vouches that these are the bytes the preparation
 * script produced — not that the script produced something readable — so a corrupt-but-checksum-valid
 * file must land on the "could not be consulted" side of that contract.
 */
function parsePublishedFeatures(entry: PublishedBoundaryEntry, bytes: Buffer): LoadedBoundaryFeature[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    logger.error({ err, slug: entry.slug }, 'Published boundary file is not valid JSON');
    return null;
  }

  const collection = parsed as { features?: unknown };
  if (!Array.isArray(collection.features)) {
    logger.error({ slug: entry.slug }, 'Published boundary file is not a GeoJSON FeatureCollection');
    return null;
  }

  const nameKey = entry.nameProperty;
  const codeKey = entry.codeProperty ?? 'code';
  const features: LoadedBoundaryFeature[] = [];
  for (const [index, item] of collection.features.entries()) {
    if (typeof item !== 'object' || item === null) continue;
    const feature = item as { properties?: unknown; geometry?: unknown };
    if (!isChecksummedGeometry(feature.geometry)) {
      logger.warn({ describe: `${entry.slug}[${index}]` }, 'Boundary feature has unreadable geometry and was skipped');
      continue;
    }
    const geometry = feature.geometry;
    const properties = (
      typeof feature.properties === 'object' && feature.properties !== null ? feature.properties : {}
    ) as Record<string, unknown>;
    const name = properties[nameKey];
    const code = properties[codeKey];
    features.push({
      name: typeof name === 'string' && name.trim() ? name.trim() : `Area ${index + 1}`,
      code: typeof code === 'string' && code.trim() ? code.trim() : null,
      bbox: boundaryBBoxOf(geometry),
      geometry,
    });
  }
  if (collection.features.length > 0 && features.length === 0) {
    logger.error(
      { slug: entry.slug, entries: collection.features.length },
      'Published boundary file has features but none carried a usable geometry — treating the map as unconsultable',
    );
    return null;
  }
  return features;
}

/**
 * Backend two: published reference data, read from a file rather than from rows.
 *
 * 343 Canadian ridings and 435 congressional districts are never edited and are versioned as a
 * whole, so they do not belong in a table a person browses. One GeoJSON FeatureCollection per
 * catalog entry, named after the entry's slug, is the whole format.
 *
 * The result is shared by every workspace holding this slug, so it is frozen: a caller that mutated
 * it would be mutating every other workspace's copy of the same national map.
 *
 * Returns null — not an empty list — when the file could not be read at all: the catalog does not
 * publish the slug, no copy was found locally or in storage, the download failed, or the bytes did
 * not match their checksum. The distinction is load-bearing. An empty list means "this map placed
 * this household in none of its areas", which is a real answer a re-match is allowed to store. Null
 * means "this map could not be consulted", and the caller must leave the household's existing area
 * for this map alone — a storage hiccup must not erase every household's riding.
 */
export async function loadPublishedFeatures(slug: string): Promise<readonly LoadedBoundaryFeature[] | null> {
  const entry = findPublishedBoundary(slug);
  if (!entry) {
    // Deliberately loud. A row naming a slug the catalog no longer publishes would otherwise match
    // nothing at all, which reads exactly like "this address is in no district".
    logger.warn({ slug }, 'A boundary set names a published map that is not in this release’s catalog');
    return null;
  }

  const cached = publishedFeatureCache.get(slug, entry.sha256);
  if (cached) return cached;
  // Asked again when it is this caller's turn: the one before may have read the same map.
  return publishedLoads.run(async () => publishedFeatureCache.get(slug, entry.sha256) ?? readPublishedMap(entry));
}

async function readPublishedMap(entry: PublishedBoundaryEntry): Promise<readonly LoadedBoundaryFeature[] | null> {
  const bytes = await readPublishedFile(entry);
  if (bytes === null) return null;

  const features = parsePublishedFeatures(entry, bytes);
  // Null is deliberately not cached: a transient bad copy in storage must not pin "unconsultable"
  // until the process restarts — the next read retries the download.
  if (features === null) return null;
  features.sort(compareAreas);
  const frozen: readonly LoadedBoundaryFeature[] = Object.freeze(features);
  // Sized from the file's own byte length: re-serializing the parsed features just to measure
  // them would cost a full JSON.stringify of a national map on the event loop per cache miss.
  publishedFeatureCache.put(entry.slug, entry.sha256, frozen, bytes.length * FILE_BYTES_TO_HEAP_FACTOR);
  return frozen;
}

/** True when the point is outside the area's bounding box — four comparisons instead of a ray cast. */
export function outsideBBox(lng: number, lat: number, bbox: BoundaryBBoxType): boolean {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return lng < minLng || lng > maxLng || lat < minLat || lat > maxLat;
}

/**
 * True when the point is inside this area.
 *
 * The bounding box is tested first, and that is the whole performance story. The previous matcher
 * ran a full ray cast over every ring of every feature with no pre-filter, which was fine for the
 * three placeholder rectangles it shipped with and is not fine for 435 congressional districts or
 * tens of thousands of precincts. Four comparisons reject almost every candidate.
 *
 * The GeoJSON position tuples pass straight into the ray-cast helpers: a `[number, number]` is a
 * `number[]`, so no conversion or cast is involved.
 */
export function featureContainsPoint(lat: number, lng: number, feature: LoadedBoundaryFeature): boolean {
  if (outsideBBox(lng, lat, feature.bbox)) return false;
  const { geometry } = feature;
  return geometry.type === 'Polygon'
    ? isPointInPolygon(lng, lat, geometry.coordinates)
    : isPointInMultiPolygon(lng, lat, geometry.coordinates);
}
