/**
 * Reads which backend modules import which (and which modules `lib` imports), for the baseline of `local/no-new-cross-module-import`.
 *
 *   node tools/eslint-rules/module-import-pairs.cjs            print the pairs the code has now
 *   node tools/eslint-rules/module-import-pairs.cjs --write    rewrite the baseline from them
 *
 * `--write` exists to REMOVE pairs after imports were untangled. Do not use it to accept a new
 * pair the lint rule rejected.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { crossModuleImport } = require('./rules/no-new-cross-module-import.cjs');

const REPO_ROOT = path.resolve(__dirname, '../..');
const SCANNED_DIRS = ['modules', 'lib'].map((dir) => path.join(REPO_ROOT, 'apps/backend/src/app', dir));
const BASELINE_FILE = path.join(REPO_ROOT, 'apps/backend/module-import-baseline.json');

// `from '…'`, `import '…'` and `import('…')`.
const IMPORT_SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [full] : [];
  });
}

/** `{ fromModule: [toModule, …] }`, both sorted, for the imports the code has now. */
function currentModuleImportPairs() {
  const pairs = new Map();
  for (const file of SCANNED_DIRS.flatMap(sourceFiles)) {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(IMPORT_SPECIFIER)) {
      const found = crossModuleImport(file, match[1]);
      if (!found) continue;
      if (!pairs.has(found.from)) pairs.set(found.from, new Set());
      pairs.get(found.from).add(found.to);
    }
  }
  return Object.fromEntries([...pairs.keys()].sort().map((from) => [from, [...pairs.get(from)].sort()]));
}

module.exports = { BASELINE_FILE, currentModuleImportPairs };

if (require.main === module) {
  const pairs = currentModuleImportPairs();
  const json = `${JSON.stringify(pairs, null, 2)}\n`;
  if (process.argv.includes('--write')) {
    fs.writeFileSync(BASELINE_FILE, json);
    console.log(`Wrote ${path.relative(REPO_ROOT, BASELINE_FILE)}`);
  } else {
    process.stdout.write(json);
  }
}
