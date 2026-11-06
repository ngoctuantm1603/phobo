import { hostname } from 'node:os';
import { Redis } from 'ioredis';
import pino from 'pino';
import { createMetaAdapter } from '@phobo/meta-adapter';
import { disconnectPrisma, pingDatabase } from '@phobo/database';
import { createStorage } from '@phobo/storage';
import { loggerOptions, parseEnv, workerEnvSchema } from '@phobo/shared';
import { OutboxDispatcher } from './dispatcher/dispatcher.js';
import { beat, HEARTBEAT_INTERVAL_MS } from './heartbeat.js';
import { checkMediaDisk, processMediaJob } from './processors/media-process.js';
import { processPublish } from './processors/publish.js';
import { processInsightsSync } from './processors/insights-sync.js';
import { processReconcile } from './processors/reconcile.js';
import { runMaintenance } from './processors/maintenance.js';
import { processNotifyDeliveries, scheduleNotifyConsumer } from './processors/notify.js';
import { registerProcessor, scheduleMaintenance, startRegisteredProcessors } from './processors/registry.js';
import { WorkerSecrets } from './secrets.js';
import { startPublicationScheduler } from './scheduler/publications.js';
import { registerInsightsDailyCron } from './cron/insights-daily.js';

const env = parseEnv(workerEnvSchema, process.env);
const workerId = hostname() + '-' + process.pid;
const version = process.env.PHOBO_VERSION ?? '0.0.1';
const log = pino(loggerOptions({ service: 'worker', version, level: env.LOG_LEVEL }));
const storage = createStorage({ MEDIA_PATH: env.MEDIA_PATH });
const redis = env.REDIS_URL ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 }) : null;
redis?.on('error', (e) => log.warn({ err: e.message }, 'redis error'));

if (!env.REDIS_URL) throw new Error('REDIS_URL bắt buộc để chạy OUTBOX-01 worker');

const adapter =
  env.META_APP_ID && env.META_APP_SECRET
    ? createMetaAdapter(env, {
        logger: log.child({ component: 'meta-adapter' }),
        loadMedia: async (storageKey) => ({ data: await storage.get(storageKey) }),
        openMedia: (storageKey) => storage.openMedia(storageKey),
      })
    : null;
const secrets = new WorkerSecrets(process.env);

registerProcessor('media_process', async (job) => {
  await processMediaJob(job.aggregateId);
});
registerProcessor('maintenance', async (job, ctx) => {
  await runMaintenance(job.payload, ctx);
});
registerProcessor('notify', async (_job, ctx) => {
  await processNotifyDeliveries(ctx);
});
registerProcessor('publish', processPublish);
registerProcessor('reconcile', processReconcile);
registerProcessor('insights_sync', processInsightsSync);

const dispatcher = new OutboxDispatcher({
  redisUrl: env.REDIS_URL,
  pollMs: env.OUTBOX_POLL_MS,
  staleMs: env.OUTBOX_STALE_MS,
  logger: log.child({ component: 'outbox-dispatcher' }),
});
const processors = await startRegisteredProcessors({
  redisUrl: env.REDIS_URL,
  logger: log,
  secrets,
  adapter,
  storage,
  concurrency: {
    publish: env.WORKER_CONCURRENCY_PUBLISH,
    reconcile: env.WORKER_CONCURRENCY_RECONCILE,
    insights_sync: env.WORKER_CONCURRENCY_INSIGHTS_SYNC,
    media_process: env.WORKER_CONCURRENCY_MEDIA_PROCESS,
    notify: env.WORKER_CONCURRENCY_NOTIFY,
    maintenance: env.WORKER_CONCURRENCY_MAINTENANCE,
  },
});
const maintenanceQueue = processors.queues.find((queue) => queue.name === 'maintenance');
if (maintenanceQueue) await scheduleMaintenance(maintenanceQueue);
const notifyQueue = processors.queues.find((queue) => queue.name === 'notify');
if (notifyQueue) await scheduleNotifyConsumer(notifyQueue);
const insightsQueue = processors.queues.find((queue) => queue.name === 'insights_sync');
if (insightsQueue) await registerInsightsDailyCron(insightsQueue);
dispatcher.start();
const stopPublicationScheduler = startPublicationScheduler(log.child({ component: 'publication-scheduler' }));

log.info(
  { workerId, db: await pingDatabase(), redis: true, processors: processors.workers.length },
  'PhoBo worker khởi động',
);

const heartbeatTimer = setInterval(() => {
  if (redis) beat(redis, workerId, version).catch((e) => log.warn({ err: e.message }, 'heartbeat fail'));
}, HEARTBEAT_INTERVAL_MS);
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
  clearInterval(heartbeatTimer);
  clearInterval(diskTimer);
  stopPublicationScheduler();
  await dispatcher.stop();
  await Promise.all(processors.workers.map((worker) => worker.close()));
  await Promise.all(processors.queues.map((queue) => queue.close()));
  redis?.disconnect();
  await disconnectPrisma();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
