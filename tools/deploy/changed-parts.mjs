#!/usr/bin/env node
/**
 * Says which tests and builds a change needs, as lines for $GITHUB_OUTPUT:
 *
 *   node tools/deploy/changed-parts.mjs [branch | --website]
 *
 * verify.yml runs this first. For a pull request it names the target branch, and gets what the files
 * changed since then can break. Without a branch, as for a release, the answer is everything.
 * With `--website`, for a release of the website alone, it is the website and the libraries it uses.
 *
 * A file that no rule below knows also means everything. `changed-parts.spec.ts` in the backend checks the
 * rules against the imports in the code. It cannot see a test that reads files of another part: add that here.
 */
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** In the order in which verify.yml names them. The last three have coverage limits. */
const SHORT_TESTS = ['website', 'edge-workers'];
const SHORT_TESTS_WITH_COVERAGE = ['common', 'uxcommon', 'companion'];
const APPS = ['backend', 'frontend', 'companion', 'website'];

const EVERYTHING = {
  tests: ['backend', 'frontend', ...SHORT_TESTS, ...SHORT_TESTS_WITH_COVERAGE],
  builds: APPS,
  e2e: true,
};
const WEBSITE_ALONE = { tests: ['website', 'common', 'uxcommon'], builds: ['website'], e2e: false };
const NOTHING = { tests: [], builds: [], e2e: false };

/** The first rule that fits a file decides. */
const RULES = [
  // Texts for developers. Inside a `src` folder a text may be part of an app.
  [/^(?!.*\/src\/).*\.md$/, NOTHING],
  [/^\.claude\//, NOTHING],
  // Compiled by deploy-infra.yml, and read by no test.
  [/^infra\/azure\//, NOTHING],
  [/^apps\/website\//, { tests: ['website'], builds: ['website'], e2e: false }],
  // Tests of `uxcommon` read the style sheets of both apps.
  [/^apps\/frontend\//, { tests: ['frontend', 'uxcommon'], builds: ['frontend'], e2e: true }],
  // `styles.spec.ts` of the CRM reads the templates of the volunteer app.
  [/^apps\/companion\//, { tests: ['companion', 'uxcommon', 'frontend-styles'], builds: ['companion'], e2e: true }],
  // The CRM is compiled against the types of the backend's procedures.
  [/^apps\/backend\//, { tests: ['backend'], builds: ['backend', 'frontend'], e2e: true }],
  [/^apps\/frontend-e2e\//, { tests: [], builds: [], e2e: true }],
  // Tests of the backend compare the colours of the emails with these.
  [
    /^libs\/uxcommon\/(?!src\/styles\/themes\.css$)/,
    {
      tests: ['uxcommon', 'frontend', 'companion', 'website'],
      builds: ['frontend', 'companion', 'website'],
      e2e: true,
    },
  ],
  // Tests of the backend send requests through the two Workers.
  [/^infra\/[\w-]+-edge\//, { tests: ['edge-workers', 'backend'], builds: [], e2e: false }],
];

/** What must run when `files` have changed. */
export function neededFor(files) {
  const needed = files.map((file) => RULES.find(([pattern]) => pattern.test(file))?.[1] ?? EVERYTHING);
  const tests = new Set(needed.flatMap((need) => need.tests));
  // The whole suite of the CRM contains it.
  if (tests.has('frontend')) tests.delete('frontend-styles');
  return {
    tests: [...tests],
    builds: APPS.filter((app) => needed.some((need) => need.builds.includes(app))),
    e2e: needed.some((need) => need.e2e),
    code: needed.some((need) => need !== NOTHING),
  };
}

/** The files that differ from the commit where this work left `branch`. A renamed file counts under both names. */
function filesChangedSince(branch) {
  const args = ['diff', '--name-only', '--no-renames', '-z', `${branch}...HEAD`];
  const { error, status, stdout, stderr } = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (error) throw error;
  if (status !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr.trim()}`);
  return stdout.split('\0').filter(Boolean);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argument = process.argv[2];
  const release = { ...(argument === '--website' ? WEBSITE_ALONE : EVERYTHING), code: true };
  const { tests, builds, e2e, code } =
    argument && argument !== '--website' ? neededFor(filesChangedSince(argument)) : release;
  const among = (names) => names.filter((name) => tests.includes(name)).join(',');
  const outputs = {
    code,
    backend: tests.includes('backend'),
    frontend: tests.includes('frontend'),
    frontend_styles: tests.includes('frontend-styles'),
    short: among(SHORT_TESTS),
    short_with_coverage: among(SHORT_TESTS_WITH_COVERAGE),
    builds: builds.join(','),
    e2e,
  };
  for (const [name, value] of Object.entries(outputs)) process.stdout.write(`${name}=${value}\n`);
}
