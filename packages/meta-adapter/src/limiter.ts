import { MetaApiError, type MetaRateLimiter, type MetaUsageSnapshot, type MetaUsageValue } from './core.js';

interface Bucket {
  tokens: number;
  updatedAt: number;
  blockedUntil: number;
}

export interface TokenBucketRateLimiterOptions {
  capacity?: number;
  refillPerSecond?: number;
  highUsageRetryAfterMs?: number;
  now?: () => number;
}

export class TokenBucketRateLimiter implements MetaRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly highUsageRetryAfterMs: number;
  private readonly now: () => number;

  constructor(options: TokenBucketRateLimiterOptions = {}) {
    this.capacity = options.capacity ?? 20;
    this.refillPerMs = (options.refillPerSecond ?? 5) / 1000;
    this.highUsageRetryAfterMs = options.highUsageRetryAfterMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  async acquire(appId: string, pageId?: string): Promise<void> {
    const keys = [`app:${appId}`];
    if (pageId) keys.push(`page:${pageId}`);
    const now = this.now();
    const buckets = keys.map((key) => this.refill(this.getBucket(key, now), now));
    const blockedFor = buckets.reduce((max, bucket) => Math.max(max, bucket.blockedUntil - now), 0);
    if (blockedFor > 0) {
      throw new MetaApiError(
        'NOT_SENT',
        'Meta rate limit đang tạm chặn request',
        undefined,
        undefined,
        blockedFor,
      );
    }
    const retryAfterMs = buckets.reduce((max, bucket) => {
      if (bucket.tokens >= 1) return max;
      return Math.max(max, Math.ceil((1 - bucket.tokens) / this.refillPerMs));
    }, 0);
    if (retryAfterMs > 0) {
      throw new MetaApiError(
        'NOT_SENT',
        'Meta rate limit token bucket đã cạn',
        undefined,
        undefined,
        retryAfterMs,
      );
    }
    for (const bucket of buckets) bucket.tokens -= 1;
  }

  observe(appId: string, pageId: string | undefined, headers: Headers): MetaUsageSnapshot {
    const usage: MetaUsageSnapshot = {};
    const app = parseUsage(headers.get('x-app-usage'));
    const page = parseUsage(headers.get('x-page-usage'));
    if (app) {
      usage.app = app;
      if (maxUsage(app) >= 90) this.block(`app:${appId}`, this.highUsageRetryAfterMs);
    }
    if (page) {
      usage.page = page;
      if (pageId && maxUsage(page) >= 90) this.block(`page:${pageId}`, this.highUsageRetryAfterMs);
    }
    return usage;
  }

  penalize(appId: string, pageId: string | undefined, retryAfterMs: number): void {
    this.block(`app:${appId}`, retryAfterMs);
    if (pageId) this.block(`page:${pageId}`, retryAfterMs);
  }

  private refill(bucket: Bucket, now: number): Bucket {
    bucket.tokens = Math.min(this.capacity, bucket.tokens + (now - bucket.updatedAt) * this.refillPerMs);
    bucket.updatedAt = now;
    return bucket;
  }

  private block(key: string, retryAfterMs: number): void {
    const now = this.now();
    const bucket = this.getBucket(key, now);
    bucket.blockedUntil = Math.max(bucket.blockedUntil, now + retryAfterMs);
  }

  private getBucket(key: string, now: number): Bucket {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, updatedAt: now, blockedUntil: 0 };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }
}

export function parseUsage(raw: string | null): MetaUsageValue | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const callCount = numeric(value.call_count);
    const totalTime = numeric(value.total_time);
    const totalCpuTime = numeric(value.total_cputime);
    if (callCount === undefined || totalTime === undefined || totalCpuTime === undefined) return undefined;
    return { callCount, totalTime, totalCpuTime };
  } catch {
    return undefined;
  }
}

function numeric(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function maxUsage(value: MetaUsageValue): number {
  return Math.max(value.callCount, value.totalTime, value.totalCpuTime);
}
