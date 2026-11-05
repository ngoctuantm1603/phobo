import pino from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobOutboxSystemRepository, JobOutbox } from '@phobo/database';
import { OutboxDispatcher, type QueueLike } from './dispatcher.js';

const row: JobOutbox = {
  id: 'outbox-1',
  organizationId: '11111111-1111-7111-8111-111111111111',
  kind: 'publish',
  aggregateId: 'post-1',
  generation: 3,
  payload: { safe: true },
  availableAt: new Date('2026-11-06T00:00:00.000Z'),
  dispatchedAt: new Date('2026-11-06T00:00:01.000Z'),
  attempts: 1,
  lastError: null,
  createdAt: new Date('2026-11-06T00:00:00.000Z'),
};

describe('OutboxDispatcher', () => {
  const claimBatch = vi.fn();
  const ack = vi.fn();
  const markFailed = vi.fn();
  const releaseStale = vi.fn();
  const add = vi.fn();
  const repo = {
    claimBatch,
    ack,
    markFailed,
    releaseStale,
  } as unknown as JobOutboxSystemRepository;
  const queue = { add } as unknown as QueueLike;
  const logger = pino({ level: 'silent' });

  beforeEach(() => {
    vi.clearAllMocks();
    claimBatch.mockResolvedValue([row]);
    ack.mockResolvedValue(1);
    markFailed.mockResolvedValue(row);
    releaseStale.mockResolvedValue(0);
    add.mockResolvedValue({ id: 'existing-or-new' });
  });

  it('add dùng jobId idempotent rồi chỉ ack dòng add thành công', async () => {
    const dispatcher = new OutboxDispatcher({
      redisUrl: 'redis://127.0.0.1:6379',
      staleMs: 300_000,
      logger,
      repo,
      queueFactory: () => queue,
    });

    await expect(dispatcher.dispatchOnce()).resolves.toEqual({ claimed: 1, acked: 1, failed: 0 });
    expect(add).toHaveBeenCalledWith(
      'publish',
      expect.objectContaining({
        outboxId: 'outbox-1',
        organizationId: row.organizationId,
        aggregateId: 'post-1',
        generation: 3,
      }),
      expect.objectContaining({
        jobId: 'publish:post-1:3',
        attempts: 1,
        removeOnComplete: { age: 600 },
      }),
    );
    expect(ack).toHaveBeenCalledWith(['outbox-1']);
    expect(markFailed).not.toHaveBeenCalled();
  });

  it('BullMQ trả job trùng vẫn coi là add thành công và ack', async () => {
    add.mockResolvedValue({ id: 'publish:post-1:3', duplicated: true });
    const dispatcher = new OutboxDispatcher({
      redisUrl: 'redis://127.0.0.1:6379',
      logger,
      repo,
      queueFactory: () => queue,
    });

    await dispatcher.dispatchOnce();
    expect(ack).toHaveBeenCalledWith(['outbox-1']);
  });

  it('Redis/add lỗi thì markFailed và không ack', async () => {
    add.mockRejectedValue(new Error('redis unavailable'));
    const dispatcher = new OutboxDispatcher({
      redisUrl: 'redis://127.0.0.1:6379',
      logger,
      repo,
      queueFactory: () => queue,
    });

    await expect(dispatcher.dispatchOnce()).resolves.toEqual({ claimed: 1, acked: 0, failed: 1 });
    expect(markFailed).toHaveBeenCalledWith('outbox-1', 'redis unavailable');
    expect(ack).not.toHaveBeenCalled();
  });

  it('watchdog thả claim stale', async () => {
    releaseStale.mockResolvedValue(2);
    const dispatcher = new OutboxDispatcher({
      redisUrl: 'redis://127.0.0.1:6379',
      staleMs: 300_000,
      logger,
      repo,
      queueFactory: () => queue,
    });

    await expect(dispatcher.watchdogOnce()).resolves.toBe(2);
    expect(releaseStale).toHaveBeenCalledWith(300_000);
  });
});
