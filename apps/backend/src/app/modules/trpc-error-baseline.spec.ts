import { Linter } from 'eslint';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `local/no-new-raw-trpc-error` lets a module or job file contain `new TRPCError` only up to the
 * count listed for it in `apps/backend/trpc-error-baseline.json`. The lint rule stops a count from
 * being exceeded. This spec stops the file from going stale: when a call site is converted to an
 * `AppError` subclass the number must go down too, or the next person could quietly add one back.
 */

type Counts = Record<string, number>;

const requireCjs = createRequire(import.meta.url);
const { BASELINE_FILE, currentTrpcErrorCounts } = requireCjs(
  '../../../../../tools/eslint-rules/trpc-error-counts.cjs',
) as { BASELINE_FILE: string; currentTrpcErrorCounts: () => Counts };

describe('TRPCError baseline', () => {
  it('allows no file more `new TRPCError` than it now contains', () => {
    const baseline = requireCjs(BASELINE_FILE) as Counts;
    const current = currentTrpcErrorCounts();

    // Fix: node tools/eslint-rules/trpc-error-counts.cjs --write
    const stale = Object.entries(baseline)
      .filter(([file, allowed]) => allowed > (current[file] ?? 0))
      .map(([file, allowed]) => `${file}: baseline ${allowed}, code ${current[file] ?? 0}`);
    expect(stale).toEqual([]);
  });
});

describe('local/no-new-raw-trpc-error', () => {
  const rule = requireCjs('../../../../../tools/eslint-rules/rules/no-new-raw-trpc-error.cjs') as object;
  const appDir = path.dirname(path.dirname(new URL(import.meta.url).pathname));
  const THROW = "throw new TRPCError({ code: 'NOT_FOUND' });";

  /** The messages the rule reports for `code` as if it were the file `relativePath` under src/app/. */
  const lint = (relativePath: string, code: string, baseline: Counts = {}): string[] =>
    // cwd is src/, one above src/app/, so that src/trpc.ts is inside it and gets linted.
    new Linter({ cwd: path.dirname(appDir) })
      .verify(
        code,
        [
          {
            files: ['**/*.ts'],
            plugins: { local: { rules: { 'no-new-raw-trpc-error': rule } } },
            rules: { 'local/no-new-raw-trpc-error': ['error', { baseline }] },
          },
        ],
        { filename: path.join(appDir, relativePath) },
      )
      .map((message) => message.message);

  const body = (count: number): string => `export function f() {\n${Array(count).fill(THROW).join('\n')}\n}`;

  it('rejects any `new TRPCError` in a module or job file that is not in the baseline', () => {
    const messages = lint('modules/tasks/controller.ts', body(1));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('apps/backend/src/app/errors/app-errors.ts');
    expect(messages[0]).toContain('NotFoundError');

    expect(lint('jobs/handlers/import.handlers.ts', body(1))).toHaveLength(1);
    expect(lint('modules/trpc.ts', 'export const e = new trpcServer.TRPCError({ code: "NOT_FOUND" });')).toHaveLength(
      1,
    );
  });

  it('allows a baselined file its count and reports every use once the file exceeds it', () => {
    const baseline = { 'modules/settings/controller.ts': 2 };

    expect(lint('modules/settings/controller.ts', body(2), baseline)).toEqual([]);
    expect(lint('modules/settings/controller.ts', body(1), baseline)).toEqual([]);

    const messages = lint('modules/settings/controller.ts', body(3), baseline);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toContain("'modules/settings/controller.ts' has 3 `new TRPCError`");
    expect(messages[0]).toContain('allows 2');

    // The allowance belongs to that one file.
    expect(lint('modules/settings/services/x.ts', body(1), baseline)).toHaveLength(1);
  });

  it('ignores an AppError subclass, a mention in a comment, and other classes', () => {
    expect(
      lint(
        'modules/tasks/controller.ts',
        [
          '// throw new TRPCError({ code: "NOT_FOUND" })',
          'export function f(err) {',
          '  if (err instanceof TRPCError) throw new NotFoundError("Task not found");',
          '  throw new Error("x");',
          '}',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('leaves the tRPC boundary, shared lib code and specs alone', () => {
    expect(lint('../trpc.ts', body(3))).toEqual([]);
    expect(lint('errors/to-trpc-errors.ts', body(3))).toEqual([]);
    expect(lint('lib/validate-api-key.ts', body(3))).toEqual([]);
    expect(lint('modules/tasks/controller.spec.ts', body(3))).toEqual([]);
  });
});
