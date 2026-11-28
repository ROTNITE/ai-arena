import { defineConfig } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export default defineConfig({
  testDir: './tests/e2e', workers: 1, timeout: 45_000,
  outputDir: 'test-results',
  use: { baseURL: 'http://127.0.0.1:4181', viewport: { width: 1366, height: 768 }, trace: 'retain-on-failure', screenshot: 'only-on-failure',
    launchOptions: process.env.AI_ARENA_CHROMIUM_PATH ? { executablePath: process.env.AI_ARENA_CHROMIUM_PATH } : {} },
  webServer: {
    command: 'pnpm start', url: 'http://127.0.0.1:4181/health',
    env: { AI_ARENA_PORT: '4181', AI_ARENA_DATA_DIR: 'data/e2e-' + randomUUID() },
    reuseExistingServer: false,
  },
});
