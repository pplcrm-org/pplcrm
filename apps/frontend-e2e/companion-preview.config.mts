import { defineConfig } from 'vite';

/**
 * Serves the built volunteer phone app on :4300 for companion-offline.spec.ts, the way
 * infra/go-edge does in production: the files, the app page for every other address, and /api passed
 * on to the backend.
 *
 * `nx serve companion` cannot stand in for it. The development build has no service worker, and the
 * dev server marks every answer `Vary: Origin`, which keeps the browser from finding the scripts the
 * service worker stored: the app then opens as a blank page without a signal.
 */
export default defineConfig({
  root: import.meta.dirname,
  build: { outDir: '../../dist/apps/companion/browser' },
  preview: {
    port: 4300,
    strictPort: true,
    cors: false,
    proxy: { '/api': 'http://localhost:3000' },
  },
});
