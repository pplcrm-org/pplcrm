#!/usr/bin/env node
/**
 * Says what a release publishes, as lines for $GITHUB_OUTPUT:
 *
 *   node tools/deploy/release-parts.mjs "<choice>" [--check]
 *
 * deploy.yml runs this first, with the choice made under "Run workflow". The choices there must be the
 * names in CHOICES; `release-parts.spec.ts` in the backend compares them.
 *
 * With `--check` it stops a release of the front end alone while main has back-end or shared code that
 * production does not run yet. A back end drops fields it does not know without an error, so newer apps on
 * an older back end can lose data. The other way round is safe.
 */
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { liveBackendCommit } from './live-backend.mjs';

/** The front end is the CRM app, the public forms site and the volunteer app. */
export const CHOICES = {
  everything: { backend: true, frontend: true, website: true },
  website: { backend: false, frontend: false, website: true },
  'front end': { backend: false, frontend: true, website: false },
  'back end': { backend: true, frontend: false, website: false },
  'front end and back end': { backend: true, frontend: true, website: false },
};

/** What a release of `choice` publishes, and the projects it must build. */
export function partsOf(choice) {
  if (!Object.hasOwn(CHOICES, choice)) {
    throw new Error(`"${choice}" is not one of: ${Object.keys(CHOICES).join(', ')}.`);
  }
  const { backend, frontend, website } = CHOICES[choice];
  const builds = [
    ...(backend ? ['backend'] : []),
    ...(frontend ? ['frontend', 'companion'] : []),
    ...(website ? ['website'] : []),
  ];
  return { backend, frontend, website, builds: builds.join(',') };
}

/** Whether the front end can depend on a change of this file being live in the back end. */
export function changesBackend(file) {
  if (/\.(md|spec\.ts)$/.test(file)) return false;
  // The back end does not use the help articles.
  if (file.startsWith('libs/common/src/lib/help/')) return false;
  return file.startsWith('apps/backend/') || file.startsWith('libs/common/');
}

/** The files of the back end that differ between the commit `live` and this one. */
function unpublishedBackendFiles(live) {
  const args = ['diff', '--name-only', '--no-renames', '-z', live, 'HEAD'];
  const { error, status, stdout, stderr } = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (error) throw error;
  if (status !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr.trim()}`);
  return stdout.split('\0').filter((file) => file !== '' && changesBackend(file));
}

/** Why the front end cannot be published alone, or undefined when it can. `live` is empty when not known. */
export function reasonToStop(live, findFiles = unpublishedBackendFiles) {
  const instead = 'Choose "front end and back end" instead.';
  if (!live) return `Could not find out which back end production runs. ${instead}`;
  const files = findFiles(live);
  if (files.length === 0) return undefined;
  const shown = files.slice(0, 20).join('\n  ');
  return `Production does not run this back-end or shared code yet. ${instead}\n  ${shown}\n  (${files.length} in total)`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [choice = '', option] = process.argv.slice(2);
  const parts = partsOf(choice);
  if (option === '--check' && parts.frontend && !parts.backend) {
    const reason = reasonToStop(await liveBackendCommit());
    if (reason) {
      // On standard error: standard output goes to $GITHUB_OUTPUT.
      process.stderr.write(`::error::${reason}\n`);
      process.exit(1);
    }
  }
  for (const [name, value] of Object.entries(parts)) process.stdout.write(`${name}=${value}\n`);
}
