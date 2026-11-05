import { hostname } from 'node:os';
import { Redis } from 'ioredis';
import pino from 'pino';
import { baseEnvSchema, parseEnv, PINO_REDACT_PATHS } from '@phobo/shared';
import { disconnectPrisma, pingDatabase } from '@phobo/database';
import { beat, HEARTBEAT_INTERVAL_MS } from './heartbeat.js';

const env = parseEnv(baseEnvSchema, process.env);
const log = pino({ level: env.LOG_LEVEL, redact: { paths: PINO_REDACT_PATHS, censor: '***' } });
const workerId = `${hostname()}-${process.pid}`;
const version = process.env.PHOBO_VERSION ?? '0.0.1';

const redis = env.REDIS_URL ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 }) : null;
redis?.on('error', (e) => log.warn({ err: e.message }, 'redis error'));

log.info(
  { workerId, db: await pingDatabase(), redis: Boolean(redis) },
  'PhoBo worker khởi động (DB-00: chưa có processor)',
);

const timer = setInterval(() => {
  if (redis) beat(redis, workerId, version).catch((e) => log.warn({ err: e.message }, 'heartbeat fail'));
}, HEARTBEAT_INTERVAL_MS);
if (redis) await beat(redis, workerId, version).catch(() => undefined);

async function shutdown(signal: string) {
  log.info({ signal }, 'worker dừng');
  clearInterval(timer);
  redis?.disconnect();
  await disconnectPrisma();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
