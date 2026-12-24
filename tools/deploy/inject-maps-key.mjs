#!/usr/bin/env node
/**
 * Writes the browser Google Maps key into the built volunteer companion and renames the scripts it changes.
 *
 *   K=<the key> node tools/deploy/inject-maps-key.mjs <folder with the built site>
 *
 * The build cannot read the key, so it leaves the text __PPLCRM_MAPS_KEY__ in its scripts. The names of
 * the scripts contain a hash of their content, and the companion's service worker (apps/companion/src/sw.js)
 * never fetches a name again that it already has. With the old names a phone would keep the old key. So
 * every script with the key gets a name that depends on the key, and so does every script that names a
 * renamed one. The same build with the same key always gives the same names.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import process from 'node:process';

const PLACEHOLDER = '__PPLCRM_MAPS_KEY__';
/** `chunk-HASH.js`: the hash has 8 characters, as sw.js expects. */
const HASHED_SCRIPT = /^(.+-)[\w-]{8}(\.js)$/;
const HASH_LENGTH = 8;

const key = process.env.K;
const [folder] = process.argv.slice(2);
if (!key || !folder) throw new Error('Usage: K=<key> inject-maps-key.mjs <folder>');

/** Path → text of every file that can hold the key or name a script. */
const texts = new Map(
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(?:js|html|css)$/.test(name))
    .map((name) => join(folder, name))
    .map((path) => [path, readFileSync(path, 'utf8')]),
);

/** Old file name → new file name. */
const renamed = new Map();
const names = (text) => [...renamed.keys()].some((name) => text.includes(name));

let before;
do {
  before = renamed.size;
  for (const [path, text] of texts) {
    const name = basename(path);
    const parts = HASHED_SCRIPT.exec(name);
    if (!parts || renamed.has(name)) continue;
    if (!text.includes(PLACEHOLDER) && !names(text)) continue;
    const hash = createHash('sha256').update(`${name}\n${key}`).digest('hex').slice(0, HASH_LENGTH);
    renamed.set(name, `${parts[1]}${hash}${parts[2]}`);
  }
} while (renamed.size > before);

let withKey = 0;
for (const [path, text] of texts) {
  if (text.includes(PLACEHOLDER)) withKey++;
  let next = text.replaceAll(PLACEHOLDER, () => key);
  for (const [from, to] of renamed) next = next.replaceAll(from, to);
  if (next !== text) writeFileSync(path, next);
  const newName = renamed.get(basename(path));
  if (newName) renameSync(path, join(dirname(path), newName));
}
process.stdout.write(`Wrote the maps key into ${withKey} file(s) and renamed ${renamed.size} script(s) in ${folder}\n`);
