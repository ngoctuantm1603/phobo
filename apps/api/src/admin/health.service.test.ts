import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diskHealth, healthStatus } from './health.service.js';

describe('healthStatus', () => {
  const healthy = {
    dbOk: true,
    redisOk: true,
    workerMissing: false,
    oldestPendingAgeSec: 10,
    diskFreePct: 50,
  } as const;

  it('DB fail luôn down', () => {
    expect(healthStatus({ ...healthy, dbOk: false })).toBe('down');
  });

  it.each([
    ['redis fail', { redisOk: false }],
    ['worker missing', { workerMissing: true }],
    ['outbox > 10 phút', { oldestPendingAgeSec: 601 }],
    ['disk < 10%', { diskFreePct: 9.99 }],
  ])('%s => degraded', (_name, patch) => {
    expect(healthStatus({ ...healthy, ...patch })).toBe('degraded');
  });

  it('redis không cấu hình vẫn có thể ok', () => {
    expect(healthStatus({ ...healthy, redisOk: null })).toBe('ok');
  });

  it('MEDIA_PATH không đọc được trả mã lỗi rõ ràng và degraded', async () => {
    const disk = await diskHealth(join(tmpdir(), 'phobo-web03-media-path-does-not-exist', 'media'));

    expect(disk).toEqual({
      mediaPath: expect.any(String),
      freeBytes: 0,
      freePct: 0,
      error: 'MEDIA_PATH_UNAVAILABLE',
    });
    expect(healthStatus({ ...healthy, diskFreePct: disk.freePct, diskError: disk.error })).toBe('degraded');
  });
});
