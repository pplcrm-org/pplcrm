/**
 * ESLint rule: no-new-raw-trpc-error
 *
 * Backend module code throws the `AppError` subclasses in `apps/backend/src/app/errors/app-errors.ts`
 * (`BadRequestError`, `NotFoundError`, `ForbiddenError`, …). `errorMappingMiddleware` in
 * `apps/backend/src/trpc.ts` converts them to a `TRPCError` with the matching code, so a controller
 * or service does not need to know it is being called through tRPC. About a hundred
 * `new TRPCError(...)` were written before that rule was enforced. This rule stops the number from
 * growing: a file may contain at most the count recorded for it in the baseline, and 0 when it is
 * not listed.
 *
 * ──────────────── What it detects ────────────────
 *
 *   // in modules/tasks/controller.ts, which is not in the baseline
 *
 *   // ❌ Flagged
 *   throw new TRPCError({ code: 'NOT_FOUND', message: 'Task not found' });
 *
 *   // ✅ OK
 *   throw new NotFoundError('Task not found');
 *
 * When a file has more than its allowance, every `new TRPCError` in it is reported: the rule
 * cannot tell which one is the new one.
 *
 * ──────────────── Which files are checked ────────────────
 *
 * Only non-spec files under `src/app/modules/` and `src/app/jobs/`. The rule decides this itself
 * from the file path, so it stays correct if the config applies it to more files. These are left
 * alone, by path and not through the baseline, because building a `TRPCError` is their job:
 *
 *   - `src/trpc.ts`: creates the tRPC instance. Its auth, role and input-limit middleware run
 *     as part of tRPC itself, and `errorMappingMiddleware` lives here.
 *   - `src/app/errors/**`: `toTRPCError` is the one place an `AppError` becomes a `TRPCError`.
 *   - `src/app/lib/**`: shared code that is called from tRPC middleware and from the REST routes
 *     (`validate-api-key.ts`, `public-submission.ts`, `base.controller.ts`). It is outside the
 *     project rule, which is about module code.
 *   - `*.spec.ts`: a test may build a `TRPCError` to feed the code it tests.
 *
 * `modules/billing/plan-gate.ts` is tRPC middleware that lives in a module. It is NOT exempt: its
 * procedures already run inside `errorMappingMiddleware`, so an `UnauthorizedError` would work
 * there. Its two existing uses are in the baseline like any other file.
 *
 * ──────────────── Options ────────────────
 *
 *   baseline: { [pathUnderSrcApp: string]: number }
 *     How many `new TRPCError` each file had when the rule was introduced, keyed by the path
 *     below `src/app/` (`modules/settings/controller.ts`). The numbers may only go down:
 *     `trpc-error-baseline.spec.ts` fails when a file has fewer than the baseline allows. Lower
 *     them as call sites are converted; never raise one or add a file.
 */
'use strict';

const path = require('path');

const APP_SEGMENT = '/src/app/';
const CHECKED_DIRS = ['modules/', 'jobs/'];

/**
 * The baseline key for a file (its path below `src/app/`) when the rule checks it; null for a
 * spec, for a file outside `modules/` and `jobs/`, and for anything outside `src/app/`.
 */
function baselineKey(absolutePath) {
  const normalized = absolutePath.split(path.sep).join('/');
  if (normalized.endsWith('.spec.ts')) return null;
  const start = normalized.lastIndexOf(APP_SEGMENT);
  if (start < 0) return null;
  const key = normalized.slice(start + APP_SEGMENT.length);
  return CHECKED_DIRS.some((dir) => key.startsWith(dir)) ? key : null;
}

/** True for `new TRPCError(...)` and `new something.TRPCError(...)`. Shared with the baseline generator. */
function isRawTrpcError(node) {
  if (!node || node.type !== 'NewExpression') return false;
  const callee = node.callee;
  if (callee.type === 'Identifier') return callee.name === 'TRPCError';
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'TRPCError'
  );
}

module.exports = {
  baselineKey,
  isRawTrpcError,
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow new TRPCError in backend module code beyond the count already in the baseline',
    },
    schema: [
      {
        type: 'object',
        properties: {
          baseline: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      newRawTrpcError:
        "'{{file}}' has {{count}} `new TRPCError` and trpc-error-baseline.json allows {{allowed}}. " +
        'Throw an AppError subclass from apps/backend/src/app/errors/app-errors.ts instead ' +
        '(BadRequestError, NotFoundError, ForbiddenError, ConflictError, UnauthorizedError, TooManyRequestsError, ' +
        'PreconditionFailedError, InternalError); the tRPC layer converts it to the matching code. ' +
        'Do not raise the number in the baseline.',
    },
  },

  create(context) {
    const baseline = (context.options[0] && context.options[0].baseline) || {};
    const key = baselineKey(context.filename || context.getFilename());
    if (!key) return {};

    const allowed = Object.prototype.hasOwnProperty.call(baseline, key) ? baseline[key] : 0;
    const found = [];

    return {
      NewExpression(node) {
        if (isRawTrpcError(node)) found.push(node);
      },
      'Program:exit'() {
        if (found.length <= allowed) return;
        for (const node of found) {
          context.report({
            node,
            messageId: 'newRawTrpcError',
            data: { file: key, count: String(found.length), allowed: String(allowed) },
          });
        }
      },
    };
  },
};
