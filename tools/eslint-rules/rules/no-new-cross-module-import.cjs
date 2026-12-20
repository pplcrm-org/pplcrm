/**
 * ESLint rule: no-new-cross-module-import
 *
 * The backend's feature modules live in `apps/backend/src/app/modules/<name>/`. They are folders in
 * one Nx project, so `@nx/enforce-module-boundaries` cannot see them, and over time most of them
 * came to import each other. This rule stops that from growing: a file in one module may import a
 * file in another module only when that pair of modules is already listed in the baseline.
 *
 * ──────────────── What it detects ────────────────
 *
 *   // in modules/tasks/controller.ts
 *
 *   // ❌ Flagged — "tasks -> workflows" is not in the baseline
 *   import { WorkflowsController } from '../workflows/controller';
 *
 *   // ✅ OK — announce what happened; workflows subscribes in modules/event-subscribers.ts
 *   import { emitDomainEvent } from '../../lib/domain-events';
 *
 *   // ✅ OK — same module, lib, or a package
 *   import { TasksRepo } from './repositories/tasks.repo';
 *
 * Counted: `import`, `import type`, `export … from` and `import()` with a relative path. A
 * type-only import is counted too: it is erased at runtime, but it still means one module cannot
 * be changed without reading the other.
 *
 * Shared code under `lib/` is treated as one more module named `lib`, with one difference: every
 * module may import it. It may not import a module, because then nothing in `lib` could be used
 * without loading that module too.
 *
 *   // in lib/jobs/worker.ts
 *   // ❌ Flagged — "lib -> imports" is not in the baseline
 *   import { ImportsRepo } from '../../modules/imports/repositories/imports.repo';
 *
 * Not checked: files directly in `modules/` (`trpc.ts`, `event-subscribers.ts`) and everything in
 * `app/jobs/` (the background-job handlers). Those are where modules are wired together, which is
 * their whole job.
 *
 * ──────────────── Options ────────────────
 *
 *   baseline: { [fromModule: string]: string[] }
 *     The pairs that existed when the rule was introduced. The list may only shrink:
 *     `module-import-baseline.spec.ts` fails when it names a pair the code no longer has. Remove
 *     pairs as you untangle them; never add one.
 */
'use strict';

const path = require('path');

const MODULES_SEGMENT = '/src/app/modules/';
const LIB_SEGMENT = '/src/app/lib/';
const LIB = 'lib';

/**
 * The module a file belongs to; `lib` for shared code under `lib/`; null for anything else,
 * including a file directly in `modules/`.
 */
function moduleOf(absolutePath) {
  const normalized = absolutePath.split(path.sep).join('/');
  if (normalized.includes(LIB_SEGMENT)) return LIB;
  const start = normalized.indexOf(MODULES_SEGMENT);
  if (start < 0) return null;
  const parts = normalized.slice(start + MODULES_SEGMENT.length).split('/');
  return parts.length > 1 ? parts[0] : null;
}

/**
 * `{ from, to }` when `specifier`, written in `filename`, reaches from one module into another;
 * null otherwise. Shared with the baseline spec so both read imports the same way.
 */
function crossModuleImport(filename, specifier) {
  if (typeof specifier !== 'string' || !specifier.startsWith('.')) return null;
  const from = moduleOf(filename);
  if (!from) return null;
  const to = moduleOf(path.resolve(path.dirname(filename), specifier));
  // Any module may import lib. Lib importing a module is the direction that is reported.
  return to && to !== from && to !== LIB ? { from, to } : null;
}

module.exports = {
  crossModuleImport,
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow imports between backend modules that are not already in the baseline',
    },
    schema: [
      {
        type: 'object',
        properties: {
          baseline: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      newCrossModuleImport:
        "'{{from}}' must not import module '{{to}}': this pair is not in module-import-baseline.json. " +
        'Announce an event with emitDomainEvent (lib/domain-events.ts) and subscribe in modules/event-subscribers.ts, ' +
        'or move the shared code to lib. Code in lib that needs a module belongs in app/jobs or in that module. ' +
        'Do not add the pair to the baseline.',
    },
  },

  create(context) {
    const baseline = (context.options[0] && context.options[0].baseline) || {};
    const filename = context.filename || context.getFilename();

    function check(node, source) {
      if (!source || source.type !== 'Literal') return;
      const found = crossModuleImport(filename, source.value);
      if (!found) return;
      const allowed = baseline[found.from];
      if (Array.isArray(allowed) && allowed.includes(found.to)) return;
      context.report({ node, messageId: 'newCrossModuleImport', data: found });
    }

    return {
      ImportDeclaration: (node) => check(node, node.source),
      ExportNamedDeclaration: (node) => check(node, node.source),
      ExportAllDeclaration: (node) => check(node, node.source),
      ImportExpression: (node) => check(node, node.source),
    };
  },
};
