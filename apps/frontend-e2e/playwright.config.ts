import { defineConfig, devices } from '@playwright/test';
import * as path from 'path';
import { fileURLToPath } from 'url';

const isCI = !!process.env.CI;

// Playwright runs webServer commands from THIS directory by default. `nx serve` resolves the
// workspace's tsconfig.base.json against the cwd, so a cold CI start from apps/frontend-e2e dies
// with "Cannot read file 'tsconfig.base.json'" before the health probe ever answers (locally the
// entries attach to already-running servers, which is why this only ever failed in CI).
// import.meta.url, not __dirname: this config loads as an ES module, where __dirname is undefined.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export default defineConfig({
  testDir: './src',
  fullyParallel: true,
  forbidOnly: isCI,
  // CI gates deploys on this suite (.github/workflows/verify.yml), so a single infrastructure
  // hiccup shouldn't block a release — but retries stay off locally, where a flake is a signal
  // worth seeing rather than papering over. One retry is enough for a hiccup: a real failure fails
  // both times.
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 60_000,
  // Long enough for a page the dev server is compiling for the first time.
  expect: { timeout: 20_000 },
  use: {
    // Without this limit an action on a field that is no longer there waits for the whole test to run
    // out. A renamed label used to cost the e2e job 9 to 12 minutes that way.
    actionTimeout: 20_000,
    navigationTimeout: 45_000,
    baseURL: 'http://localhost:4200',
    // Only kept for a retried (i.e. already-suspect) test — traces are large and the happy path
    // doesn't need them.
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  // All three apps: the authenticated-journey spec runs against the REAL backend (no route
  // stubbing), and the frontend targets http://localhost:3000 directly in dev
  // (apps/frontend/src/environments/environment.ts). Locally the entries attach to
  // already-running dev servers (verify skill); CI starts them cold.
  webServer: [
    {
      command: 'npx nx serve backend',
      cwd: repoRoot,
      // /healthz only answers 200 once Postgres is reachable (and boot migrations, which
      // run by default via MIGRATE_ON_BOOT, are done) — a real readiness probe, unlike '/'.
      url: 'http://localhost:3000/healthz',
      // The donation journey needs the backend's stand-in for card payments: this key makes the backend
      // skip Stripe, and the flag lets it record the gift. The key is not left blank because Nx fills
      // in blank values from the local .env files. A backend that was already running keeps its own
      // settings, so the donation journey fails against one that has a real Stripe key.
      // AUTO_APPROVE_TENANTS is a common local setting, but the sign-up journey needs the approval step.
      env: { AUTO_APPROVE_TENANTS: 'false', ALLOW_MOCK_PAYMENTS: 'true', STRIPE_SECRET_KEY: 'sk_test_MockKey' },
      reuseExistingServer: !isCI,
      timeout: isCI ? 300_000 : 120_000,
    },
    {
      command: 'npx nx serve frontend',
      cwd: repoRoot,
      url: 'http://localhost:4200',
      reuseExistingServer: !isCI,
      // A cold CI runner compiling the Angular app blows straight past Playwright's 60s default.
      timeout: isCI ? 300_000 : 120_000,
    },
    {
      // The volunteer phone app, as a production build: only that one has the service worker that opens
      // it without a signal. If `nx serve companion` already holds this port, that journey fails.
      command:
        'npx nx build companion --configuration=production && npx vite preview -c apps/frontend-e2e/companion-preview.config.mts',
      cwd: repoRoot,
      url: 'http://localhost:4300',
      reuseExistingServer: !isCI,
      timeout: isCI ? 300_000 : 120_000,
    },
  ],
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
