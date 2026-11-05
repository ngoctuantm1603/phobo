import { describe, expect, it } from 'vitest';
import { healthStatus } from './health.service.js';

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
});
