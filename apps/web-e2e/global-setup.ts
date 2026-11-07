import { execFileSync } from 'node:child_process';
import { setupDatabaseFixtures } from './fixtures/db.js';

const API_VERSION_URL = 'http://127.0.0.1:3000/api/v1/version';

export function assertApiVersion(actual: unknown, expectedSha: string): void {
  const version =
    actual && typeof actual === 'object' && 'version' in actual && typeof actual.version === 'string'
      ? actual.version
      : 'không xác định';
  if (version !== expectedSha) {
    throw new Error(`Cổng 3000 đang chạy code khác (sha ${version}), tắt tiến trình đó trước`);
  }
}

async function waitForApiVersion(expectedSha: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    let response: Response;
    try {
      response = await fetch(API_VERSION_URL, { signal: AbortSignal.timeout(5_000) });
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
      continue;
    }

    if (response.status !== 200) {
      throw new Error(
        `Cổng 3000 đang chạy code khác (sha không xác định, HTTP ${response.status}), tắt tiến trình đó trước`,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    assertApiVersion(payload, expectedSha);
    return;
  }
  throw new Error(`E2E warm-up failed: ${API_VERSION_URL}`, { cause: lastError });
}

export default async function globalSetup() {
  const expectedSha = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: new URL('../..', import.meta.url),
    encoding: 'utf8',
  }).trim();
  await waitForApiVersion(expectedSha);
  await setupDatabaseFixtures();
  // Playwright has started the webServers by this point. A healthy listening
  // port is not necessarily an initialized API or a compiled Vite login page.
  const checks = [
    {
      url: new URL('/login', process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173').href,
      ready: (status: number) => status === 200,
    },
  ];
  for (const { url, ready } of checks) {
    const deadline = Date.now() + 30_000;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
        if (ready(response.status)) break;
        lastError = new Error(`${url}: HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (Date.now() >= deadline) throw new Error(`E2E warm-up failed: ${url}`, { cause: lastError });
  }
}
