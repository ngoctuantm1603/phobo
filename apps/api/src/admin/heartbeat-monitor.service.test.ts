import { JobOutboxSystemRepository, OrganizationRepository } from '@phobo/database';
import { statfs } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:fs/promises', () => ({ statfs: vi.fn() }));

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://u:p@localhost:5432/phobo_test';
process.env.PHOBO_MASTER_KEYS ??= `k1:${Buffer.alloc(32, 7).toString('base64')}`;
process.env.SESSION_SECRET ??= 'x'.repeat(40);
process.env.MEDIA_PATH ??= '.';
import {
  HEARTBEAT_LAST_SEEN_HASH,
  HEARTBEAT_MISSED_DEDUP_KEY,
  HEARTBEAT_STATE_KEY,
  HeartbeatMonitorService,
  type WorkerHealthSnapshot,
} from './heartbeat-monitor.service.js';

class FakeRedis {
  status = 'ready';
  readonly strings = new Map<string, string>();
  readonly hashes = new Map<string, Map<string, string>>();
  failSetOnceKey: string | null = null;

  async connect() {}
  async scan() {
    return ['0', []] as [string, string[]];
  }
  async mget(...keys: string[]) {
    return keys.map((key) => this.strings.get(key) ?? null);
  }
  async hset(key: string, ...values: string[]) {
    const hash = this.hashes.get(key) ?? new Map<string, string>();
    for (let i = 0; i < values.length; i += 2) hash.set(values[i]!, values[i + 1]!);
    this.hashes.set(key, hash);
    return 1;
  }
  async hgetall(key: string) {
    return Object.fromEntries(this.hashes.get(key) ?? []);
  }
  async hdel(key: string, ...fields: string[]) {
    const hash = this.hashes.get(key);
    for (const field of fields) hash?.delete(field);
    return fields.length;
  }
  async get(key: string) {
    return this.strings.get(key) ?? null;
  }
  async exists(key: string) {
    return this.strings.has(key) ? 1 : 0;
  }
  async del(key: string) {
    this.strings.delete(key);
    return 1;
  }
  async set(key: string, value: string, ...args: Array<string | number>) {
    if (this.failSetOnceKey === key) {
      this.failSetOnceKey = null;
      throw new Error('redis set failed');
    }
    if (args.includes('NX') && this.strings.has(key)) return null;
    this.strings.set(key, value);
    return 'OK';
  }
}

function wire(service: HeartbeatMonitorService, redis: FakeRedis) {
  Object.defineProperty(service, 'getRedis', { value: () => redis });
}

function wireNoRedis(service: HeartbeatMonitorService) {
  Object.defineProperty(service, 'getRedis', { value: () => null });
}

describe('HeartbeatMonitorService', () => {
  it('giữ lastSeen bền >24h nên worker vẫn missing cho đến restored', async () => {
    const redis = new FakeRedis();
    const old = new Date('2026-11-03T00:00:00.000Z');
    redis.hashes.set(
      HEARTBEAT_LAST_SEEN_HASH,
      new Map([['w-old', JSON.stringify({ at: old.toISOString(), version: '1.0.0' })]]),
    );
    const service = new HeartbeatMonitorService();
    wire(service, redis);
    const snapshot = await service.snapshot(new Date('2026-11-05T12:00:00.000Z'));
    expect(snapshot.instances).toHaveLength(1);
    expect(snapshot.missing).toBe(true);
    expect(snapshot.lastSeenAt).toBe(old.toISOString());
  });

  it('prune worker id quá 30 ngày khỏi last-seen hash', async () => {
    const redis = new FakeRedis();
    redis.hashes.set(
      HEARTBEAT_LAST_SEEN_HASH,
      new Map([['w-stale', JSON.stringify({ at: '2026-09-01T00:00:00.000Z', version: '1.0.0' })]]),
    );
    const service = new HeartbeatMonitorService();
    wire(service, redis);

    const snapshot = await service.snapshot(new Date('2026-11-05T12:00:00.000Z'));
    expect(snapshot.instances).toEqual([]);
    expect(redis.hashes.get(HEARTBEAT_LAST_SEEN_HASH)?.has('w-stale')).toBe(false);
  });

  it('chỉ advance state khi transition confirmed; lỗi fanout được retry và dedup sau success', async () => {
    const redis = new FakeRedis();
    redis.strings.set(HEARTBEAT_STATE_KEY, 'healthy');
    const service = new HeartbeatMonitorService();
    wire(service, redis);
    const missing: WorkerHealthSnapshot = {
      instances: [{ workerId: 'w1', lastSeenAt: '2026-11-05T10:00:00.000Z', version: '1', ageSec: 301 }],
      missing: true,
      lastSeenAt: '2026-11-05T10:00:00.000Z',
    };
    Object.defineProperty(service, 'snapshot', { value: vi.fn().mockResolvedValue(missing) });
    const emit = vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue(undefined);
    Object.defineProperty(service, 'emitTransition', { value: emit });

    await service.checkAndEmit(new Date('2026-11-05T10:05:01.000Z'));
    expect(redis.strings.get(HEARTBEAT_STATE_KEY)).toBe('healthy');
    expect(redis.strings.has(HEARTBEAT_MISSED_DEDUP_KEY)).toBe(false);

    await service.checkAndEmit(new Date('2026-11-05T10:06:01.000Z'));
    expect(emit).toHaveBeenCalledTimes(2);
    expect(redis.strings.get(HEARTBEAT_STATE_KEY)).toBe('missing');
    expect(redis.strings.has(HEARTBEAT_MISSED_DEDUP_KEY)).toBe(true);
  });

  it('peer đang giữ lock thì không advance state', async () => {
    const redis = new FakeRedis();
    redis.strings.set(HEARTBEAT_STATE_KEY, 'healthy');
    redis.strings.set('phobo:alert:heartbeat_missed:lock', 'peer');
    const service = new HeartbeatMonitorService();
    wire(service, redis);
    Object.defineProperty(service, 'snapshot', {
      value: vi.fn().mockResolvedValue({
        instances: [{ workerId: 'w1', lastSeenAt: '2026-11-05T10:00:00.000Z', version: '1', ageSec: 301 }],
        missing: true,
        lastSeenAt: '2026-11-05T10:00:00.000Z',
      } satisfies WorkerHealthSnapshot),
    });
    const emit = vi.fn();
    Object.defineProperty(service, 'emitTransition', { value: emit });
    await service.checkAndEmit(new Date('2026-11-05T10:05:01.000Z'));
    expect(emit).not.toHaveBeenCalled();
    expect(redis.strings.get(HEARTBEAT_STATE_KEY)).toBe('healthy');
  });

  it('reuse transition token nếu DB đã chạy nhưng Redis dedup ghi lỗi', async () => {
    const redis = new FakeRedis();
    redis.strings.set(HEARTBEAT_STATE_KEY, 'healthy');
    redis.failSetOnceKey = HEARTBEAT_MISSED_DEDUP_KEY;
    const service = new HeartbeatMonitorService();
    wire(service, redis);
    const missing: WorkerHealthSnapshot = {
      instances: [{ workerId: 'w1', lastSeenAt: '2026-11-05T10:00:00.000Z', version: '1', ageSec: 301 }],
      missing: true,
      lastSeenAt: '2026-11-05T10:00:00.000Z',
    };
    Object.defineProperty(service, 'snapshot', { value: vi.fn().mockResolvedValue(missing) });
    const emit = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(service, 'emitTransition', { value: emit });

    await service.checkAndEmit(new Date('2026-11-05T10:05:01.000Z'));
    expect(redis.strings.get(HEARTBEAT_STATE_KEY)).toBe('healthy');
    await service.checkAndEmit(new Date('2026-11-05T10:06:01.000Z'));

    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[0]?.[1]).toBe(emit.mock.calls[1]?.[1]);
    expect(redis.strings.get(HEARTBEAT_STATE_KEY)).toBe('missing');
    expect(redis.strings.has(HEARTBEAT_MISSED_DEDUP_KEY)).toBe(true);
  });

  it('reconcile pending missed trước khi xử lý worker đã restored', async () => {
    const redis = new FakeRedis();
    redis.strings.set(HEARTBEAT_STATE_KEY, 'healthy');
    redis.failSetOnceKey = HEARTBEAT_MISSED_DEDUP_KEY;
    const service = new HeartbeatMonitorService();
    wire(service, redis);
    const snapshot = vi
      .fn()
      .mockResolvedValueOnce({
        instances: [{ workerId: 'w1', lastSeenAt: '2026-11-05T10:00:00.000Z', version: '1', ageSec: 301 }],
        missing: true,
        lastSeenAt: '2026-11-05T10:00:00.000Z',
      } satisfies WorkerHealthSnapshot)
      .mockResolvedValue({
        instances: [{ workerId: 'w1', lastSeenAt: '2026-11-05T10:06:00.000Z', version: '1', ageSec: 1 }],
        missing: false,
        lastSeenAt: '2026-11-05T10:06:00.000Z',
      } satisfies WorkerHealthSnapshot);
    Object.defineProperty(service, 'snapshot', { value: snapshot });
    const emit = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(service, 'emitTransition', { value: emit });

    await service.checkAndEmit(new Date('2026-11-05T10:05:01.000Z'));
    expect(redis.strings.get(HEARTBEAT_STATE_KEY)).toBe('healthy');

    await service.checkAndEmit(new Date('2026-11-05T10:06:01.000Z'));
    expect(emit.mock.calls.map((call) => call[0])).toEqual([
      'worker.heartbeat_missed',
      'worker.heartbeat_missed',
      'worker.heartbeat_restored',
    ]);
    expect(emit.mock.calls[0]?.[1]).toBe(emit.mock.calls[1]?.[1]);
    expect(redis.strings.get(HEARTBEAT_STATE_KEY)).toBe('healthy');
  });

  it('restored chỉ phát khi chuyển từ missing sang healthy', async () => {
    const redis = new FakeRedis();
    redis.strings.set(HEARTBEAT_STATE_KEY, 'missing');
    const service = new HeartbeatMonitorService();
    wire(service, redis);
    Object.defineProperty(service, 'snapshot', {
      value: vi.fn().mockResolvedValue({
        instances: [{ workerId: 'w1', lastSeenAt: '2026-11-05T10:06:00.000Z', version: '1', ageSec: 1 }],
        missing: false,
        lastSeenAt: '2026-11-05T10:06:00.000Z',
      } satisfies WorkerHealthSnapshot),
    });
    const emit = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(service, 'emitTransition', { value: emit });
    await service.checkAndEmit(new Date('2026-11-05T10:06:01.000Z'));
    await service.checkAndEmit(new Date('2026-11-05T10:07:01.000Z'));
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0]?.[0]).toBe('worker.heartbeat_restored');
    expect(redis.strings.get(HEARTBEAT_STATE_KEY)).toBe('healthy');
  });

  it('jobs.failure_rate và outbox.backlog dedup theo giờ, rồi phát cleared đúng một lần', async () => {
    const now = new Date('2026-11-06T05:20:00.000Z');
    const organizations = vi
      .spyOn(OrganizationRepository.prototype, 'listActiveIds')
      .mockResolvedValue([{ id: 'org-a' }, { id: 'org-b' }]);
    const failureCounts = vi
      .spyOn(JobOutboxSystemRepository.prototype, 'failureCountsSince')
      .mockImplementation(async (_since, organizationId) =>
        organizationId === 'org-a' ? [{ kind: 'publish', failed: 12 }] : [],
      );
    const staleBacklog = vi.spyOn(JobOutboxSystemRepository.prototype, 'staleBacklog').mockResolvedValue({
      pending: 60,
      oldestAt: new Date(now.getTime() - 15 * 60_000),
      topKind: 'publish',
    });
    const service = new HeartbeatMonitorService();
    wireNoRedis(service);
    const emit = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(service, 'emitSystemAlert', { value: emit });

    try {
      await service.checkOperationalAlerts(now);
      await service.checkOperationalAlerts(new Date(now.getTime() + 5 * 60_000));
      expect(emit.mock.calls.map((call) => call[0])).toEqual(['jobs.failure_rate', 'outbox.backlog']);
      expect(emit.mock.calls[0]?.[3]).toMatchObject({ kind: 'publish', failed: 12, window: '2026-11-06-05' });
      expect(emit.mock.calls[0]?.[4]).toBe('org-a');
      expect(failureCounts).toHaveBeenCalledWith(expect.any(Date), 'org-a');
      expect(failureCounts).toHaveBeenCalledWith(expect.any(Date), 'org-b');
      expect(emit.mock.calls[1]?.[3]).toMatchObject({ pending: 60, oldest_minutes: 15, top_kind: 'publish' });

      failureCounts.mockResolvedValue([]);
      staleBacklog.mockResolvedValue({ pending: 0, oldestAt: null, topKind: null });
      await service.checkOperationalAlerts(new Date(now.getTime() + 10 * 60_000));
      await service.checkOperationalAlerts(new Date(now.getTime() + 15 * 60_000));
      expect(emit.mock.calls.map((call) => call[0])).toEqual([
        'jobs.failure_rate',
        'outbox.backlog',
        'outbox.backlog_cleared',
      ]);
    } finally {
      organizations.mockRestore();
      failureCounts.mockRestore();
      staleBacklog.mockRestore();
    }
  });

  it('media disk low dedup 6 giờ và recovered chỉ phát khi chuyển trạng thái', async () => {
    const statfsMock = vi.mocked(statfs);
    statfsMock
      .mockResolvedValueOnce({ blocks: 100, bavail: 5 } as never)
      .mockResolvedValueOnce({ blocks: 100, bavail: 5 } as never)
      .mockResolvedValueOnce({ blocks: 100, bavail: 20 } as never)
      .mockResolvedValueOnce({ blocks: 100, bavail: 20 } as never);
    const service = new HeartbeatMonitorService();
    wireNoRedis(service);
    const emit = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(service, 'emitSystemAlert', { value: emit });
    const now = new Date('2026-11-06T05:20:00.000Z');

    await service.checkMediaDisk(now);
    await service.checkMediaDisk(new Date(now.getTime() + 15 * 60_000));
    await service.checkMediaDisk(new Date(now.getTime() + 30 * 60_000));
    await service.checkMediaDisk(new Date(now.getTime() + 45 * 60_000));

    expect(emit.mock.calls.map((call) => call[0])).toEqual(['media.disk_low', 'media.disk_recovered']);
    expect(emit.mock.calls[0]?.[3]).toMatchObject({ freePct: 5 });
    expect(emit.mock.calls[1]?.[3]).toMatchObject({ freePct: 20 });
  });
});
