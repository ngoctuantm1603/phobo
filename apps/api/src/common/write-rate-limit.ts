import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { hashSessionToken } from '@phobo/auth';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { getConfig } from '../config.js';
import { SESSION_COOKIE } from '../auth/auth.constants.js';

const WINDOW_MS = 60_000;
const REDIS_COOLDOWN_MS = 3_000;
type Counter = { count: number; expiresAt: number };

export type WriteRouteGroup = 'write' | 'upload' | 'heavy';

export function writeRateLimitSubject(ip: string, rawSession?: string): string {
  return rawSession ? `session:${hashSessionToken(rawSession)}` : `ip:${ip}`;
}

export function classifyWriteRoute(method: string, url: string): WriteRouteGroup | null {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) return null;
  const path = url.split('?')[0]?.replace(/^\/api\/v1/, '') ?? '';
  if (path === '/auth/login' || path.startsWith('/auth/mfa/') || path.startsWith('/invitations/'))
    return null;
  if (/^\/campaigns\/[^/]+\/generate\/?$/.test(path) || /^\/insights\/sync\/?$/.test(path)) return 'heavy';
  if (/^\/media(?:\/upload)?\/?$/.test(path) && method.toUpperCase() === 'POST') return 'upload';
  return 'write';
}

/** Redis atomic counter with a local fallback while Redis is unavailable. */
export class WriteRateLimiter {
  private readonly memory = new Map<string, Counter>();
  private redis: Redis | null = null;
  private redisFailedUntil = 0;
  private readonly keyPrefix: string;

  constructor(
    private readonly redisUrl?: string,
    keyPrefix?: string,
    private readonly windowMs = WINDOW_MS,
  ) {
    // Integration files can create several app instances against one Redis service.
    // A per-instance test namespace prevents counters from one file/run leaking into another,
    // while production keys stay stable for cross-process enforcement.
    this.keyPrefix = keyPrefix ?? (process.env.NODE_ENV === 'test' ? `test:${randomUUID()}:` : '');
  }

  private async readyRedis(): Promise<Redis | null> {
    if (!this.redisUrl || Date.now() < this.redisFailedUntil) return null;
    if (!this.redis) {
      this.redis = new Redis(this.redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
        connectTimeout: 1_000,
      });
      this.redis.on('error', () => undefined);
    }
    try {
      if (this.redis.status !== 'ready') await this.redis.connect();
      return this.redis;
    } catch {
      this.redisFailedUntil = Date.now() + REDIS_COOLDOWN_MS;
      return null;
    }
  }

  async consume(key: string, limit: number): Promise<{ allowed: boolean; retryAfter: number }> {
    if (limit === 0) return { allowed: true, retryAfter: 0 };
    const scopedKey = `${this.keyPrefix}${key}`;
    const redis = await this.readyRedis();
    if (redis) {
      try {
        const result = await redis
          .multi()
          .incr(scopedKey)
          .pexpire(scopedKey, this.windowMs, 'NX')
          .pttl(scopedKey)
          .exec();
        if (!result || result.some(([error]) => error))
          throw new Error('Redis rate limit transaction failed');
        const count = Number(result[0]?.[1]);
        const remainingMs = Number(result[2]?.[1]);
        return { allowed: count <= limit, retryAfter: Math.max(1, Math.ceil(remainingMs / 1_000)) };
      } catch {
        this.redisFailedUntil = Date.now() + REDIS_COOLDOWN_MS;
      }
    }
    const now = Date.now();
    if (this.memory.size > 20_000) {
      for (const [itemKey, entry] of this.memory) if (entry.expiresAt <= now) this.memory.delete(itemKey);
    }
    const old = this.memory.get(scopedKey);
    const next =
      old && old.expiresAt > now
        ? { count: old.count + 1, expiresAt: old.expiresAt }
        : { count: 1, expiresAt: now + this.windowMs };
    this.memory.set(scopedKey, next);
    return {
      allowed: next.count <= limit,
      retryAfter: Math.max(1, Math.ceil((next.expiresAt - now) / 1_000)),
    };
  }

  close(): void {
    this.redis?.disconnect();
    this.redis = null;
  }
}

/** Fastify preHandler applies before any write controller; hash the opaque cookie so raw tokens never enter Redis keys. */
export function createWriteRateLimitHook(limiter: WriteRateLimiter) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const group = classifyWriteRoute(request.method, request.url);
    if (!group) return;
    const cfg = getConfig();
    const limit =
      group === 'upload'
        ? cfg.API_RATE_LIMIT_UPLOAD_PER_MIN
        : group === 'heavy'
          ? cfg.API_RATE_LIMIT_HEAVY_PER_MIN
          : cfg.API_RATE_LIMIT_WRITE_PER_MIN;
    if (limit === 0) return;
    const subject = writeRateLimitSubject(request.ip, request.cookies?.[SESSION_COOKIE]);
    const key = `api:write:${group}:${subject}`;
    const result = await limiter.consume(key, limit);
    if (!result.allowed) {
      reply.header('Retry-After', String(result.retryAfter));
      await reply
        .code(429)
        .send({ error: { code: 'RATE_LIMITED', message: 'Quá nhiều yêu cầu. Vui lòng thử lại sau.' } });
    }
  };
}
