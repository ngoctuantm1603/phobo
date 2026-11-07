import { spawnSync } from 'node:child_process';

const count = Number(process.argv[2] ?? 5);
if (!Number.isSafeInteger(count) || count < 1 || count > 100) {
  console.error('Usage: pnpm e2e:repeat [count 1..100]');
  process.exit(2);
}

const started = Date.now();
for (let run = 1; run <= count; run++) {
  console.log(`\n[E2E repeat] Run ${run}/${count}`);
  const result = spawnSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['--filter', '@phobo/web-e2e', 'e2e'],
    { stdio: 'inherit', shell: process.platform === 'win32' },
  );
  if (result.error || result.status !== 0) {
    console.error(`[E2E repeat] FAIL ${run}/${count} (${Math.round((Date.now() - started) / 1000)}s)`);
    if (result.error) console.error(result.error.message);
    process.exit(result.status || 1);
  }
  console.log(`[E2E repeat] PASS ${run}/${count}`);
}
console.log(`[E2E repeat] PASS ${count}/${count} (${Math.round((Date.now() - started) / 1000)}s)`);
