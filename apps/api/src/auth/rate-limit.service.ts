import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Redis } from 'ioredis';
import { getConfig } from '../config.js';

const REDIS_FAILURE_COOLDOWN_MS = 3_000;

interface Entry {
  count: number;
  expiresAt: number;
}

@Injectable()
export class LoginRateLimitService implements OnModuleInit, OnModuleDestroy {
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

  async onModuleInit(): Promise<void> {
    // Connect before accepting login requests so a healthy Redis never splits
    // rate-limit counters between local memory and Redis during startup.
    await this.readyRedis();
  }

  onModuleDestroy(): void {
    this.redis?.disconnect();
    this.redis = null;
  }

  private keys(subject: string, ip: string): string[] {
    if (subject.startsWith('mfa:')) {
      return [`auth:mfa:user:${subject.slice(4)}`, `auth:mfa:ip:${ip || 'unknown'}`];
    }
    return [`auth:login:email:${subject.trim().toLowerCase()}`, `auth:login:ip:${ip || 'unknown'}`];
  }

  async isBlocked(subject: string, ip: string): Promise<boolean> {
    const keys = this.keys(subject, ip);
    const maxFailures = getConfig().AUTH_RATE_LIMIT_MAX_FAILURES;
    const redis = await this.readyRedis();
    if (redis) {
      try {
        const values = await redis.mget(...keys);
        return values.some((v) => Number(v ?? 0) >= maxFailures);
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
      return entry.count >= maxFailures;
    });
  }

  async recordFailure(subject: string, ip: string): Promise<void> {
    const keys = this.keys(subject, ip);
    const windowMs = getConfig().AUTH_RATE_LIMIT_WINDOW_MIN * 60_000;
    const redis = await this.readyRedis();
    if (redis) {
      try {
        const multi = redis.multi();
        for (const key of keys) {
          multi.incr(key);
          multi.pexpire(key, windowMs, 'NX');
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
        expiresAt: old && old.expiresAt > now ? old.expiresAt : now + windowMs,
      });
    }
  }

  async clear(subject: string, ip: string): Promise<void> {
    const keys = this.keys(subject, ip);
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
