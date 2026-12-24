import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { PUBLISHED_BOUNDARY_ENTRIES } from '@common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../../../../..');
const TSX = pathToFileURL(path.join(ROOT, 'node_modules/tsx/dist/loader.mjs')).href;
const CATALOG = 'libs/common/src/lib/boundaries/catalog/catalog.entries.ts';
const SCRIPT_TIMEOUT_MS = 60_000;
const REBUILT = 'ca-prov-ab-2019';

/** What the stand-in for mapshaper writes: one area. */
const MAP =
  '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"A","code":"1"},' +
  '"geometry":{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]]]}}]}';

/**
 * Runs the real `npm run boundary-catalog -- build` in a scratch folder. The downloads are already
 * there, and a stand-in takes the place of mapshaper, so nothing uses the network.
 */
describe('boundary-catalog build', { timeout: SCRIPT_TIMEOUT_MS }, () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'boundary-catalog-'));
    mkdirSync(path.join(folder, path.dirname(CATALOG)), { recursive: true });
    const downloads = path.join(folder, '.boundary-catalog/downloads');
    mkdirSync(downloads, { recursive: true });
    for (const { slug } of PUBLISHED_BOUNDARY_ENTRIES) {
      for (const ext of ['.zip', '.geojson', '.json', '.kml']) writeFileSync(path.join(downloads, slug + ext), 'x');
    }
    const bin = path.join(folder, 'bin');
    mkdirSync(bin);
    // The output file is the argument after `-o`.
    writeFileSync(
      path.join(bin, 'npx'),
      `#!/bin/sh\nwhile [ "$1" != "-o" ]; do shift; done\nprintf '%s' '${MAP}' > "$2"\n`,
    );
    chmodSync(path.join(bin, 'npx'), 0o755);
  });

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  /** The entries of the generated file, as `slug → [number of areas, replaced by]`. */
  function build(...args: string[]): Record<string, [number, string | null]> {
    const script = path.join(ROOT, 'scripts/boundary-catalog.ts');
    const run = spawnSync(process.execPath, ['--import', TSX, script, 'build', ...args], {
      cwd: folder,
      env: {
        ...process.env,
        TSX_TSCONFIG_PATH: path.join(ROOT, 'tsconfig.base.json'),
        PATH: `${path.join(folder, 'bin')}:${process.env['PATH'] ?? ''}`,
      },
      encoding: 'utf8',
      timeout: SCRIPT_TIMEOUT_MS,
    });
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);

    const written = readFileSync(path.join(folder, CATALOG), 'utf8');
    const entries = [
      ...written.matchAll(/"slug": "([^"]+)"[\s\S]*?"featureCount": (\d+)[\s\S]*?"supersededBy": (?:null|"([^"]+)")/g),
    ];
    return Object.fromEntries(entries.map(([, slug, count, by]) => [slug, [Number(count), by ?? null]]));
  }

  it('lists every map after a full build', () => {
    expect(Object.keys(build())).toEqual(PUBLISHED_BOUNDARY_ENTRIES.map((entry) => entry.slug));
  });

  // G5-9: the file was written with only the rebuilt map, so all others left the catalog.
  it('replaces one map with --only and keeps the others as they are', () => {
    const expected = PUBLISHED_BOUNDARY_ENTRIES.map((entry) => [
      entry.slug,
      [entry.slug === REBUILT ? 1 : entry.featureCount, entry.supersededBy],
    ]);
    expect(Object.entries(build('--only', REBUILT))).toEqual(expected);
  });
});
