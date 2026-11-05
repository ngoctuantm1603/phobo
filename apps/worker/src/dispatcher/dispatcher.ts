import { Queue, type JobsOptions } from 'bullmq';
import type { JobOutbox, OutboxKind } from '@phobo/database';
import { JobOutboxSystemRepository } from '@phobo/database';
import { systemContext } from '@phobo/shared';
import type { Logger } from 'pino';

export const OUTBOX_KINDS = [
  'publish',
  'reconcile',
  'insights_sync',
  'media_process',
  'notify',
  'maintenance',
] as const satisfies readonly OutboxKind[];

export interface OutboxJob {
  outboxId: string;
  organizationId: string;
  kind: OutboxKind;
  aggregateId: string;
  generation: number;
  payload: unknown;
}

export interface QueueLike {
  add(name: string, data: OutboxJob, options: JobsOptions): Promise<unknown>;
  close?(): Promise<void>;
}

export interface DispatcherOptions {
  redisUrl: string;
  pollMs?: number;
  staleMs?: number;
  logger: Logger;
  repo?: JobOutboxSystemRepository;
  queueFactory?: (kind: OutboxKind) => QueueLike;
}

export class OutboxDispatcher {
  private readonly repo: JobOutboxSystemRepository;
  private readonly queues = new Map<OutboxKind, QueueLike>();
  private readonly pollMs: number;
  private readonly staleMs: number;
  private stopped = false;
  private loopPromise: Promise<void> | null = null;

  constructor(private readonly options: DispatcherOptions) {
    this.repo = options.repo ?? new JobOutboxSystemRepository(systemContext('outbox-dispatcher'));
    this.pollMs = options.pollMs ?? 2_000;
    this.staleMs = options.staleMs ?? 5 * 60_000;
  }

  private queue(kind: OutboxKind): QueueLike {
    const existing = this.queues.get(kind);
    if (existing) return existing;
    const created =
      this.options.queueFactory?.(kind) ??
      new Queue(kind, {
        connection: { url: this.options.redisUrl, maxRetriesPerRequest: 1, enableOfflineQueue: false },
      });
    this.queues.set(kind, created);
    return created;
  }

  async dispatchOnce(limit = 100): Promise<{ claimed: number; acked: number; failed: number }> {
    const rows = await this.repo.claimBatch(limit);
    const ackIds: string[] = [];
    let failed = 0;
    for (const row of rows) {
      try {
        await this.queue(row.kind).add(row.kind, toJob(row), jobOptions(row, this.staleMs));
        ackIds.push(row.id);
      } catch (error) {
        failed++;
        await this.repo.markFailed(row.id, errorMessage(error));
        this.options.logger.warn(
          { kind: row.kind, aggregateId: row.aggregateId, errorClass: errorClass(error) },
          'outbox dispatch failed',
        );
      }
    }
    if (ackIds.length > 0) await this.repo.ack(ackIds);
    return { claimed: rows.length, acked: ackIds.length, failed };
  }

  async watchdogOnce(): Promise<number> {
    const count = await this.repo.releaseStale(this.staleMs);
    if (count > 0) this.options.logger.warn({ count, staleMs: this.staleMs }, 'outbox.stale_released');
    return count;
  }

  start(): void {
    if (this.loopPromise) return;
    this.stopped = false;
    this.loopPromise = this.run();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.loopPromise;
    await Promise.all([...this.queues.values()].map((queue) => queue.close?.()));
  }

  private async run(): Promise<void> {
    let backoffMs = 1_000;
    let lastWatchdog = 0;
    while (!this.stopped) {
      try {
        const result = await this.dispatchOnce();
        if (result.failed > 0) throw new Error('OUTBOX_DISPATCH_PARTIAL_FAILURE');
        backoffMs = 1_000;
        const now = Date.now();
        if (now - lastWatchdog >= 60_000) {
          await this.watchdogOnce();
          lastWatchdog = now;
        }
        await sleep(this.pollMs);
      } catch (error) {
        this.options.logger.warn({ err: errorMessage(error), backoffMs }, 'outbox loop failed');
        await sleep(backoffMs);
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
    }
    this.loopPromise = null;
  }
}

function toJob(row: JobOutbox): OutboxJob {
  return {
    outboxId: row.id,
    organizationId: row.organizationId,
    kind: row.kind,
    aggregateId: row.aggregateId,
    generation: row.generation,
    payload: row.payload,
  };
}

function jobOptions(row: JobOutbox, staleMs: number): JobsOptions {
  return {
    jobId: `${row.kind}:${row.aggregateId}:${row.generation}`,
    attempts: 1,
    removeOnComplete: { age: Math.ceil((staleMs * 2) / 1000) },
    removeOnFail: { age: 7 * 24 * 60 * 60 },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
