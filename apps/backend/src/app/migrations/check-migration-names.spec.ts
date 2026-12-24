import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(import.meta.dirname, '../../../../../tools/deploy/check-migration-names.mjs');
const VERIFY_WORKFLOW = path.resolve(import.meta.dirname, '../../../../../.github/workflows/verify.yml');
const FOLDER = 'apps/backend/src/app/_migrations';

/** The shell text of the step of verify.yml that chooses what to compare with and runs the check. */
function workflowStep(): string {
  const [, step = ''] = readFileSync(VERIFY_WORKFLOW, 'utf8').split('- name: Migration names fit after those');
  const [, run = ''] = step.split('        run: |\n');
  const lines = run.split('\n');
  const end = lines.findIndex((line) => line !== '' && !line.startsWith(' '.repeat(10)));
  return lines
    .slice(0, end)
    .map((line) => line.slice(10))
    .join('\n')
    .replace('tools/deploy/check-migration-names.mjs', SCRIPT);
}

/**
 * G1:R1 and G1:R3. The check that verify.yml runs on a pull request and on a push to main, against a
 * small repository of its own. The tests that build the database cannot see these mistakes: they start
 * from an empty one, where neither the order nor a missing file matters.
 */
describe('tools/deploy/check-migration-names.mjs', () => {
  let repo: string;

  // Without the GIT_ variables that a hook sets: they would point git at the real repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const git = (...args: string[]): void => {
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: repo,
      env,
      stdio: 'pipe',
    });
  };
  const write = (name: string, content = 'export {};\n'): void => writeFileSync(path.join(repo, FOLDER, name), content);
  const remove = (name: string): void => rmSync(path.join(repo, FOLDER, name));
  const commit = (message: string): void => {
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', message);
  };
  const check = (base = 'main'): { ok: boolean; output: string } => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, base], {
      cwd: repo,
      env,
      encoding: 'utf8',
    });
    return { ok: status === 0, output: `${stdout}${stderr}` };
  };

  beforeEach(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'migration-names-'));
    mkdirSync(path.join(repo, FOLDER), { recursive: true });
    git('init', '-q', '-b', 'main');
    for (const name of ['0001_baseline.ts', '2026-12-22-emails.ts', '2026-12-23-form-notify-team.ts', 'schema.sql']) {
      write(name);
    }
    commit('main');
    git('checkout', '-q', '-b', 'change');
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('accepts a change without a migration', () => {
    expect(check()).toMatchObject({ ok: true });
  });

  it('accepts a new migration that sorts after every one on main', () => {
    write('2026-12-23-import-offset.ts');
    commit('new migration');
    expect(check()).toMatchObject({ ok: true });
  });

  it('refuses a new migration that sorts before one on main, and names both', () => {
    write('2026-12-22-z-drop-indexes.ts');
    commit('new migration');
    const { ok, output } = check();
    expect(ok).toBe(false);
    expect(output).toContain('2026-12-22-z-drop-indexes');
    expect(output).toContain('2026-12-23-form-notify-team');
  });

  it('sees a new file before it is committed', () => {
    write('2026-12-22-z-drop-indexes.ts');
    expect(check().ok).toBe(false);
  });

  it('refuses a new migration when main received a later one after the branch was made', () => {
    write('2026-12-24-ours.ts');
    commit('ours');
    expect(check().ok).toBe(true);
    git('checkout', '-q', 'main');
    write('2026-12-25-theirs.ts');
    commit('theirs');
    git('checkout', '-q', 'change');
    const { ok, output } = check();
    expect(ok).toBe(false);
    expect(output).toContain('2026-12-25-theirs');
    // The branch did not remove it, it only does not have it yet.
    expect(output).not.toMatch(/removed/i);
  });

  it('orders names as the migration runner does, by character code', () => {
    write('2026-12-23-form-notify-team-Z.ts');
    commit('main has a capital');
    git('checkout', '-q', '-B', 'main');
    git('checkout', '-q', '-B', 'change');
    // A dictionary puts "a" before "Z"; the runner puts capitals first.
    write('2026-12-23-form-notify-team-a.ts');
    expect(check().ok).toBe(true);
  });

  it('ignores files that are not migrations', () => {
    write('2026-01-01-notes.md');
    write('2026-01-01-types.d.ts');
    expect(check().ok).toBe(true);
  });

  it('refuses a revert that removes or renames a migration on main', () => {
    remove('2026-12-23-form-notify-team.ts');
    write('2026-12-24-form-notify-team.ts');
    commit('revert');
    const { ok, output } = check();
    expect(ok).toBe(false);
    expect(output).toContain('2026-12-23-form-notify-team');
    expect(output).toMatch(/removed/i);
  });

  it('the revert steps in deploy/PROD-CHECKLIST.md undo the code and keep the migration', () => {
    const migration = '2026-12-24-faulty.ts';
    git('checkout', '-q', 'main');
    write(migration);
    writeFileSync(path.join(repo, 'code.ts'), 'faulty');
    commit('faulty');

    git('revert', '--no-commit', 'HEAD');
    expect(check().ok).toBe(false);
    git('restore', '--source=HEAD', '--staged', '--worktree', '--', FOLDER);
    expect(check().ok).toBe(true);
    expect(readdirSync(path.join(repo, FOLDER))).toContain(migration);
    expect(existsSync(path.join(repo, 'code.ts'))).toBe(false);
  });

  // The repair that deploy/PROD-CHECKLIST.md gives when a removal has reached main. Another name would not
  // help: the database knows the old one.
  it('accepts a migration that is brought back after it was removed from main', () => {
    git('checkout', '-q', 'main');
    remove('2026-12-22-emails.ts');
    commit('faulty revert');
    git('checkout', '-q', '-B', 'change');
    write('2026-12-22-emails.ts');
    commit('bring it back');
    expect(check()).toMatchObject({ ok: true });

    write('2026-12-22-other.ts');
    const { ok, output } = check();
    expect(ok).toBe(false);
    expect(output).toContain('2026-12-22-other');
    expect(output).not.toContain('2026-12-22-emails');
  });

  it('accepts removed migrations when the baseline is made anew', () => {
    remove('2026-12-23-form-notify-team.ts');
    write('schema.sql', '-- a new dump\n');
    commit('squash');
    expect(check().ok).toBe(true);
  });

  // The way out after an early name reached main and stopped the release. The file never ran, because the
  // runner refused it, so this is not the removal of a migration that has run.
  it('accepts a later name for a migration that came to main out of order', () => {
    git('checkout', '-q', 'main');
    write('2026-12-22-z-drop-indexes.ts');
    commit('early name');
    remove('2026-12-22-z-drop-indexes.ts');
    write('2026-12-24-drop-indexes.ts');
    commit('later name');
    expect(check('HEAD^')).toMatchObject({ ok: true });
  });

  // Commits that reach main in one push run together, in the order of their names, so an earlier name in a
  // later commit does not show that the file never ran.
  it('refuses the removal of a migration that came to main out of order when no new one replaces it', () => {
    git('checkout', '-q', 'main');
    write('2026-12-22-receipts.ts');
    commit('second commit of the same push');
    git('checkout', '-q', '-B', 'change');
    remove('2026-12-22-receipts.ts');
    commit('faulty revert');
    const { ok, output } = check();
    expect(ok).toBe(false);
    expect(output).toContain('2026-12-22-receipts');
    expect(output).toContain('give it a later name');
    // Another new migration does not replace it.
    write('2026-12-24-other.ts', 'export const other = 1;\n');
    expect(check().ok).toBe(false);
  });

  it('refuses the removal of a migration that was removed and brought back before', () => {
    git('checkout', '-q', 'main');
    remove('2026-12-22-emails.ts');
    commit('faulty revert');
    write('2026-12-22-emails.ts');
    commit('bring it back');
    remove('2026-12-22-emails.ts');
    commit('second faulty revert');
    expect(check('HEAD^').ok).toBe(false);
  });

  describe('the step of verify.yml', () => {
    const NOT_KNOWN = '0'.repeat(40);
    const head = (): string => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, env, encoding: 'utf8' }).trim();
    const runStep = (event: { target?: string; before?: string; ref?: string }): { ok: boolean; output: string } => {
      const { status, stdout, stderr } = spawnSync('bash', ['-c', workflowStep()], {
        cwd: repo,
        env: {
          ...env,
          PULL_REQUEST_TARGET: event.target ?? '',
          PUSHED_AFTER: event.before ?? '',
          GITHUB_REF: event.ref ?? 'refs/heads/main',
        },
        encoding: 'utf8',
      });
      return { ok: status === 0, output: `${stdout}${stderr}` };
    };

    it('compares a push to main with the commit before the push, not only with the last commit', () => {
      git('checkout', '-q', 'main');
      const before = head();
      write('2026-12-22-z-drop-indexes.ts');
      commit('early name');
      writeFileSync(path.join(repo, 'code.ts'), 'code');
      commit('second commit of the same push');
      const { ok, output } = runStep({ before });
      expect(ok).toBe(false);
      expect(output).toContain('2026-12-22-z-drop-indexes');
      git('checkout', '-q', '-B', 'main', before);
      write('2026-12-24-drop-indexes.ts');
      commit('later name');
      expect(runStep({ before })).toMatchObject({ ok: true });
    });

    it.each([
      ['not given', ''],
      ['all zeros', NOT_KNOWN],
      ['not in this copy', 'a'.repeat(40)],
    ])('uses the previous commit when the commit before the push is %s', (_label, before) => {
      git('checkout', '-q', 'main');
      expect(runStep({ before })).toMatchObject({ ok: true, output: expect.stringContaining('Skipping') });
      write('2026-12-22-z-drop-indexes.ts');
      commit('early name');
      expect(runStep({ before }).ok).toBe(false);
    });

    it('compares a pull request with its target branch, and another branch with main', () => {
      git('update-ref', 'refs/remotes/origin/main', 'main');
      expect(runStep({ target: 'main', ref: 'refs/pull/1/merge' })).toMatchObject({ ok: true });
      write('2026-12-22-z-drop-indexes.ts');
      commit('early name');
      writeFileSync(path.join(repo, 'code.ts'), 'code');
      commit('another commit');
      expect(runStep({ target: 'main', ref: 'refs/pull/1/merge' }).ok).toBe(false);
      expect(runStep({ ref: 'refs/heads/change' }).ok).toBe(false);
    });
  });

  it('fails when it cannot read the branch it must compare with', () => {
    expect(check('no-such-branch').ok).toBe(false);
  });
});
