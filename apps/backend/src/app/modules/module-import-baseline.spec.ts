import { Linter } from 'eslint';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `local/no-new-cross-module-import` lets one backend module import another only when that pair is
 * listed in `apps/backend/module-import-baseline.json`. The lint rule stops the list from being
 * exceeded. This spec stops it from going stale: when imports are untangled the pair must leave
 * the file too, or the next person could quietly reintroduce the import.
 */

type ModulePairs = Record<string, string[]>;

const requireCjs = createRequire(import.meta.url);
const { BASELINE_FILE, currentModuleImportPairs } = requireCjs(
  '../../../../../tools/eslint-rules/module-import-pairs.cjs',
) as { BASELINE_FILE: string; currentModuleImportPairs: () => ModulePairs };

const listPairs = (pairs: ModulePairs): string[] =>
  Object.entries(pairs).flatMap(([from, targets]) => targets.map((to) => `${from} -> ${to}`));

describe('module import baseline', () => {
  const baseline = listPairs(requireCjs(BASELINE_FILE) as ModulePairs);
  const current = new Set(listPairs(currentModuleImportPairs()));

  it('lists no pair of modules that the code no longer imports', () => {
    // Fix: node tools/eslint-rules/module-import-pairs.cjs --write
    expect(baseline.filter((pair) => !current.has(pair))).toEqual([]);
  });

  it('no module imports the workflows or Zapier module; they subscribe to announced events', () => {
    // `lib -> zapier` (one type in job-payloads.ts) is a separate, frozen baseline entry.
    const intoReactingModules = [...current].filter(
      (pair) => !pair.startsWith('lib -> ') && / -> (workflows|zapier)$/.test(pair),
    );
    expect(intoReactingModules).toEqual([]);
  });
});

describe('local/no-new-cross-module-import', () => {
  const rule = requireCjs('../../../../../tools/eslint-rules/rules/no-new-cross-module-import.cjs') as object;
  const appDir = path.dirname(path.dirname(new URL(import.meta.url).pathname));

  /** The messages the rule reports for `code` as if it were the file `relativePath` under src/app/. */
  const lint = (relativePath: string, code: string, baseline: ModulePairs = {}): string[] =>
    new Linter({ cwd: appDir })
      .verify(
        code,
        [
          {
            files: ['**/*.ts'],
            plugins: { local: { rules: { 'no-new-cross-module-import': rule } } },
            rules: { 'local/no-new-cross-module-import': ['error', { baseline }] },
          },
        ],
        { filename: path.join(appDir, relativePath) },
      )
      .map((message) => message.message);

  it('rejects an import, a re-export and a dynamic import that reach into another module', () => {
    const messages = lint(
      'modules/tasks/controller.ts',
      [
        "import { WorkflowsController } from '../workflows/controller';",
        "export { TagsRepo } from '../tags/repositories/tags.repo';",
        "export const load = () => import('../lists/controller');",
        'export const used = WorkflowsController;',
      ].join('\n'),
    );

    expect(messages).toHaveLength(3);
    expect(messages[0]).toContain("'tasks' must not import module 'workflows'");
  });

  it('allows a pair that is in the baseline, from any depth inside the module', () => {
    const code = "export { ImportsRepo } from '../../imports/repositories/imports.repo';";

    expect(lint('modules/tasks/services/x.ts', code, { tasks: ['imports'] })).toEqual([]);
    expect(lint('modules/tasks/services/x.ts', code, { tasks: ['tags'] })).toHaveLength(1);
  });

  it('allows imports inside the same module, from lib, from a package, and in the wiring files', () => {
    expect(
      lint(
        'modules/tasks/controller.ts',
        [
          "export { TasksRepo } from './repositories/tasks.repo';",
          "export { emitDomainEvent } from '../../lib/domain-events';",
          "export { z } from 'zod';",
          "export { router } from '../trpc';",
        ].join('\n'),
      ),
    ).toEqual([]);
    expect(lint('modules/event-subscribers.ts', "export const load = () => import('./workflows/controller');")).toEqual(
      [],
    );
  });
  it('rejects shared code in lib that imports a module, and leaves the job handlers in app/jobs alone', () => {
    const code = "export { ImportsRepo } from '../../modules/imports/repositories/imports.repo';";

    const messages = lint('lib/jobs/worker.ts', code);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("'lib' must not import module 'imports'");

    expect(lint('lib/jobs/worker.ts', code, { lib: ['imports'] })).toEqual([]);
    expect(lint('jobs/handlers/import.handlers.ts', code)).toEqual([]);
    expect(lint('modules/tasks/controller.ts', "export { logger } from '../../lib/logger';")).toEqual([]);
  });
});
