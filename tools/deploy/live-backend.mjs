#!/usr/bin/env node
/**
 * Prints the commit of the back end that production runs, or nothing when that is not known:
 *
 *   node tools/deploy/live-backend.mjs
 *
 * The last release does not tell: it may have published only the website or the front end.
 */
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const HEALTH_URL = 'https://api.pplcrm.com/healthz';
const ATTEMPTS = 3;
const TIMEOUT_MS = 10_000;

/** Empty when production does not answer, or answers without a full commit. */
export async function liveBackendCommit(get = fetch) {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      // A 503 (no database) names the commit too.
      const response = await get(HEALTH_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const { build } = await response.json();
      if (typeof build === 'string' && /^[0-9a-f]{40}$/.test(build)) return build;
    } catch (error) {
      process.stderr.write(`${HEALTH_URL}, attempt ${attempt}: ${error}\n`);
    }
  }
  return '';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${await liveBackendCommit()}\n`);
}
