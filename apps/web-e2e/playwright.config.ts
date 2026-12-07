import { defineConfig, devices } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { OWNER_STORAGE_STATE } from './fixtures/constants.js';

const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173';
const worktreeSha = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: new URL('../..', import.meta.url),
  encoding: 'utf8',
}).trim();

export default defineConfig({
  testDir: './specs',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  outputDir: 'test-results',
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'pnpm --dir ../.. --filter @phobo/api start',
      env: {
        PHOBO_VERSION: worktreeSha,
        AI_PROVIDER: 'fake',
        NODE_OPTIONS: [
          process.env.NODE_OPTIONS,
          `--import=${new URL('./scripts/telegram-stub.mjs', import.meta.url).href}`,
        ]
          .filter(Boolean)
          .join(' '),
      },
      port: 3000,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'node scripts/worker-server.mjs',
      url: 'http://127.0.0.1:3789/ready',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'pnpm --dir ../.. --filter @phobo/web exec vite --host 127.0.0.1 --port 5173',
      url: baseURL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
  projects: [
    { name: 'auth', testMatch: /auth\.spec\.ts/ },
    {
      name: 'ai-caption',
      dependencies: ['auth'],
      testMatch: /ai-caption\.spec\.ts/,
      use: { storageState: OWNER_STORAGE_STATE },
    },
    {
      name: 'content',
      dependencies: ['auth'],
      testMatch: /content\.spec\.ts/,
      use: { storageState: OWNER_STORAGE_STATE },
    },
    {
      name: 'campaign',
      dependencies: ['content'],
      testMatch: /campaign\.spec\.ts/,
      use: { storageState: OWNER_STORAGE_STATE },
    },
    {
      name: 'publications',
      dependencies: ['campaign'],
      testMatch: /publications\.spec\.ts/,
      use: { storageState: OWNER_STORAGE_STATE },
    },
    {
      name: 'cross-promo',
      dependencies: ['content'],
      testMatch: /cross-promo\.spec\.ts/,
      use: { storageState: OWNER_STORAGE_STATE },
    },
    {
      name: 'org-pages',
      dependencies: ['publications'],
      testMatch: /org-pages\.spec\.ts/,
      use: { storageState: OWNER_STORAGE_STATE },
    },
    {
      name: 'insights',
      dependencies: ['ops'],
      testMatch: /insights\.spec\.ts/,
      use: { storageState: OWNER_STORAGE_STATE },
    },
    {
      name: 'ops',
      dependencies: ['org-pages'],
      testMatch: /ops\.spec\.ts/,
      use: { storageState: OWNER_STORAGE_STATE },
    },
  ],
});
