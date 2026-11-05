import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { getConfig } from '../config.js';

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;
const REDIS_FAILURE_COOLDOWN_MS = 3_000;

interface Entry {
  count: number;
  expiresAt: number;
}

@Injectable()
export class LoginRateLimitService implements OnModuleDestroy {
  private readonly memory = new Map<string, Entry>();
  private redis: Redis | null = null;
  private redisFailedUntil = 0;

  private getRedis(): Redis | null {
    const url = getConfig().REDIS_URL;
    if (!url) return null;
    if (!this.redis) {
      this.redis = new Redis(url, {
        lazyConnect: true,
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
        connectTimeout: 1_000,
      });
      this.redis.on('error', () => undefined);
    }
    return this.redis;
  }

  private async readyRedis(): Promise<Redis | null> {
    if (Date.now() < this.redisFailedUntil) return null;
    const redis = this.getRedis();
    if (!redis) return null;
    try {
      if (redis.status !== 'ready') await redis.connect();
      this.redisFailedUntil = 0;
      return redis;
    } catch {
      this.redisFailedUntil = Date.now() + REDIS_FAILURE_COOLDOWN_MS;
      return null;
    }
  }

  private markRedisFailure(): void {
    this.redisFailedUntil = Date.now() + REDIS_FAILURE_COOLDOWN_MS;
  }

  onModuleDestroy(): void {
    this.redis?.disconnect();
    this.redis = null;
  }

  private keys(email: string, ip: string): string[] {
    return [`auth:login:email:${email.trim().toLowerCase()}`, `auth:login:ip:${ip || 'unknown'}`];
  }

  async isBlocked(email: string, ip: string): Promise<boolean> {
    const keys = this.keys(email, ip);
    const redis = await this.readyRedis();
    if (redis) {
      try {
        const values = await redis.mget(...keys);
        return values.some((v) => Number(v ?? 0) >= MAX_FAILURES);
      } catch {
        this.markRedisFailure();
        // Redis optional: fallback memory để auth vẫn hoạt động khi Redis dev bị tắt.
      }
    }
    const now = Date.now();
    return keys.some((key) => {
      const entry = this.memory.get(key);
      if (!entry || entry.expiresAt <= now) {
        if (entry) this.memory.delete(key);
        return false;
      }
      return entry.count >= MAX_FAILURES;
    });
  }

  async recordFailure(email: string, ip: string): Promise<void> {
    const keys = this.keys(email, ip);
    const redis = await this.readyRedis();
    if (redis) {
      try {
        const multi = redis.multi();
        for (const key of keys) {
          multi.incr(key);
          multi.pexpire(key, WINDOW_MS, 'NX');
        }
        await multi.exec();
        return;
      } catch {
        this.markRedisFailure();
        // fallback memory
      }
    }
    const now = Date.now();
    for (const key of keys) {
      const old = this.memory.get(key);
      this.memory.set(key, {
        count: old && old.expiresAt > now ? old.count + 1 : 1,
        expiresAt: old && old.expiresAt > now ? old.expiresAt : now + WINDOW_MS,
      });
    }
  }

  async clear(email: string, ip: string): Promise<void> {
    const keys = this.keys(email, ip);
    for (const key of keys) this.memory.delete(key);
    const redis = await this.readyRedis();
    if (redis) {
      try {
        await redis.del(...keys);
      } catch {
        this.markRedisFailure();
        // optional Redis: không biến login thành lỗi chỉ vì reset counter thất bại.
      }
    }
  }
}
