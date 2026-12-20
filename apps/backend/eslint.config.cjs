/* ---------------------- apps/backend/eslint.config.cjs ---------------------- */
/* Node.js, Fastify, tRPC backend-specific rules only.                         */

const { FlatCompat } = require('@eslint/eslintrc');
const js = require('@eslint/js');

const compat = new FlatCompat({
  baseDirectory: __dirname,
  recommendedConfig: js.configs.recommended,
});

module.exports = [
  /* Compose the root config so `nx lint backend` enforces the same
   * workspace-wide rules (no-floating-promises, no-misused-promises, etc.)
   * as the pre-commit `eslint` invocation. Previously this file stood alone,
   * which meant nx lint never saw those rules and plain `eslint` never saw
   * `local/no-unscoped-db-query` below — two disjoint, non-overlapping
   * checks. Confirmed zero new violations from this composition. */
  ...require('../../eslint.config.cjs'),

  /* Extend the base config */
  ...compat.config({ extends: ['plugin:@nx/javascript'] }).map((cfg) => ({
    ...cfg,
    files: ['**/*.{ts,tsx,js,jsx}'],
    rules: {
      /* Fastify/tRPC specific style preferences */
      'prefer-arrow-callback': 'warn',
      'arrow-body-style': ['warn', 'as-needed'],
    },
  })),

  /* ── Tenant-isolation lint rule ────────────────────────────────────────────
   *
   * Flags any Kysely query chain (selectFrom / updateTable / deleteFrom) that
   * reaches an execute terminal without a .where('tenant_id', …) filter.
   *
   * Scoped to modules/**, lib/** AND jobs/** (jobs added 2026-12-19, when the
   * job handlers moved there from lib/jobs/handlers; lib added 2026-07-31: the
   * background workers and mail services live there, and with the handlers
   * they write donations and
   * send newsletters; recurring jobs and the Stripe webhook worker run across
   * workspaces, so row-level security does not limit them, see
   * lib/tenant-context.ts). Excludes:
   *   - lib/base.repo.ts      (generic query builder; tenant filtering is
   *                            callers' responsibility)
   *   - _migrations/**        (DDL; no runtime tenant scoping — outside both
   *                            globs anyway)
   *   - *.spec.ts             (integration tests do their own scoped cleanup)
   *   - kyselyinit*.ts        (migration runner — outside both globs anyway)
   * ─────────────────────────────────────────────────────────────────────── */
  {
    files: ['**/src/app/modules/**/*.ts', '**/src/app/lib/**/*.ts', '**/src/app/jobs/**/*.ts'],
    ignores: ['**/*.spec.ts', '**/src/app/lib/base.repo.ts'],
    // `local` is already registered by the root config spread in above —
    // redeclaring it here for the same file set throws
    // "Cannot redefine plugin 'local'" under ESLint's flat config.
    rules: {
      'local/no-unscoped-db-query': [
        'error',
        {
          // Tables where cross-tenant queries are intentional:
          //   authusers - login by email, password reset by code (pre-auth, no tenant known yet)
          //   sessions  - sign-out by session_id hash (no tenant in token)
          //   tenants   - tenant lookup by id
          //
          // Removed 2026-07-04: `tags` (all module queries already scope tenant_id — the old
          // "join-level scoping" note was wrong) and `ms_oauth_tokens`/`google_oauth_tokens`
          // (migration 2026-06-26-email-sync-per-tenant re-keyed both on UNIQUE(tenant_id) and
          // made user_id nullable, so "keyed by user_id" no longer held — these hold OAuth
          // secrets and must be tenant-scoped). Adding a table here is a security decision:
          // prove every current and future query on it is safe cross-tenant, not just quiet.
          //
          // Added 2026-07-27: `rate_limits` — abuse counters, not tenant data. Its keys are
          // opaque, caller-namespaced strings covering pre-auth subjects (an IP, an email
          // address) as well as tenants, so there is no tenant_id to scope by and the limiter
          // deliberately runs outside any tenant context. Every row is write-only-ish state
          // that expires; none of it is readable business data.
          //
          // Added 2026-07-31 (when the rule's scope grew to cover lib/**):
          //   background_jobs - the shared job queue. The worker claims/settles/recovers rows
          //                     across ALL tenants by design, keyed by globally-unique row id;
          //                     tenant_id is nullable (cron singletons have none). Handlers
          //                     scope their business queries by the tenant id in the payload.
          //   webhook_events  - the Stripe event queue. Rows are ingested before tenant
          //                     resolution (tenant_id nullable) and the drain worker
          //                     claims/settles by globally-unique row id.
          //   ops_heartbeats  - platform dead-man's-switch state; the table has no tenant_id
          //                     column at all.
          ignoreTables: [
            'authusers',
            'sessions',
            'tenants',
            'rate_limits',
            'background_jobs',
            'webhook_events',
            'ops_heartbeats',
          ],
        },
      ],
    },
  },

  /* ── Module-boundary lint rule ─────────────────────────────────────────────
   *
   * A file in modules/<a>/ may import a file in modules/<b>/ only when the pair
   * "a -> b" is already in module-import-baseline.json (the pairs that existed
   * on 2026-12-19). The baseline may only shrink: remove pairs as imports are
   * untangled, never add one. `module-import-baseline.spec.ts` fails when the
   * file names a pair the code no longer has.
   *
   * `@nx/enforce-module-boundaries` cannot do this: it checks imports between
   * Nx projects, and every backend module is a folder inside this one project.
   *
   * lib/ counts as one more module, named "lib", that everything may import.
   * It should import no module. Five lib files still did on 2026-12-19 (the
   * Stripe webhook worker, newsletter-send-state, mentions-util,
   * validate-api-key and one type in job-payloads); those six pairs are the
   * baseline's "lib" entry and are to be removed, not added to.
   *
   * Files directly in modules/ (trpc.ts, event-subscribers.ts) and the job
   * handlers in app/jobs/ wire modules together and are not checked by the
   * rule. Specs may import what they test.
   * ─────────────────────────────────────────────────────────────────────── */
  {
    files: ['**/src/app/modules/**/*.ts', '**/src/app/lib/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: {
      'local/no-new-cross-module-import': ['error', { baseline: require('./module-import-baseline.json') }],
    },
  },

  /* ── Raw TRPCError lint rule ───────────────────────────────────────────────
   *
   * Module and job code throws the AppError subclasses in errors/app-errors.ts;
   * errorMappingMiddleware (src/trpc.ts) converts them. A file under modules/
   * or jobs/ may contain at most the number of `new TRPCError` recorded for it
   * in trpc-error-baseline.json (the counts that existed on 2026-12-19), and
   * none when it is not listed. The numbers may only go down: lower them as
   * call sites are converted, never raise one. `trpc-error-baseline.spec.ts`
   * fails when a file has fewer than the baseline allows.
   *
   * Not checked, because building a TRPCError is their job or they are not
   * module code: src/trpc.ts, errors/** (toTRPCError), lib/** and specs. The
   * rule also decides this from the file path itself; the reasons are in its
   * header comment.
   * ─────────────────────────────────────────────────────────────────────── */
  {
    files: ['**/src/app/modules/**/*.ts', '**/src/app/jobs/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: {
      'local/no-new-raw-trpc-error': ['error', { baseline: require('./trpc-error-baseline.json') }],
    },
  },

  /* ── Relax `no-explicit-any` for non-production code ────────────────────────
   *
   * `any` in production logic is a real smell we're driving to zero, but two
   * file classes are intentionally exempt:
   *   - _migrations/**  DDL history; already applied, append-only, never re-run.
   *                     Typing pg/Kysely migration builders adds no runtime safety.
   *   - *.spec.ts       Test doubles/mocks where `any` is the pragmatic shape for
   *                     a stub; typing them buys nothing and obscures intent.
   * ─────────────────────────────────────────────────────────────────────── */
  {
    files: ['**/src/app/_migrations/**/*.ts', '**/*.spec.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
];
