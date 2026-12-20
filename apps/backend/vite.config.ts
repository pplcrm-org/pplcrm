/// <reference types='vitest' />
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { nxReadySignal } from '@nx/vite/plugins/nx-ready-signal.plugin';

// Local/dev DB credentials come from a gitignored `.env.test` file at the repo root
// (DB_USER, DB_NAME, DB_PASSWORD, DB_PORT, DB_HOST, DB_SSL, JWT_SECRET, SHARED_SECRET —
// see apps/backend/src/env.ts for the full schema). CI/production set these as real
// env vars instead, so loading the file is best-effort — and must stay that way: an
// `existsSync` guard here is not enough, because the file can be present-but-unreadable
// (a sandboxed shell that denies reading `.env*`, restrictive ownership) and then
// `loadEnvFile` throws. @nx/vite evaluates every vite config to infer targets, so a throw
// escaping this file fails the whole Nx project graph — taking down unrelated targets
// like `nx build frontend` with no diagnostic. See the pplcrm-quality-gate skill.
const envTestPath = resolve(import.meta.dirname, '../../.env.test');
try {
  process.loadEnvFile(envTestPath);
} catch {
  // Absent or unreadable — the `test.env` block below falls back per key.
}

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/backend',
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [nxReadySignal()],
  test: {
    name: 'backend',
    watch: false,
    globals: true,
    passWithNoTests: true,
    environment: 'node',
    // These specs run against one real shared Postgres with spec files in parallel, so a
    // test's wall time includes every other file's queries. Vitest's 5s default is sized
    // for isolated in-memory tests and intermittently fails DB-heavy specs under full-suite
    // load (observed: auth controller signUp+cleanup and demo-seed fixtures timing out in
    // one run out of three, passing alone). 30s is a hang detector, not a performance bar.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Runs once before any worker: guardrails the target DB, migrates it to
    // latest, and truncates it to a clean slate. Keeps the whole suite on the
    // disposable pplcrm_test database so specs can never touch real data.
    globalSetup: ['./src/test-setup/global-setup.ts'],
    setupFiles: [
      './src/test-setup/tenant-scope.ts',
      './src/test-setup/domain-events.ts',
      './src/test-setup/job-runtime.ts',
    ],
    env: {
      DB_USER: process.env['DB_USER'] ?? '',
      DB_NAME: process.env['DB_NAME'] ?? '',
      DB_PASSWORD: process.env['DB_PASSWORD'] ?? '',
      JWT_SECRET: process.env['JWT_SECRET'] ?? '',
      SHARED_SECRET: process.env['SHARED_SECRET'] ?? '',
      DB_PORT: process.env['DB_PORT'] ?? '5432',
      DB_HOST: process.env['DB_HOST'] ?? 'localhost',
      DB_SSL: process.env['DB_SSL'] ?? 'false',
      // The closed-beta gate holds new tenants until pplCRM ops clicks an emailed link; nobody
      // is there to click it in a test run, so signUp auto-approves here. The gate on the
      // sign-in side is unconditional either way, so the specs that exercise it just set
      // `approval_status` on the tenant directly (see tenant-approval.spec.ts).
      AUTO_APPROVE_TENANTS: 'true',
    },
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/apps/backend',
      provider: 'v8' as const,
      // Count EVERY source file, not only the ones some spec happens to import. Without this
      // a file no test loads is simply absent from the report, so the percentage flatters the
      // suite — on 2026-12-17, 35 files (routes.ts, the root tRPC router, twelve module
      // routers, both Stripe webhook routes) were invisible that way.
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/app/_migrations/**', 'src/test-setup/**'],
      // Coverage ratchet: set about two points under the figures measured on 2026-12-17 over
      // all source files (70.63% stmts / 58.46% branch / 72.25% funcs / 72.6% lines). These may
      // only ever be raised, never lowered — if your change drops coverage below them, add
      // tests rather than editing the thresholds. (The previous values, 45/32/54/46, dated from
      // 2026-07-04 and had fallen 20+ points behind the suite.)
      // NOT yet enforced by CI (unlike frontend/common/uxcommon/companion, whose verify.yml
      // step passes --coverage). The old reason — demo-seed.spec.ts exceeding the 30s test
      // timeout under V8 instrumentation — no longer reproduces locally: the whole suite
      // passes under --coverage at the default timeouts. It has not been tried on the CI
      // runner; do that on a pull request before adding `backend` to that step.
      // Until then this fires only on a manual run: `npx nx test backend --args=--coverage`.
      thresholds: {
        statements: 68,
        branches: 56,
        functions: 70,
        lines: 70,
      },
    },
  },
}));
