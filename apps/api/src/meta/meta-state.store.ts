import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { getConfig } from '../config.js';

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

export interface OAuthStateRecord {
  organizationId: string;
  userId: string;
  expiresAt: number;
}

@Injectable()
export class MetaStateStore implements OnModuleDestroy {
  private readonly memory = new Map<string, MemoryEntry>();
  private redis: Redis | null = null;
  private redisFailedUntil = 0;

  async putOAuthState(state: string, record: OAuthStateRecord, ttlSec: number): Promise<void> {
    await this.set('meta:oauth:state:' + state, JSON.stringify(record), ttlSec);
  }

  async consumeOAuthState(state: string): Promise<OAuthStateRecord | null> {
    const raw = await this.consume('meta:oauth:state:' + state);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as OAuthStateRecord;
      return parsed.expiresAt > Date.now() ? parsed : null;
    } catch {
      return null;
    }
  }

  async getPageCache(connectionId: string, cursor?: string): Promise<unknown | null> {
    const raw = await this.get(this.pageCacheKey(connectionId, cursor));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }

  async setPageCache(connectionId: string, cursor: string | undefined, value: unknown): Promise<void> {
    await this.set(this.pageCacheKey(connectionId, cursor), JSON.stringify(value), 180);
  }

  async clearPageCache(connectionId: string): Promise<void> {
    const prefix = 'meta:pages:' + connectionId + ':';
    for (const key of [...this.memory.keys()]) {
      if (key.startsWith(prefix)) this.memory.delete(key);
    }
    const redis = await this.readyRedis();
    if (!redis) return;
    try {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', prefix + '*', 'COUNT', 100);
        cursor = next;
        if (keys.length > 0) await redis.del(...keys);
      } while (cursor !== '0');
    } catch {
      this.markRedisFailure();
    }
  }

  onModuleDestroy(): void {
    this.redis?.disconnect();
    this.redis = null;
  }

  private pageCacheKey(connectionId: string, cursor?: string): string {
    return 'meta:pages:' + connectionId + ':' + (cursor ?? '__first__');
  }

  private async set(key: string, value: string, ttlSec: number): Promise<void> {
    const redis = await this.readyRedis();
    if (redis) {
      try {
        await redis.set(key, value, 'EX', ttlSec);
        return;
      } catch {
        this.markRedisFailure();
      }
    }
    this.memory.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
  }

  private async get(key: string): Promise<string | null> {
    const redis = await this.readyRedis();
    if (redis) {
      try {
        return await redis.get(key);
      } catch {
        this.markRedisFailure();
      }
    }
    const entry = this.memory.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.memory.delete(key);
      return null;
    }
    return entry.value;
  }

  private async consume(key: string): Promise<string | null> {
    const redis = await this.readyRedis();
    if (redis) {
      try {
        return await redis.getdel(key);
      } catch {
        this.markRedisFailure();
      }
    }
    const entry = this.memory.get(key);
    this.memory.delete(key);
    if (!entry || entry.expiresAt <= Date.now()) return null;
    return entry.value;
  }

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
      this.markRedisFailure();
      return null;
    }
  }

  private markRedisFailure(): void {
    this.redisFailedUntil = Date.now() + 3_000;
  }
}
