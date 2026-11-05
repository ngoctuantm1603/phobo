import { Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';
import { pingDatabase } from '@phobo/database';
import { APP_VERSION, getConfig } from '../config.js';

export interface HealthReport {
  status: 'ok' | 'degraded';
  db: boolean;
  redis: boolean | null;
  version: string;
  time: string;
}

@Injectable()
export class HealthService {
  private redis: Redis | null = null;

  private getRedis(): Redis | null {
    const url = getConfig().REDIS_URL;
    if (!url) return null;
    if (!this.redis) {
      this.redis = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 0, enableOfflineQueue: false });
      this.redis.on('error', () => undefined);
    }
    return this.redis;
  }

  async check(): Promise<HealthReport> {
    const db = await pingDatabase();
    let redis: boolean | null = null;
    const r = this.getRedis();
    if (r) {
      try {
        if (r.status !== 'ready') await r.connect().catch(() => undefined);
        redis =
          (await Promise.race([
            r.ping(),
            new Promise<string>((_, j) => setTimeout(() => j(new Error('timeout')), 1500)),
          ])) === 'PONG';
      } catch {
        redis = false;
      }
    }
    return {
      status: db && redis !== false ? 'ok' : 'degraded',
      db,
      redis,
      version: APP_VERSION,
      time: new Date().toISOString(),
    };
  }

  async close(): Promise<void> {
    if (this.redis) {
      this.redis.disconnect();
      this.redis = null;
    }
  }
}
