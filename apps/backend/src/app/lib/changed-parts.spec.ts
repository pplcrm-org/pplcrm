import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { neededFor } from '../../../../../tools/deploy/changed-parts.mjs';

/**
 * tools/deploy/changed-parts.mjs decides which tests a pull request runs. A wrong rule leaves out the test
 * that a change breaks, and the defect is found only by the release.
 */

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    // Without the GIT_ variables that a hook sets: they would point git at another repository.
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });

const EVERYTHING = neededFor(['a-file-nobody-knows.txt']);

describe('neededFor', () => {
  it('runs everything for a file without a rule, whatever else changed', () => {
    expect([...EVERYTHING.tests].sort()).toEqual(
      ['backend', 'common', 'companion', 'edge-workers', 'frontend', 'uxcommon', 'website'].sort(),
    );
    expect(EVERYTHING).toMatchObject({ builds: ['backend', 'frontend', 'companion', 'website'], e2e: true });
    for (const file of [
      'libs/common/src/index.ts',
      'package-lock.json',
      'nx.json',
      '.github/workflows/verify.yml',
      'tools/deploy/changed-parts.mjs',
      'libs/uxcommon/src/styles/themes.css',
    ]) {
      expect(neededFor([file, 'apps/website/src/main.ts'])).toEqual(EVERYTHING);
    }
  });

  it('runs only the website for a change of the website', () => {
    expect(neededFor(['apps/website/src/app/page.html', 'docs/TESTING.md'])).toEqual({
      tests: ['website'],
      builds: ['website'],
      e2e: false,
      code: true,
    });
  });

  it('does not run the tests of the backend for a change of the CRM, nor the other way round', () => {
    const crm = neededFor(['apps/frontend/src/app/app.html']);
    expect(crm.tests).toContain('frontend');
    expect(crm.tests).not.toContain('backend');
    const backend = neededFor(['apps/backend/src/main.ts']);
    expect(backend.tests).toEqual(['backend']);
    expect(backend.builds).toEqual(['backend', 'frontend']);
    expect(neededFor(['apps/frontend/src/app/app.html', 'apps/backend/src/main.ts']).tests).toEqual(
      expect.arrayContaining(['frontend', 'backend']),
    );
  });

  it('runs no test for texts, but does for a text inside the source of an app', () => {
    expect(neededFor(['CLAUDE.md', 'apps/backend/STRUCTURE.md', '.claude/skills/a/SKILL.md'])).toEqual({
      tests: [],
      builds: [],
      e2e: false,
      code: false,
    });
    expect(neededFor(['apps/website/src/legal/terms.md']).tests).toEqual(['website']);
  });
});

/** What a source file imports, and whether only types: `import type` is gone in the compiled code. */
function importsOf(source: string): { id: string; typesOnly: boolean }[] {
  const pattern =
    /\b(?:import|export)\b(\s+type\b)?[^'"`;()]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g;
  return [...source.matchAll(pattern)].map((match) => ({
    id: match[2] ?? match[3] ?? '',
    typesOnly: match[1] !== undefined,
  }));
}

describe('the rules against the imports in the code', () => {
  const { paths } = JSON.parse(readFileSync(path.join(ROOT, 'tsconfig.base.json'), 'utf8')).compilerOptions as {
    paths: Record<string, string[]>;
  };
  const resolve = (id: string, file: string): string | undefined => {
    if (id.startsWith('.')) return path.join(path.dirname(file), id);
    for (const [alias, [target = '']] of Object.entries(paths)) {
      const start = alias.replace('*', '');
      if (alias.endsWith('*') ? id.startsWith(start) : id === alias) {
        return path.normalize(target.replace('*', id.slice(start.length)));
      }
    }
    return undefined;
  };
  /** The project of a file, by the name that its tests have. */
  const partOf = (file: string): string =>
    file.startsWith('infra/') ? 'edge-workers' : (/^(?:apps|libs)\/([\w-]+)\//.exec(file)?.[1] ?? file);

  it('test and build every part that uses the changed one', { timeout: 60_000 }, () => {
    const files = git(ROOT, 'ls-files', '-z', '--', 'apps/*.ts', 'libs/*.ts', 'infra/*.ts').split('\0');
    const missing = new Set<string>();
    let crossings = 0;
    for (const file of files.filter((name) => name !== '' && existsSync(path.join(ROOT, name)))) {
      const user = partOf(file);
      for (const { id, typesOnly } of importsOf(readFileSync(path.join(ROOT, file), 'utf8'))) {
        const target = resolve(id, file);
        if (target === undefined || partOf(target) === user) continue;
        crossings++;
        const needed = neededFor([`${target}.ts`]);
        const tested = user === 'frontend-e2e' ? needed.e2e : needed.tests.includes(user);
        if (!typesOnly && !tested) missing.add(`${file} uses ${target}: test ${user}`);
        if (EVERYTHING.builds.includes(user) && !file.endsWith('.spec.ts') && !needed.builds.includes(user)) {
          missing.add(`${file} uses ${target}: build ${user}`);
        }
      }
    }
    expect(crossings).toBeGreaterThan(500);
    expect([...missing]).toEqual([]);
  });
});

describe('the command', () => {
  const SCRIPT = path.join(ROOT, 'tools/deploy/changed-parts.mjs');

  it('compares with the commit where the work left the branch, and without a branch answers everything', () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'changed-parts-'));
    try {
      const write = (file: string): void => {
        mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(repo, file), String(Math.random()));
        git(repo, 'add', '-A');
        git(repo, 'commit', '-q', '--no-verify', '-m', file);
      };
      const run = (...args: string[]): string =>
        execFileSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: 'utf8' });
      git(repo, 'init', '-q', '-b', 'main');
      write('package.json');
      git(repo, 'checkout', '-q', '-b', 'change');
      write('apps/website/src/main.ts');
      git(repo, 'checkout', '-q', 'main');
      write('apps/backend/src/main.ts');
      git(repo, 'checkout', '-q', 'change');

      expect(run('main').trim().split('\n')).toEqual([
        'code=true',
        'backend=false',
        'frontend=false',
        'frontend_styles=false',
        'short=website',
        'short_with_coverage=',
        'builds=website',
        'e2e=false',
      ]);
      expect(run().trim().split('\n')).toEqual([
        'code=true',
        'backend=true',
        'frontend=true',
        'frontend_styles=false',
        'short=website,edge-workers',
        'short_with_coverage=common,uxcommon,companion',
        'builds=backend,frontend,companion,website',
        'e2e=true',
      ]);
      expect(() => run('no-such-branch')).toThrow();
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
