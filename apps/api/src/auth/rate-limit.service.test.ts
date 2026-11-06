import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  connect: vi.fn<() => Promise<void>>(),
  mget: vi.fn<() => Promise<Array<string | null>>>(),
  del: vi.fn<() => Promise<number>>(),
  disconnect: vi.fn<() => void>(),
  constructorOptions: [] as unknown[],
  config: {
    REDIS_URL: 'redis://test.local:6379',
    AUTH_RATE_LIMIT_MAX_FAILURES: 5,
    AUTH_RATE_LIMIT_WINDOW_MIN: 15,
  },
}));

vi.mock('ioredis', () => ({
  Redis: class RedisMock {
    status = 'wait';
    constructor(_url: string, options: unknown) {
      mocks.constructorOptions.push(options);
    }
    on() {
      return this;
    }
    connect() {
      return mocks.connect();
    }
    mget() {
      return mocks.mget();
    }
    del() {
      return mocks.del();
    }
    disconnect() {
      return mocks.disconnect();
    }
    multi() {
      return {
        incr: () => this.multi(),
        pexpire: () => this.multi(),
        exec: async () => [],
      };
    }
  },
}));

vi.mock('../config.js', () => ({
  getConfig: () => mocks.config,
}));

import { LoginRateLimitService } from './rate-limit.service.js';

describe('LoginRateLimitService Redis failure cooldown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-05T10:00:00Z'));
    mocks.connect.mockReset().mockRejectedValue(new Error('redis down'));
    mocks.mget.mockReset().mockResolvedValue(['0', '0']);
    mocks.del.mockReset().mockResolvedValue(0);
    mocks.disconnect.mockReset();
    mocks.constructorOptions.length = 0;
    mocks.config.AUTH_RATE_LIMIT_MAX_FAILURES = 5;
    mocks.config.AUTH_RATE_LIMIT_WINDOW_MIN = 15;
  });

  afterEach(() => vi.useRealTimers());

  it('khởi tạo Redis trước khi xử lý request để tránh chia counter giữa memory/Redis', async () => {
    mocks.connect.mockResolvedValueOnce();
    const service = new LoginRateLimitService();
    await service.onModuleInit();
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.constructorOptions[0]).toMatchObject({ lazyConnect: true });
    service.onModuleDestroy();
  });

  it('connectTimeout=1000 và không reconnect liên tục trong cooldown', async () => {
    const service = new LoginRateLimitService();
    await expect(service.isBlocked('a@test.local', '127.0.0.1')).resolves.toBe(false);
    await expect(service.isBlocked('a@test.local', '127.0.0.1')).resolves.toBe(false);

    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.constructorOptions[0]).toMatchObject({ connectTimeout: 1_000 });

    vi.advanceTimersByTime(3_001);
    await expect(service.isBlocked('a@test.local', '127.0.0.1')).resolves.toBe(false);
    expect(mocks.connect).toHaveBeenCalledTimes(2);
  });

  it('Redis down vẫn giữ memory fallback đủ 5 lần', async () => {
    const service = new LoginRateLimitService();
    for (let i = 0; i < 5; i += 1) await service.recordFailure('b@test.local', '203.0.113.1');
    await expect(service.isBlocked('b@test.local', '203.0.113.1')).resolves.toBe(true);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
  });

  it('đóng Redis client khi module shutdown', async () => {
    const service = new LoginRateLimitService();
    await service.isBlocked('c@test.local', '127.0.0.1');
    service.onModuleDestroy();
    expect(mocks.disconnect).toHaveBeenCalledTimes(1);
  });

  it('dùng ngưỡng cấu hình cho MFA key riêng', async () => {
    mocks.config.AUTH_RATE_LIMIT_MAX_FAILURES = 3;
    const service = new LoginRateLimitService();
    for (let i = 0; i < 3; i += 1) await service.recordFailure('mfa:user-1', '203.0.113.9');
    await expect(service.isBlocked('mfa:user-1', '203.0.113.9')).resolves.toBe(true);
  });
});
