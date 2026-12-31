#!/usr/bin/env node
/**
 * Checks the names of the database migrations against a branch, `origin/main` unless another is named:
 *
 *   node tools/deploy/check-migration-names.mjs [branch]
 *
 * verify.yml runs this on every pull request, and in a release with the commit of the backend in production. Run it
 * yourself before a push straight to main (after `git fetch`), and after a `git revert`, to find out
 * earlier. Files that are not committed yet are checked too.
 *
 * Main is what production has run, or will run with the next release. The migration runner stops a release in two cases, and the other
 * checks see neither of them, because they start from an empty database:
 *
 * - a new migration sorts before one that has already run (a file brought back after it was removed from
 *   main is not new);
 * - a migration that has already run is gone or has another name. The one exception is a new baseline
 *   (see "Re-squashing" in the pplcrm-migrations skill), which changes schema.sql. A migration that came
 *   to main out of order may get a later name, with the same content: that is the repair when it stopped a
 *   release.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { basename } from 'node:path';
import process from 'node:process';

const FOLDER = 'apps/backend/src/app/_migrations';
const BASELINE = `${FOLDER}/schema.sql`;
const DEFAULT_BRANCH = 'origin/main';

/** Runs git and returns its answer. `alsoFine` lists exit codes that are an answer and not a failure. */
function git(args, alsoFine = []) {
  const { error, status, stdout, stderr } = spawnSync('git', args, { encoding: 'utf8' });
  if (error) throw error;
  if (status !== 0 && !alsoFine.includes(status)) throw new Error(`git ${args.join(' ')} failed: ${stderr.trim()}`);
  return { status, output: stdout.trim() };
}

/** The names the runner gives the migrations among `files`, in the order it runs them: by character code. */
function migrationNames(files) {
  return files
    .map((file) => basename(file))
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))
    .map((file) => file.slice(0, -'.ts'.length))
    .sort();
}

function namesIn(commit) {
  return migrationNames(git(['ls-tree', '--name-only', commit, `${FOLDER}/`]).output.split('\n'));
}

/**
 * Migrations that `branch` once had and has no longer. Production may have run them, and then no release
 * goes out until the file is back under its own name, whatever was added in the meantime.
 */
function namesRemovedFrom(branch) {
  const deletions = ['--first-parent', '--diff-merges=first-parent', '--no-renames', '--diff-filter=D'];
  return migrationNames(
    git(['log', ...deletions, '--format=', '--name-only', branch, '--', FOLDER]).output.split('\n'),
  );
}

/**
 * True when `name` sorted before a migration that `branch` already had when it was added. The runner
 * refuses such a migration if production had run the other one by then, and a later name is the repair.
 * It does not prove that the migration never ran: migrations that come to main in one push run together.
 */
function cameOutOfOrder(name, branch) {
  const additions = ['--first-parent', '--diff-merges=first-parent', '--no-renames', '--diff-filter=A', '--no-patch'];
  const file = `${FOLDER}/${name}.ts`;
  // The first time: a file that was brought back later has run.
  const added = git(['log', ...additions, '--format=%H', branch, '--', file])
    .output.split('\n')
    .at(-1);
  if (!added) return false;
  const parent = git(['rev-parse', '--verify', '--quiet', `${added}^`], [1]).output;
  const lastBefore = parent === '' ? undefined : namesIn(parent).at(-1);
  return lastBefore !== undefined && name < lastBefore;
}

/** True when a migration that is not in `commit` has exactly the content that `name` has there. */
function hasNewName(name, here, commit) {
  const before = namesIn(commit);
  const content = git(['rev-parse', `${commit}:${FOLDER}/${name}.ts`]).output;
  return here.some(
    (other) => !before.includes(other) && git(['hash-object', `${FOLDER}/${other}.ts`]).output === content,
  );
}

function findProblems(branch) {
  const onBranch = namesIn(branch);
  const last = onBranch.at(-1);
  if (last === undefined) throw new Error(`There are no migrations in ${FOLDER} on ${branch}`);

  const here = migrationNames(readdirSync(FOLDER));
  const tooEarly = here.filter((name) => !onBranch.includes(name) && name < last);
  const broughtBack = tooEarly.length > 0 ? namesRemovedFrom(branch) : [];
  const problems = tooEarly
    .filter((name) => !broughtBack.includes(name))
    .map((name) => `${name} is new, but sorts before ${last}, which is on ${branch}. Give it a later name.`);

  // Compared with the commit this work started from: what the branch received since is not removed here.
  const start = git(['merge-base', 'HEAD', branch]).output;
  const isNewBaseline = git(['diff', '--quiet', start, '--', BASELINE], [1]).status === 1;
  if (!isNewBaseline) {
    for (const name of namesIn(start)) {
      if (here.includes(name)) continue;
      const outOfOrder = cameOutOfOrder(name, start);
      if (outOfOrder && hasNewName(name, here, start)) continue;
      problems.push(
        `${name} is on ${branch}, and was removed or renamed here. Put the file back; to undo what it did, add a new migration.` +
          (outOfOrder
            ? ' If it stopped a release because it sorts too early, give it a later name and keep its content.'
            : ''),
      );
    }
  }
  return problems;
}

process.chdir(git(['rev-parse', '--show-toplevel']).output);
const branch = process.argv[2] ?? DEFAULT_BRANCH;
const problems = findProblems(branch);
if (problems.length > 0) {
  process.stderr.write(`These migrations would stop the next release:\n${problems.map((p) => `- ${p}\n`).join('')}`);
  process.exitCode = 1;
} else {
  process.stdout.write(`The migration names fit after those on ${branch}.\n`);
}
