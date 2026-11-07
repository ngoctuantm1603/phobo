import { setupDatabaseFixtures } from './fixtures/db.js';

export default async function globalSetup() {
  await setupDatabaseFixtures();
  // Playwright has started the webServers by this point. A healthy listening
  // port is not necessarily an initialized API or a compiled Vite login page.
  const checks = [
    {
      url: 'http://127.0.0.1:3000/api/v1/admin/health',
      ready: (status: number) => status === 200 || status === 401,
    },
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
        // API health is guarded on some environments; 401 confirms that the
        // server and routing are ready, without requiring an E2E login here.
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
