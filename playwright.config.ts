import { defineConfig } from '@playwright/test';
import { fixtureUrl, webPort, webUrl } from './tests/e2e/origins';
import { tourSeen } from './tests/e2e/workspace-view';
const start = `pnpm --filter @flare/web start --port ${webPort}`;
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60000,
  expect: { timeout: 15000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: webUrl,
    channel: process.env.E2E_BROWSER_CHANNEL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 960 },
    storageState: { cookies: [], origins: [{ origin: webUrl, localStorage: [tourSeen] }] },
  },
  webServer: [
    {
      command: 'pnpm exec tsx tests/e2e/fixture-server.ts',
      url: `${fixtureUrl}/health`,
      reuseExistingServer: false,
    },
    {
      command: process.env.E2E_BUILT ? start : `pnpm --filter @flare/web build && ${start}`,
      url: `${webUrl}/login`,
      env: { FLARE_API_URL: fixtureUrl, WEB_ORIGIN: webUrl },
      timeout: 120000,
      reuseExistingServer: false,
    },
  ],
});
