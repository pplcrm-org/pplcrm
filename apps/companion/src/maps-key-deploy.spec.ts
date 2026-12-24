import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Runs the real tools/deploy/inject-maps-key.mjs, which deploy.yml runs on the built companion.
 * The service worker (sw.js) keeps files by name, so a script with another key needs another name.
 */

const SCRIPT = resolve(import.meta.dirname, '../../../tools/deploy/inject-maps-key.mjs');
const PLACEHOLDER = '__PPLCRM_MAPS_KEY__';

/** `main` names the script with the key, and the script with the key names one that names it back. */
const BUILD: Record<string, string> = {
  'index.html': '<link href="styles-AAAAAAAA.css"><script src="main-BBBBBBBB.js"></script>',
  'main-BBBBBBBB.js': 'import("./chunk-C_C-CCCC.js");import("./chunk-EEEEEEEE.js")',
  'chunk-C_C-CCCC.js': `import"./chunk-DDDDDDDD.js";export const key="${PLACEHOLDER}"`,
  'chunk-DDDDDDDD.js': 'import"./chunk-C_C-CCCC.js"',
  'chunk-EEEEEEEE.js': 'export const other=1',
  'styles-AAAAAAAA.css': 'body{}',
  'sw.js': '// the service worker',
};

describe('writing the maps key into the built companion', () => {
  let folders: string[];

  beforeEach(() => (folders = []));
  afterEach(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

  function deploy(key: string): Record<string, string> {
    const folder = mkdtempSync(join(tmpdir(), 'maps-key-'));
    folders.push(folder);
    for (const [name, text] of Object.entries(BUILD)) writeFileSync(join(folder, name), text);
    const run = spawnSync(process.execPath, [SCRIPT, folder], { env: { ...process.env, K: key }, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    return Object.fromEntries(readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), 'utf8')]));
  }

  const scriptWith = (files: Record<string, string>, text: string) =>
    Object.keys(files).filter((name) => files[name]?.includes(text));

  it('writes the key, also one with characters that a replacement could read as a command', () => {
    const files = deploy('key-$&-one');
    expect(scriptWith(files, '"key-$&-one"')).toHaveLength(1);
    expect(scriptWith(files, PLACEHOLDER)).toEqual([]);
  });

  it('gives the script with the key, and the scripts that lead to it, other names for another key', () => {
    const one = Object.keys(deploy('key-one'));
    const two = Object.keys(deploy('key-two'));
    expect(one.filter((name) => two.includes(name))).toEqual([
      'chunk-EEEEEEEE.js',
      'index.html',
      'styles-AAAAAAAA.css',
      'sw.js',
    ]);
    expect(Object.keys(deploy('key-one'))).toEqual(one);
  });

  it('leaves no name of a file that does not exist, and only names that the service worker recognizes', () => {
    const files = deploy('key-one');
    const named = Object.values(files).flatMap(
      (text) => text.match(/(?:main|chunk|styles)-[\w-]{8}\.(?:js|css)/g) ?? [],
    );
    expect(named).toHaveLength(6);
    expect(named.filter((name) => !(name in files))).toEqual([]);
  });
});
