import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const workspace = resolve(here, '../../..');
const isWindows = process.platform === 'win32';
const child = spawn(
  isWindows ? 'pnpm --filter @phobo/worker start' : 'pnpm',
  isWindows ? [] : ['--filter', '@phobo/worker', 'start'],
  {
    cwd: workspace,
    env: process.env,
    stdio: 'inherit',
    shell: isWindows,
  },
);

let ready = false;
const server = createServer((request, response) => {
  if (request.url !== '/ready' || !ready) {
    response.writeHead(503).end('starting');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
});

const timer = setTimeout(() => {
  ready = true;
  server.listen(3789, '127.0.0.1');
}, 1_000);

child.once('exit', (code) => {
  clearTimeout(timer);
  server.close();
  process.exit(code ?? 1);
});

function stop() {
  clearTimeout(timer);
  server.close();
  child.kill('SIGTERM');
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
