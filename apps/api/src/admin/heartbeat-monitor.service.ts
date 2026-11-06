import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  DomainEventSystemRepository,
  JobOutboxSystemRepository,
  OrganizationRepository,
  withSystemTx,
} from '@phobo/database';
import { loggerOptions, systemContext } from '@phobo/shared';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import pino from 'pino';
import { APP_VERSION, getConfig } from '../config.js';

export const HEARTBEAT_KEY_PREFIX = 'phobo:worker:heartbeat:';
export const HEARTBEAT_LAST_SEEN_HASH = 'phobo:monitor:worker:last-seen';
export const HEARTBEAT_PRUNE_MS = 30 * 24 * 60 * 60_000;
export const HEARTBEAT_STATE_KEY = 'phobo:monitor:heartbeat:state';
export const HEARTBEAT_MISSED_DEDUP_KEY = 'phobo:alert:heartbeat_missed';
export const HEARTBEAT_RESTORED_DEDUP_KEY = 'phobo:alert:heartbeat_restored';
const HEARTBEAT_MISSED_LOCK_KEY = 'phobo:alert:heartbeat_missed:lock';
const HEARTBEAT_RESTORED_LOCK_KEY = 'phobo:alert:heartbeat_restored:lock';
const HEARTBEAT_MISSED_TRANSITION_KEY = 'phobo:monitor:heartbeat:transition:missed';
const HEARTBEAT_RESTORED_TRANSITION_KEY = 'phobo:monitor:heartbeat:transition:restored';
export const HEARTBEAT_MISSING_MS = 5 * 60_000;
export const HEARTBEAT_MONITOR_INTERVAL_MS = 60_000;
export const HEARTBEAT_DEDUP_SEC = 30 * 60;
export const OPERATION_ALERT_MONITOR_INTERVAL_MS = 5 * 60_000;
export const MEDIA_DISK_MONITOR_INTERVAL_MS = 15 * 60_000;
export const MEDIA_DISK_LOW_DEDUP_SEC = 6 * 60 * 60;
export const OUTBOX_BACKLOG_STATE_KEY = 'phobo:monitor:outbox-backlog:state';
export const MEDIA_DISK_STATE_KEY = 'phobo:monitor:media-disk:state';
const MEDIA_DISK_LOW_DEDUP_KEY = 'phobo:alert:media-disk-low';
const DISK_LOW_PCT = 10;

export interface WorkerHealthInstance {
  workerId: string;
  lastSeenAt: string;
  version: string;
  ageSec: number;
}

export interface WorkerHealthSnapshot {
  instances: WorkerHealthInstance[];
  missing: boolean;
  lastSeenAt: string | null;
}

interface PersistedHeartbeat {
  at: string;
  version: string;
}

interface PersistedTransition {
  token: string;
  lastSeenAt: string | null;
  checkedAt: string;
}

@Injectable()
export class HeartbeatMonitorService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = pino(
    loggerOptions({
      service: 'api',
      version: APP_VERSION,
      level: process.env.LOG_LEVEL ?? 'info',
      pretty: process.env.NODE_ENV === 'development',
    }),
  );
  private redis: Redis | null = null;
  private timer: NodeJS.Timeout | null = null;
  private operationAlertTimer: NodeJS.Timeout | null = null;
  private mediaDiskTimer: NodeJS.Timeout | null = null;
  private readonly fallbackState = new Map<string, string>();
  private readonly fallbackDedup = new Map<string, number>();

  onModuleInit(): void {
    if (getConfig().REDIS_URL) {
      this.timer = setInterval(() => void this.checkAndEmit(), HEARTBEAT_MONITOR_INTERVAL_MS);
      this.timer.unref();
      if (process.env.NODE_ENV !== 'test') void this.checkAndEmit();
    }
    this.operationAlertTimer = setInterval(
      () => void this.checkOperationalAlerts(),
      OPERATION_ALERT_MONITOR_INTERVAL_MS,
    );
    this.operationAlertTimer.unref();
    this.mediaDiskTimer = setInterval(() => void this.checkMediaDisk(), MEDIA_DISK_MONITOR_INTERVAL_MS);
    this.mediaDiskTimer.unref();
    if (process.env.NODE_ENV !== 'test') {
      void this.checkOperationalAlerts();
      void this.checkMediaDisk();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.operationAlertTimer) clearInterval(this.operationAlertTimer);
    if (this.mediaDiskTimer) clearInterval(this.mediaDiskTimer);
    this.timer = null;
    this.operationAlertTimer = null;
    this.mediaDiskTimer = null;
    this.redis?.disconnect();
    this.redis = null;
  }

  async pingRedis(): Promise<{ ok: boolean | null; latencyMs: number }> {
    const redis = this.getRedis();
    if (!redis) return { ok: null, latencyMs: 0 };
    const started = Date.now();
    try {
      await this.ensureConnected(redis);
      const pong = await redis.ping();
      return { ok: pong === 'PONG', latencyMs: Date.now() - started };
    } catch {
      return { ok: false, latencyMs: Date.now() - started };
    }
  }

  async snapshot(now = new Date()): Promise<WorkerHealthSnapshot> {
    const redis = this.getRedis();
    if (!redis) return { instances: [], missing: false, lastSeenAt: null };
    await this.ensureConnected(redis);
    const live = await this.scanLiveHeartbeats(redis);
    if (live.length > 0) {
      const args = live.flatMap((instance) => [
        instance.workerId,
        JSON.stringify({ at: instance.lastSeenAt, version: instance.version }),
      ]);
      await redis.hset(HEARTBEAT_LAST_SEEN_HASH, ...args);
    }

    const persisted = await redis.hgetall(HEARTBEAT_LAST_SEEN_HASH);
    const invalidIds: string[] = [];
    const instances: WorkerHealthInstance[] = [];
    for (const [workerId, raw] of Object.entries(persisted)) {
      const heartbeat = parseHeartbeat(raw);
      if (!heartbeat) {
        invalidIds.push(workerId);
        continue;
      }
      const seenMs = Date.parse(heartbeat.at);
      const ageMs = Math.max(0, now.getTime() - seenMs);
      if (ageMs > HEARTBEAT_PRUNE_MS) {
        invalidIds.push(workerId);
        continue;
      }
      instances.push({
        workerId,
        lastSeenAt: new Date(seenMs).toISOString(),
        version: heartbeat.version,
        ageSec: Math.floor(ageMs / 1000),
      });
    }
    if (invalidIds.length > 0) await redis.hdel(HEARTBEAT_LAST_SEEN_HASH, ...invalidIds);
    instances.sort((a, b) => a.workerId.localeCompare(b.workerId));
    const lastSeenMs = instances.reduce((max, item) => Math.max(max, Date.parse(item.lastSeenAt)), 0);
    return {
      instances,
      missing: instances.length > 0 && instances.every((item) => item.ageSec * 1000 >= HEARTBEAT_MISSING_MS),
      lastSeenAt: lastSeenMs ? new Date(lastSeenMs).toISOString() : null,
    };
  }

  async checkAndEmit(now = new Date()): Promise<void> {
    const redis = this.getRedis();
    if (!redis) return;
    try {
      if (!(await this.reconcilePendingTransitions(redis))) return;
      const snapshot = await this.snapshot(now);
      if (snapshot.instances.length === 0) return;
      const currentState = await redis.get(HEARTBEAT_STATE_KEY);
      if (!snapshot.missing) {
        if (currentState === 'missing') {
          const settled = await this.emitDedupedTransition(
            redis,
            'worker.heartbeat_restored',
            HEARTBEAT_RESTORED_DEDUP_KEY,
            HEARTBEAT_RESTORED_LOCK_KEY,
            snapshot,
            now,
          );
          if (!settled) return;
          await redis.set(HEARTBEAT_STATE_KEY, 'healthy');
          await redis.del(HEARTBEAT_RESTORED_TRANSITION_KEY);
          return;
        }
        await redis.set(HEARTBEAT_STATE_KEY, 'healthy');
        return;
      }

      if (currentState !== 'missing') {
        const settled = await this.emitDedupedTransition(
          redis,
          'worker.heartbeat_missed',
          HEARTBEAT_MISSED_DEDUP_KEY,
          HEARTBEAT_MISSED_LOCK_KEY,
          snapshot,
          now,
        );
        if (!settled) return;
        await redis.set(HEARTBEAT_STATE_KEY, 'missing');
        await redis.del(HEARTBEAT_MISSED_TRANSITION_KEY);
        return;
      }
      await redis.set(HEARTBEAT_STATE_KEY, 'missing');
    } catch (error) {
      this.logger.warn(
        { component: 'heartbeat-monitor', err: error instanceof Error ? error.message : String(error) },
        'heartbeat monitor fail',
      );
    }
  }

  async checkOperationalAlerts(now = new Date()): Promise<void> {
    try {
      const config = getConfig();
      const sys = systemContext('ops-alert-monitor');
      const outbox = new JobOutboxSystemRepository(sys);
      const organizations = await new OrganizationRepository(sys).listActiveIds();
      const since = new Date(now.getTime() - 60 * 60_000);
      const backlog = await outbox.staleBacklog(config.ALERT_OUTBOX_BACKLOG_MIN * 60_000, now);
      const window = hourWindow(now);

      for (const organization of organizations) {
        const failures = await outbox.failureCountsSince(since, organization.id);
        for (const failure of failures) {
          if (failure.failed < config.ALERT_JOB_FAILURES_PER_HOUR) continue;
          const dedupKey = `phobo:alert:jobs-failure-rate:${organization.id}:${failure.kind}:${window}`;
          if (await this.hasDedup(dedupKey, now)) continue;
          await this.emitSystemAlert(
            'jobs.failure_rate',
            'job_outbox',
            `failure-rate:${organization.id}:${failure.kind}:${window}`,
            { kind: failure.kind, failed: failure.failed, window },
            organization.id,
          );
          await this.markDedup(dedupKey, 2 * 60 * 60, now);
        }
      }

      const backlogActive = backlog.pending >= config.ALERT_OUTBOX_BACKLOG_COUNT;
      const previousState = await this.getMonitorState(OUTBOX_BACKLOG_STATE_KEY);
      if (backlogActive) {
        const dedupKey = `phobo:alert:outbox-backlog:${window}`;
        if (!(await this.hasDedup(dedupKey, now))) {
          const oldestMinutes = backlog.oldestAt
            ? Math.max(0, Math.floor((now.getTime() - backlog.oldestAt.getTime()) / 60_000))
            : 0;
          await this.emitSystemAlert('outbox.backlog', 'job_outbox', `backlog:${window}`, {
            pending: backlog.pending,
            oldest_minutes: oldestMinutes,
            top_kind: backlog.topKind ?? 'unknown',
          });
          await this.markDedup(dedupKey, 2 * 60 * 60, now);
        }
        await this.setMonitorState(OUTBOX_BACKLOG_STATE_KEY, 'active');
      } else if (previousState === 'active') {
        await this.emitSystemAlert('outbox.backlog_cleared', 'job_outbox', `backlog-cleared:${window}`, {});
        await this.setMonitorState(OUTBOX_BACKLOG_STATE_KEY, 'clear');
      } else if (!previousState) {
        await this.setMonitorState(OUTBOX_BACKLOG_STATE_KEY, 'clear');
      }
    } catch (error) {
      this.logger.warn(
        { component: 'operation-alert-monitor', err: error instanceof Error ? error.message : String(error) },
        'operation alert monitor fail',
      );
    }
  }

  async checkMediaDisk(now = new Date()): Promise<void> {
    try {
      const mediaPath = getConfig().MEDIA_PATH;
      const stats = await statfs(mediaPath);
      const blocks = Number(stats.blocks);
      const freePct = blocks > 0 ? (Number(stats.bavail) / blocks) * 100 : 0;
      const previousState = await this.getMonitorState(MEDIA_DISK_STATE_KEY);
      if (freePct < DISK_LOW_PCT) {
        if (!(await this.hasDedup(MEDIA_DISK_LOW_DEDUP_KEY, now))) {
          const window = sixHourWindow(now);
          await this.emitSystemAlert('media.disk_low', 'media_disk', `disk-low-monitor:${window}`, {
            freePct: Math.round(freePct * 100) / 100,
            checkedAt: now.toISOString(),
          });
          await this.markDedup(MEDIA_DISK_LOW_DEDUP_KEY, MEDIA_DISK_LOW_DEDUP_SEC, now);
        }
        await this.setMonitorState(MEDIA_DISK_STATE_KEY, 'low');
        return;
      }

      if (previousState === 'low') {
        await this.emitSystemAlert(
          'media.disk_recovered',
          'media_disk',
          `disk-recovered:${hourWindow(now)}`,
          {
            freePct: Math.round(freePct * 100) / 100,
            checkedAt: now.toISOString(),
          },
        );
      }
      await this.setMonitorState(MEDIA_DISK_STATE_KEY, 'healthy');
    } catch (error) {
      this.logger.warn(
        { component: 'media-disk-monitor', err: error instanceof Error ? error.message : String(error) },
        'media disk monitor fail',
      );
    }
  }

  private getRedis(): Redis | null {
    const url = getConfig().REDIS_URL;
    if (!url) return null;
    if (!this.redis) {
      this.redis = new Redis(url, {
        lazyConnect: true,
        connectTimeout: 1000,
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
      });
      this.redis.on('error', () => undefined);
    }
    return this.redis;
  }

  private async ensureConnected(redis: Redis): Promise<void> {
    if (redis.status !== 'ready') await redis.connect();
  }

  private async scanLiveHeartbeats(redis: Redis): Promise<WorkerHealthInstance[]> {
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await redis.scan(cursor, 'MATCH', `${HEARTBEAT_KEY_PREFIX}*`, 'COUNT', 100);
      cursor = next;
      keys.push(...batch);
    } while (cursor !== '0');
    if (keys.length === 0) return [];
    const values = await redis.mget(...keys);
    const now = Date.now();
    const result: WorkerHealthInstance[] = [];
    for (let i = 0; i < keys.length; i += 1) {
      const raw = values[i];
      const heartbeat = raw ? parseHeartbeat(raw) : null;
      if (!heartbeat) continue;
      const seenMs = Date.parse(heartbeat.at);
      result.push({
        workerId: keys[i]!.slice(HEARTBEAT_KEY_PREFIX.length),
        lastSeenAt: new Date(seenMs).toISOString(),
        version: heartbeat.version,
        ageSec: Math.max(0, Math.floor((now - seenMs) / 1000)),
      });
    }
    return result;
  }

  private async emitTransition(
    type: 'worker.heartbeat_missed' | 'worker.heartbeat_restored',
    transitionToken: string,
    snapshot: WorkerHealthSnapshot,
    now: Date,
  ): Promise<void> {
    const sys = systemContext('ops-heartbeat-monitor');
    const organizations = await new OrganizationRepository(sys).listActiveIds();
    await withSystemTx(sys, async (tx) => {
      const events = new DomainEventSystemRepository(sys, tx);
      // One cross-org system transaction prevents partial fanout if any append fails.
      for (const organization of organizations) {
        await events.appendIdempotentForOrganization(
          organization.id,
          {
            type,
            aggregateType: 'worker',
            aggregateId: `heartbeat:${transitionToken}`,
            payload: {
              ...(snapshot.lastSeenAt ? { lastSeenAt: snapshot.lastSeenAt } : {}),
              checkedAt: now.toISOString(),
            },
          },
          ['notify'],
        );
      }
    });
  }

  private async emitDedupedTransition(
    redis: Redis,
    type: 'worker.heartbeat_missed' | 'worker.heartbeat_restored',
    dedupKey: string,
    lockKey: string,
    snapshot: WorkerHealthSnapshot,
    now: Date,
  ): Promise<boolean> {
    const transitionKey =
      type === 'worker.heartbeat_missed'
        ? HEARTBEAT_MISSED_TRANSITION_KEY
        : HEARTBEAT_RESTORED_TRANSITION_KEY;
    if (await redis.exists(dedupKey)) return true;
    const lockToken = `${process.pid}:${now.getTime()}`;
    const locked = await redis.set(lockKey, lockToken, 'EX', 30, 'NX');
    if (locked !== 'OK') return false;
    try {
      if (await redis.exists(dedupKey)) return true;
      let transition = parseTransition(await redis.get(transitionKey));
      if (!transition) {
        const proposed: PersistedTransition = {
          token: `${type}:${randomUUID()}`,
          lastSeenAt: snapshot.lastSeenAt,
          checkedAt: now.toISOString(),
        };
        await redis.set(transitionKey, JSON.stringify(proposed), 'NX');
        transition = parseTransition(await redis.get(transitionKey)) ?? proposed;
      }
      await this.emitTransition(
        type,
        transition.token,
        { ...snapshot, lastSeenAt: transition.lastSeenAt },
        new Date(transition.checkedAt),
      );
      await redis.set(dedupKey, now.toISOString(), 'EX', HEARTBEAT_DEDUP_SEC, 'NX');
      return true;
    } finally {
      if ((await redis.get(lockKey)) === lockToken) await redis.del(lockKey);
    }
  }

  private async reconcilePendingTransitions(redis: Redis): Promise<boolean> {
    const pending = [
      {
        type: 'worker.heartbeat_missed' as const,
        transitionKey: HEARTBEAT_MISSED_TRANSITION_KEY,
        dedupKey: HEARTBEAT_MISSED_DEDUP_KEY,
        lockKey: HEARTBEAT_MISSED_LOCK_KEY,
        targetState: 'missing',
      },
      {
        type: 'worker.heartbeat_restored' as const,
        transitionKey: HEARTBEAT_RESTORED_TRANSITION_KEY,
        dedupKey: HEARTBEAT_RESTORED_DEDUP_KEY,
        lockKey: HEARTBEAT_RESTORED_LOCK_KEY,
        targetState: 'healthy',
      },
    ];
    for (const item of pending) {
      const transition = parseTransition(await redis.get(item.transitionKey));
      if (!transition) continue;
      const snapshot: WorkerHealthSnapshot = {
        instances: [],
        missing: item.targetState === 'missing',
        lastSeenAt: transition.lastSeenAt,
      };
      const settled = await this.emitDedupedTransition(
        redis,
        item.type,
        item.dedupKey,
        item.lockKey,
        snapshot,
        new Date(transition.checkedAt),
      );
      if (!settled) return false;
      await redis.set(HEARTBEAT_STATE_KEY, item.targetState);
      await redis.del(item.transitionKey);
    }
    return true;
  }

  private async emitSystemAlert(
    type: string,
    aggregateType: string,
    aggregateId: string,
    payload: Record<string, string | number | boolean | null>,
    organizationId?: string,
  ): Promise<void> {
    const sys = systemContext('ops-alert-monitor');
    const organizations = organizationId
      ? [{ id: organizationId }]
      : await new OrganizationRepository(sys).listActiveIds();
    await withSystemTx(sys, async (tx) => {
      const events = new DomainEventSystemRepository(sys, tx);
      for (const organization of organizations) {
        await events.appendIdempotentForOrganization(
          organization.id,
          { type, aggregateType, aggregateId, payload },
          ['notify'],
        );
      }
    });
  }

  private async getMonitorState(key: string): Promise<string | null> {
    const redis = this.getRedis();
    if (redis) {
      try {
        await this.ensureConnected(redis);
        const value = await redis.get(key);
        if (value !== null) this.fallbackState.set(key, value);
        return value ?? this.fallbackState.get(key) ?? null;
      } catch {
        // Continue with process-local state while Redis is unavailable.
      }
    }
    return this.fallbackState.get(key) ?? null;
  }

  private async setMonitorState(key: string, value: string): Promise<void> {
    this.fallbackState.set(key, value);
    const redis = this.getRedis();
    if (!redis) return;
    try {
      await this.ensureConnected(redis);
      await redis.set(key, value);
    } catch {
      // Process-local state keeps transition semantics until Redis recovers.
    }
  }

  private async hasDedup(key: string, now: Date): Promise<boolean> {
    const fallbackUntil = this.fallbackDedup.get(key);
    if (fallbackUntil !== undefined) {
      if (fallbackUntil > now.getTime()) return true;
      this.fallbackDedup.delete(key);
    }
    const redis = this.getRedis();
    if (!redis) return false;
    try {
      await this.ensureConnected(redis);
      return (await redis.exists(key)) === 1;
    } catch {
      return false;
    }
  }

  private async markDedup(key: string, ttlSec: number, now: Date): Promise<void> {
    this.fallbackDedup.set(key, now.getTime() + ttlSec * 1000);
    const redis = this.getRedis();
    if (!redis) return;
    try {
      await this.ensureConnected(redis);
      await redis.set(key, now.toISOString(), 'EX', ttlSec, 'NX');
    } catch {
      // DB idempotency plus process-local TTL prevents duplicate fan-out in fallback mode.
    }
  }
}

function hourWindow(now: Date): string {
  return now.toISOString().slice(0, 13).replace('T', '-');
}

function sixHourWindow(now: Date): string {
  const iso = now.toISOString();
  const hour = Math.floor(now.getUTCHours() / 6) * 6;
  return `${iso.slice(0, 10)}-${String(hour).padStart(2, '0')}`;
}

function parseHeartbeat(raw: string): PersistedHeartbeat | null {
  try {
    const value = JSON.parse(raw) as Partial<PersistedHeartbeat>;
    if (
      typeof value.at !== 'string' ||
      !Number.isFinite(Date.parse(value.at)) ||
      typeof value.version !== 'string'
    ) {
      return null;
    }
    return { at: value.at, version: value.version };
  } catch {
    return null;
  }
}

function parseTransition(raw: string | null): PersistedTransition | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PersistedTransition>;
    if (
      typeof value.token !== 'string' ||
      (value.lastSeenAt !== null && typeof value.lastSeenAt !== 'string') ||
      typeof value.checkedAt !== 'string' ||
      !Number.isFinite(Date.parse(value.checkedAt))
    ) {
      return null;
    }
    return { token: value.token, lastSeenAt: value.lastSeenAt ?? null, checkedAt: value.checkedAt };
  } catch {
    return null;
  }
}
