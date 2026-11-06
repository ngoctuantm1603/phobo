import { statfs } from 'node:fs/promises';
import { Inject, Injectable } from '@nestjs/common';
import { DomainEventSystemRepository, JobOutboxSystemRepository, pingDatabase } from '@phobo/database';
import { systemContext } from '@phobo/shared';
import { APP_VERSION, getConfig } from '../config.js';
import {
  HeartbeatMonitorService,
  type WorkerHealthInstance,
  type WorkerHealthSnapshot,
} from './heartbeat-monitor.service.js';

const OUTBOX_DEGRADED_AGE_SEC = 10 * 60;
const DISK_DEGRADED_PCT = 10;

export interface HealthReport {
  status: 'ok' | 'degraded' | 'down';
  db: { ok: boolean; latencyMs: number };
  redis: { ok: boolean | null; latencyMs: number };
  worker: { instances: WorkerHealthInstance[]; missing: boolean };
  outbox: { pending: number; oldestPendingAgeSec: number | null; claimedStale: number };
  deliveries: { pending: number; failed: number };
  disk: {
    mediaPath: string;
    freeBytes: number;
    freePct: number;
    error?: 'MEDIA_PATH_UNAVAILABLE';
  };
  version: string;
  time: string;
}

@Injectable()
export class HealthService {
  constructor(@Inject(HeartbeatMonitorService) private readonly heartbeat: HeartbeatMonitorService) {}

  async check(now = new Date()): Promise<HealthReport> {
    const dbStarted = Date.now();
    const dbOk = await pingDatabase();
    const db = { ok: dbOk, latencyMs: Date.now() - dbStarted };
    const redis = await this.heartbeat.pingRedis();

    let worker: WorkerHealthSnapshot = { instances: [], missing: false, lastSeenAt: null };
    try {
      worker = await this.heartbeat.snapshot(now);
    } catch {
      // Redis failure is reflected by redis.ok=false; health response must still be available.
    }

    const outbox = { pending: 0, oldestPendingAgeSec: null as number | null, claimedStale: 0 };
    const deliveries = { pending: 0, failed: 0 };
    if (dbOk) {
      const sys = systemContext('ops-health');
      const outboxRepo = new JobOutboxSystemRepository(sys);
      const eventRepo = new DomainEventSystemRepository(sys);
      try {
        const [pending, oldest, claimedStale, pendingDeliveries, failedDeliveries] = await Promise.all([
          outboxRepo.countPending(now),
          outboxRepo.oldestPending(now),
          outboxRepo.countClaimedStale(undefined, now),
          eventRepo.countByStatus('pending'),
          eventRepo.countByStatus('failed'),
        ]);
        outbox.pending = pending;
        outbox.oldestPendingAgeSec = oldest
          ? Math.max(0, Math.floor((now.getTime() - oldest.getTime()) / 1000))
          : null;
        outbox.claimedStale = claimedStale;
        deliveries.pending = pendingDeliveries;
        deliveries.failed = failedDeliveries;
      } catch {
        // DB health already provides the primary signal; keep a stable response shape.
      }
    }

    const disk = await diskHealth(getConfig().MEDIA_PATH);
    return {
      status: healthStatus({
        dbOk,
        redisOk: redis.ok,
        workerMissing: worker.missing,
        oldestPendingAgeSec: outbox.oldestPendingAgeSec,
        diskFreePct: disk.freePct,
        diskError: disk.error,
      }),
      db,
      redis,
      worker: { instances: worker.instances, missing: worker.missing },
      outbox,
      deliveries,
      disk,
      version: APP_VERSION,
      time: now.toISOString(),
    };
  }
}

export async function diskHealth(mediaPath: string): Promise<HealthReport['disk']> {
  try {
    const stats = await statfs(mediaPath);
    const freeBytes = Number(stats.bsize) * Number(stats.bavail);
    const totalBytes = Number(stats.bsize) * Number(stats.blocks);
    return {
      mediaPath,
      freeBytes,
      freePct: totalBytes > 0 ? (freeBytes / totalBytes) * 100 : 0,
    };
  } catch {
    return { mediaPath, freeBytes: 0, freePct: 0, error: 'MEDIA_PATH_UNAVAILABLE' };
  }
}

export function healthStatus(input: {
  dbOk: boolean;
  redisOk: boolean | null;
  workerMissing: boolean;
  oldestPendingAgeSec: number | null;
  diskFreePct: number;
  diskError?: HealthReport['disk']['error'];
}): HealthReport['status'] {
  if (!input.dbOk) return 'down';
  if (
    input.redisOk === false ||
    input.workerMissing ||
    (input.oldestPendingAgeSec ?? 0) > OUTBOX_DEGRADED_AGE_SEC ||
    input.diskError === 'MEDIA_PATH_UNAVAILABLE' ||
    input.diskFreePct < DISK_DEGRADED_PCT
  ) {
    return 'degraded';
  }
  return 'ok';
}
