import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { liveBackendCommit } from '../../../../../tools/deploy/live-backend.mjs';
import { changesBackend, CHOICES, partsOf, reasonToStop } from '../../../../../tools/deploy/release-parts.mjs';

/** tools/deploy/release-parts.mjs decides what a release publishes. */

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const COMMIT = 'a'.repeat(40);

describe('partsOf', () => {
  it.each([
    ['everything', true, true, true, 'backend,frontend,companion,website'],
    ['website', false, false, true, 'website'],
    ['front end', false, true, false, 'frontend,companion'],
    ['back end', true, false, false, 'backend'],
    ['front end and back end', true, true, false, 'backend,frontend,companion'],
  ])('%s', (choice, backend, frontend, website, builds) => {
    expect(partsOf(choice)).toEqual({ backend, frontend, website, builds });
  });

  it('refuses a choice it does not know', () => {
    for (const choice of ['', 'all', 'toString']) expect(() => partsOf(choice)).toThrow('is not one of');
  });

  it('knows exactly the choices that deploy.yml offers', () => {
    const workflow = readFileSync(path.join(ROOT, '.github/workflows/deploy.yml'), 'utf8');
    const list = /\n {8}options:\n((?: {10}- .+\n)+)/.exec(workflow)?.[1] ?? '';
    expect([...list.matchAll(/- (.+)/g)].map((match) => match[1])).toEqual(Object.keys(CHOICES));
  });
});

describe('the check before a release of the front end alone', () => {
  it('counts code of the back end and shared code', () => {
    expect(changesBackend('apps/backend/src/main.ts')).toBe(true);
    expect(changesBackend('apps/backend/src/app/_migrations/2026-12-30-a.ts')).toBe(true);
    expect(changesBackend('libs/common/src/lib/schemas/a.schema.ts')).toBe(true);
  });

  it('does not count tests, texts, help articles or other parts', () => {
    for (const file of [
      'apps/backend/src/app/a.spec.ts',
      'apps/backend/STRUCTURE.md',
      'libs/common/src/lib/help/articles/a.ts',
      'libs/uxcommon/src/a.ts',
      'apps/frontend/src/main.ts',
    ]) {
      expect(changesBackend(file)).toBe(false);
    }
  });

  it('stops for one unpublished file, and passes without any', () => {
    expect(reasonToStop(COMMIT, () => ['apps/backend/src/main.ts'])).toContain('apps/backend/src/main.ts');
    expect(reasonToStop(COMMIT, () => [])).toBeUndefined();
  });

  it('stops when the back end in production is not known', () => {
    expect(reasonToStop('', () => [])).toContain('Could not find out');
  });
});

describe('liveBackendCommit', () => {
  const answer = (body: unknown): typeof fetch => vi.fn(() => Promise.resolve(Response.json(body)));

  it('gives the commit that /healthz reports', async () => {
    expect(await liveBackendCommit(answer({ status: 'ok', build: COMMIT }))).toBe(COMMIT);
  });

  it('gives nothing for an answer without a commit, or no answer', async () => {
    expect(await liveBackendCommit(answer({ status: 'ok', build: 'dev' }))).toBe('');
    expect(await liveBackendCommit(() => Promise.reject(new Error('offline')))).toBe('');
  });
});

describe('the commands', () => {
  it('write the parts for GitHub, and fail for an unknown choice', () => {
    const script = path.join(ROOT, 'tools/deploy/release-parts.mjs');
    expect(execFileSync(process.execPath, [script, 'website'], { encoding: 'utf8' })).toBe(
      'backend=false\nfrontend=false\nwebsite=true\nbuilds=website\n',
    );
    expect(spawnSync(process.execPath, [script, 'nothing']).status).not.toBe(0);
  });

  it('run only the tests that the website can fail for a release of the website', () => {
    const script = path.join(ROOT, 'tools/deploy/changed-parts.mjs');
    expect(execFileSync(process.execPath, [script, '--website'], { encoding: 'utf8' }).trim().split('\n')).toEqual([
      'code=true',
      'backend=false',
      'frontend=false',
      'frontend_styles=false',
      'short=website',
      'short_with_coverage=common,uxcommon',
      'builds=website',
      'e2e=false',
    ]);
  });
});
