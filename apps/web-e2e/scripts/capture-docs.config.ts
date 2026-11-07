import { defineConfig, devices } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) loadEnvFile(rootEnv);

const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173';
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const worktreeSha = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: new URL('../../..', import.meta.url),
  encoding: 'utf8',
}).trim();

export default defineConfig({
  testDir: '.',
  testMatch: /capture-docs\.ts/,
  workers: 1,
  timeout: 180_000,
  globalSetup: '../global-setup.ts',
  globalTeardown: '../global-teardown.ts',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1280, height: 800 },
    baseURL,
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'pnpm --dir ../.. --filter @phobo/api start',
      cwd: packageRoot,
      env: {
        PHOBO_VERSION: worktreeSha,
        NODE_OPTIONS: [
          process.env.NODE_OPTIONS,
          `--import=${new URL('./telegram-stub.mjs', import.meta.url).href}`,
        ]
          .filter(Boolean)
          .join(' '),
      },
      port: 3000,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'node scripts/worker-server.mjs',
      cwd: packageRoot,
      url: 'http://127.0.0.1:3789/ready',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'pnpm --dir ../.. --filter @phobo/web exec vite --host 127.0.0.1 --port 5173',
      cwd: packageRoot,
      url: baseURL,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
