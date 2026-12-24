import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(import.meta.dirname, '../../../../../tools/deploy/check-migration-names.mjs');
const FOLDER = 'apps/backend/src/app/_migrations';

/**
 * G1:R1 and G1:R3. The check that verify.yml runs on a pull request, against a small repository of its
 * own. The tests that build the database cannot see these mistakes: they start from an empty one, where
 * neither the order nor a missing file matters.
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

  it('fails when it cannot read the branch it must compare with', () => {
    expect(check('no-such-branch').ok).toBe(false);
  });
});
