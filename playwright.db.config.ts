import fs from 'node:fs';
import { defineConfig } from '@playwright/test';

const containerChromiumPath =
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';

const explicitExecutablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
const resolvedExecutablePath = explicitExecutablePath
  ? explicitExecutablePath
  : fs.existsSync(containerChromiumPath)
    ? containerChromiumPath
    : undefined;

/**
 * Dedicated Playwright configuration for LIVE-DB-PW01–LIVE-DB-PW10.
 * Runs against a real Express + UserController + disposable PostgreSQL backend
 * started inside the test fixture (never intercepts /api/user/state or /api/user/keys).
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: ['**/liveDbPersistence.spec.ts', '**/liveDbRecoveryR7.spec.ts', '**/liveDbRecoveryR72.spec.ts'],
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-db-report' }]] : [['list']],
  outputDir: 'test-results-db',
  use: {
    baseURL: process.env.E2E_DB_BASE_URL || 'http://127.0.0.1:4174',
    headless: true,
    launchOptions: {
      ...(resolvedExecutablePath ? { executablePath: resolvedExecutablePath } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    },
    trace: 'off',
    screenshot: 'off',
  },
  webServer: {
    command: 'npx vite preview --host 127.0.0.1 --port 4174 --strictPort',
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
