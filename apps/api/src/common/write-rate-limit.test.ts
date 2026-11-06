import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { hashSessionToken } from '@phobo/auth';
import { describe, expect, it } from 'vitest';
import { classifyWriteRoute, writeRateLimitSubject, WriteRateLimiter } from './write-rate-limit.js';

describe('general write-route limiter', () => {
  it('limits writes, excludes GET and separately throttled auth/invitation endpoints', () => {
    expect(classifyWriteRoute('GET', '/api/v1/content')).toBeNull();
    expect(classifyWriteRoute('POST', '/api/v1/auth/login')).toBeNull();
    expect(classifyWriteRoute('POST', '/api/v1/auth/mfa/verify')).toBeNull();
    expect(classifyWriteRoute('POST', '/api/v1/invitations/accept')).toBeNull();
    expect(classifyWriteRoute('POST', '/api/v1/media')).toBe('upload');
    expect(classifyWriteRoute('POST', '/api/v1/campaigns/abc/generate')).toBe('heavy');
    expect(classifyWriteRoute('POST', '/api/v1/insights/sync')).toBe('heavy');
    expect(classifyWriteRoute('PATCH', '/api/v1/content/abc')).toBe('write');
  });

  it('121st request is blocked, with Retry-After, while 0 disables the counter', async () => {
    const limiter = new WriteRateLimiter();
    for (let i = 0; i < 120; i += 1) {
      expect((await limiter.consume('api:write:session:one', 120)).allowed).toBe(true);
    }
    const blocked = await limiter.consume('api:write:session:one', 120);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfter).toBeGreaterThan(0);
    expect((await limiter.consume('api:write:session:one', 0)).allowed).toBe(true);
    expect((await limiter.consume('api:write:session:two', 120)).allowed).toBe(true);
    limiter.close();
  });

  it('keys authenticated writes by the session cookie hash without exposing the cookie', () => {
    const rawSession = 'opaque-session-token';
    expect(writeRateLimitSubject('127.0.0.1', rawSession)).toBe(`session:${hashSessionToken(rawSession)}`);
    expect(writeRateLimitSubject('127.0.0.1')).toBe('ip:127.0.0.1');
  });

  it('isolates counters between test app limiter instances', async () => {
    const first = new WriteRateLimiter();
    const second = new WriteRateLimiter();
    expect((await first.consume('api:write:write:session:same', 1)).allowed).toBe(true);
    expect((await first.consume('api:write:write:session:same', 1)).allowed).toBe(false);
    expect((await second.consume('api:write:write:session:same', 1)).allowed).toBe(true);
    first.close();
    second.close();
  });

  it.runIf(Boolean(process.env.REDIS_URL))(
    'uses Redis for the 120/minute boundary and limit 0 bypass',
    async () => {
      const redisUrl = process.env.REDIS_URL!;
      const key = `test:api:write:${randomUUID()}`;
      const limiter = new WriteRateLimiter(redisUrl, '');
      const redis = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
      });
      redis.on('error', () => undefined);
      try {
        await redis.connect();
        for (let i = 0; i < 120; i += 1) {
          expect((await limiter.consume(key, 120)).allowed).toBe(true);
        }
        const blocked = await limiter.consume(key, 120);
        expect(blocked.allowed).toBe(false);
        expect(blocked.retryAfter).toBeGreaterThan(0);
        expect(await redis.get(key)).toBe('121');

        expect((await limiter.consume(key, 0)).allowed).toBe(true);
        expect(await redis.get(key)).toBe('121');
      } finally {
        limiter.close();
        await redis.del(key).catch(() => undefined);
        redis.disconnect();
      }
    },
  );
});
