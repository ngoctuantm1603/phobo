import { describe, expect, it } from 'vitest';
import type { MetaApiError } from './core.js';
import { TokenBucketRateLimiter, parseUsage } from './limiter.js';

describe('TokenBucketRateLimiter', () => {
  it('parse usage header và chặn request kế khi app usage >= 90%', async () => {
    let now = 1_000;
    const limiter = new TokenBucketRateLimiter({ now: () => now, highUsageRetryAfterMs: 30_000 });
    const usage = limiter.observe(
      'app-1',
      'page-1',
      new Headers({ 'x-app-usage': '{"call_count":91,"total_time":10,"total_cputime":12}' }),
    );
    expect(usage.app).toEqual({ callCount: 91, totalTime: 10, totalCpuTime: 12 });
    await expect(limiter.acquire('app-1', 'page-2')).rejects.toMatchObject<Partial<MetaApiError>>({
      kind: 'NOT_SENT',
      retryAfterMs: 30_000,
    });
    now += 30_001;
    await expect(limiter.acquire('app-1', 'page-2')).resolves.toBeUndefined();
  });

  it('page usage chỉ chặn page tương ứng; token bucket cạn trả retryAfterMs', async () => {
    let now = 10_000;
    const limiter = new TokenBucketRateLimiter({ capacity: 2, refillPerSecond: 1, now: () => now });
    limiter.observe(
      'app-1',
      'page-hot',
      new Headers({ 'x-page-usage': '{"call_count":95,"total_time":1,"total_cputime":1}' }),
    );
    await expect(limiter.acquire('app-1', 'page-hot')).rejects.toMatchObject({ kind: 'NOT_SENT' });
    await limiter.acquire('app-1', 'page-cool');
    await limiter.acquire('app-1', 'page-cool');
    await expect(limiter.acquire('app-1', 'page-cool')).rejects.toMatchObject({
      kind: 'NOT_SENT',
      retryAfterMs: 1000,
    });
    now += 1_000;
    await expect(limiter.acquire('app-1', 'page-cool')).resolves.toBeUndefined();
  });

  it('bỏ qua usage header lỗi định dạng', () => {
    expect(parseUsage('not-json')).toBeUndefined();
    expect(parseUsage('{"call_count":1}')).toBeUndefined();
  });
});
