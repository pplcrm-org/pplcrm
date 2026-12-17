/// <reference types='vitest' />
import { defineConfig } from 'vite';
import angular from '@analogjs/vite-plugin-angular';
import { nxReadySignal } from '@nx/vite/plugins/nx-ready-signal.plugin';

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/companion',
  resolve: {
    tsconfigPaths: true,
    alias: {
      'apps/companion/src': import.meta.dirname + '/src',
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
    name: 'companion',
    watch: false,
    globals: true,
    passWithNoTests: true,
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/apps/companion',
      provider: 'v8' as const,
      // Coverage ratchet, added 2026-12-17: set about two points under the measured figures
      // (76.48% stmts / 65.38% branch / 78.3% funcs / 78.68% lines). These may only ever be
      // raised, never lowered — if your change drops coverage below them, add tests rather
      // than editing the thresholds. Enforced by CI: verify.yml runs this project's tests
      // with --coverage. See docs/TESTING.md.
      thresholds: {
        statements: 74,
        branches: 63,
        functions: 76,
        lines: 76,
      },
    },
    // Suppress NG0914: Angular fires this when provideZonelessChangeDetection() is used
    // alongside Zone.js (which the Angular testing harness always loads). It's harmless.
    onConsoleLog(log: string) {
      if (log.includes('NG0914')) return false;
    },
  },
}));
