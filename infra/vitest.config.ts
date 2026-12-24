import { defineConfig } from 'vitest/config';

/** Tests of the Cloudflare Workers. They need no database and reach no network. */
export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../node_modules/.vite/infra',
  test: {
    name: 'edge-workers',
    watch: false,
    environment: 'node',
    include: ['*/src/**/*.spec.ts'],
    reporters: ['default'],
  },
});
