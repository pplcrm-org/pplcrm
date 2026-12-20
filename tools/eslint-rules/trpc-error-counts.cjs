/**
 * Counts `new TRPCError(...)` per backend module and job file, for the baseline of `local/no-new-raw-trpc-error`.
 *
 *   node tools/eslint-rules/trpc-error-counts.cjs            print the counts the code has now
 *   node tools/eslint-rules/trpc-error-counts.cjs --write    rewrite the baseline from them
 *
 * `--write` exists to LOWER the numbers after call sites were converted to `AppError` subclasses.
 * Do not use it to accept a `new TRPCError` the lint rule rejected.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { parse } = require('@typescript-eslint/parser');

const { baselineKey, isRawTrpcError } = require('./rules/no-new-raw-trpc-error.cjs');

const REPO_ROOT = path.resolve(__dirname, '../..');
const SCANNED_DIRS = ['modules', 'jobs'].map((dir) => path.join(REPO_ROOT, 'apps/backend/src/app', dir));
const BASELINE_FILE = path.join(REPO_ROOT, 'apps/backend/trpc-error-baseline.json');

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

/** How many nodes below `node` the lint rule would count. Parsed, so a mention in a comment or a string is not counted. */
function countRawTrpcErrors(node) {
  if (!node || typeof node.type !== 'string') return 0;
  let count = isRawTrpcError(node) ? 1 : 0;
  for (const [field, value] of Object.entries(node)) {
    if (field === 'parent') continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof child === 'object') count += countRawTrpcErrors(child);
    }
  }
  return count;
}

/** `{ pathBelowSrcApp: count }`, sorted by path, for every checked file that has at least one. */
function currentTrpcErrorCounts() {
  const counts = {};
  for (const file of SCANNED_DIRS.flatMap(sourceFiles).sort()) {
    const key = baselineKey(file);
    if (!key) continue;
    const code = fs.readFileSync(file, 'utf8');
    // Parsing every file takes seconds; most never mention the class.
    if (!code.includes('TRPCError')) continue;
    const count = countRawTrpcErrors(parse(code, { range: false, loc: false }));
    if (count > 0) counts[key] = count;
  }
  return counts;
}

module.exports = { BASELINE_FILE, currentTrpcErrorCounts };

if (require.main === module) {
  const counts = currentTrpcErrorCounts();
  const json = `${JSON.stringify(counts, null, 2)}\n`;
  if (process.argv.includes('--write')) {
    fs.writeFileSync(BASELINE_FILE, json);
    console.log(`Wrote ${path.relative(REPO_ROOT, BASELINE_FILE)}`);
  } else {
    process.stdout.write(json);
  }
}
