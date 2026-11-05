import { hostname } from 'node:os';
import { Redis } from 'ioredis';
import pino from 'pino';
import { baseEnvSchema, loggerOptions, parseEnv } from '@phobo/shared';
import { disconnectPrisma, pingDatabase } from '@phobo/database';
import { beat, HEARTBEAT_INTERVAL_MS } from './heartbeat.js';
import { checkMediaDisk, processMediaBatch } from './processors/media-process.js';

const env = parseEnv(baseEnvSchema, process.env);
const workerId = `${hostname()}-${process.pid}`;
const version = process.env.PHOBO_VERSION ?? '0.0.1';
const log = pino(loggerOptions({ service: 'worker', version, level: env.LOG_LEVEL }));

const redis = env.REDIS_URL ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 }) : null;
redis?.on('error', (e) => log.warn({ err: e.message }, 'redis error'));

log.info(
  { workerId, db: await pingDatabase(), redis: Boolean(redis) },
  'PhoBo worker khởi động (DB-00: chưa có processor)',
);

const timer = setInterval(() => {
  if (redis) beat(redis, workerId, version).catch((e) => log.warn({ err: e.message }, 'heartbeat fail'));
}, HEARTBEAT_INTERVAL_MS);
// TODO(OUTBOX-01): chuyển polling tối thiểu sang processor registry/dispatcher chính thức.
let processing = false;
const mediaTimer = setInterval(() => {
  if (processing) return;
  processing = true;
  void processMediaBatch()
    .catch((e: unknown) =>
      log.warn({ err: e instanceof Error ? e.message : String(e) }, 'media process fail'),
    )
    .finally(() => {
      processing = false;
    });
}, 10_000);
const diskTimer = setInterval(() => {
  void checkMediaDisk().catch((e: unknown) =>
    log.warn({ err: e instanceof Error ? e.message : String(e) }, 'media disk monitor fail'),
  );
}, 60 * 60_000);
void checkMediaDisk().catch((e: unknown) =>
  log.warn({ err: e instanceof Error ? e.message : String(e) }, 'media disk monitor fail'),
);
if (redis) await beat(redis, workerId, version).catch(() => undefined);

async function shutdown(signal: string) {
  log.info({ signal }, 'worker dừng');
  clearInterval(timer);
  clearInterval(mediaTimer);
  clearInterval(diskTimer);
  redis?.disconnect();
  await disconnectPrisma();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
