/// <reference types='vitest' />
import { defineConfig } from 'vite';
import angular from '@analogjs/vite-plugin-angular';
import { nxReadySignal } from '@nx/vite/plugins/nx-ready-signal.plugin';

/**
 * The time zone every frontend spec runs in, on every machine.
 *
 * Set here, in the main vitest process, because the specs run in worker threads and a worker
 * thread cannot change the time zone: assigning `process.env.TZ` inside a spec file changes that
 * thread's copy of the environment and nothing else. A spec that needs a zone west of UTC
 * (task-view.due-date-timezone.spec.ts) passed on a developer machine already in Toronto time
 * and failed on the CI runner, which is in UTC — that one file stopped every deploy.
 * Only under vitest: `nx serve` and `nx build` load this file too and keep the machine's zone.
 */
const TEST_TIME_ZONE = 'America/Toronto';
if (process.env['VITEST']) process.env['TZ'] = TEST_TIME_ZONE;

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/frontend',
  resolve: {
    tsconfigPaths: true,
    alias: {
      'apps/frontend/src': import.meta.dirname + '/src',
    },
  },
  server: {
    watch: {
      ignored: ['**/node_modules/**', '**/.angular/**'],
    },
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  plugins: [angular(), nxReadySignal()],
  test: {
    name: 'frontend',
    watch: false,
    globals: true,
    passWithNoTests: true,
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/apps/frontend',
      provider: 'v8' as const,
      // Coverage ratchet: set just under the measured baseline (2026-07-17:
      // 56.96% stmts / 39.72% branch / 55.18% funcs / 56.98% lines). These may
      // only ever be raised, never lowered — if your change drops coverage
      // below them, add tests rather than editing the thresholds. Enforced by CI
      // since 2026-08-20 (verify.yml runs this project's tests with --coverage;
      // still passing as measured that day).
      thresholds: {
        statements: 55,
        branches: 38,
        functions: 54,
        lines: 55,
      },
    },
    // Suppress NG0914: Angular fires this when provideZonelessChangeDetection() is used
    // alongside Zone.js (which the Angular testing harness always loads). It's harmless.
    onConsoleLog(log: string) {
      if (log.includes('NG0914')) return false;
    },
  },
}));
