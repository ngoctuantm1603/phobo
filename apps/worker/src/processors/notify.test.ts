import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { TelegramError } from '@phobo/shared';
import type { ProcessorContext } from './registry.js';
import {
  NotificationDigest,
  NotificationThrottle,
  processNotifyDeliveries,
  renderDailyDigest,
} from './notify.js';

const event = {
  id: '11111111-1111-7111-8111-111111111111',
  organizationId: '22222222-2222-7222-8222-222222222222',
  type: 'worker.heartbeat_missed',
  aggregateType: 'worker',
  aggregateId: 'worker-a',
  payload: {},
  occurredAt: new Date('2026-11-06T00:00:00.000Z'),
};
const channel = {
  id: '33333333-3333-7333-8333-333333333333',
  organizationId: event.organizationId,
  kind: 'telegram',
  configEnc: 'enc:v1:test',
  events: ['worker.heartbeat_missed'],
  enabled: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function harness(send = vi.fn(async () => undefined)) {
  const claimDeliveries = vi.fn(async () => [
    {
      eventId: event.id,
      organizationId: event.organizationId,
      consumer: 'notify',
      status: 'pending',
      attempts: 1,
      lastError: null,
      nextAttemptAt: new Date(),
      processedAt: null,
    },
  ]);
  const findEvent = vi.fn(async () => event);
  const markDelivery = vi.fn(async () => undefined);
  const ctx = {
    systemDb: { events: { claimDeliveries, findEvent, markDelivery } },
    secrets: {
      reveal: vi.fn(async () => JSON.stringify({ botToken: '12345:token', chatId: '-1001234' })),
    },
    logger: pino({ level: 'silent' }),
  } as unknown as ProcessorContext;
  const rows = new Map<string, { sentAt: Date | null; error: string | null }>();
  const logs = {
    insertIfAbsent: vi.fn(async ({ dedupKey }: { dedupKey: string }) => {
      if (rows.has(dedupKey)) return false;
      rows.set(dedupKey, { sentAt: null, error: null });
      return true;
    }),
    findByDedup: vi.fn(async (_channelId: string, dedupKey: string) => rows.get(dedupKey) ?? null),
    markSent: vi.fn(async (_channelId: string, dedupKey: string, sentAt: Date) => {
      rows.set(dedupKey, { sentAt, error: null });
    }),
    markError: vi.fn(async (_channelId: string, dedupKey: string, error: string) => {
      const row = rows.get(dedupKey) ?? { sentAt: null, error: null };
      rows.set(dedupKey, { ...row, error });
    }),
  };
  const channels = { findEnabledForOrg: vi.fn(async () => [channel]) };
  const dependencies = {
    send,
    logs: logs as never,
    channels: channels as never,
    throttle: new NotificationThrottle(),
    digest: new NotificationDigest(),
    now: () => new Date('2026-11-06T00:00:00.000Z'),
  };
  return {
    ctx,
    dependencies,
    send,
    markDelivery,
    rows,
    logs,
    reveal: ctx.secrets.reveal as ReturnType<typeof vi.fn>,
  };
}

describe('NOTIF-01 notify processor', () => {
  it('render digest.daily từ payload, tối đa 15 dòng và có link web', () => {
    const previous = process.env.PHOBO_WEB_URL;
    process.env.PHOBO_WEB_URL = 'https://phobo.example';
    try {
      const text = renderDailyDigest({
        date: '2026-11-06',
        published: 2,
        failed: 1,
        needs_review: 3,
        campaigns_completed: 4,
        connections_needs_reconnect: 5,
        jobs_failed: 6,
      });
      expect(text).toContain('Báo cáo ngày 2026-11-06');
      expect(text).toContain('Đăng thành công: <b>2</b>');
      expect(text).toContain('https://phobo.example/notifications');
      expect(text.split('\n').length).toBeLessThanOrEqual(15);
    } finally {
      if (previous === undefined) delete process.env.PHOBO_WEB_URL;
      else process.env.PHOBO_WEB_URL = previous;
    }
  });

  it('throttle 30 event/phút chỉ cho 20 tin và gom 10 ở cửa sổ kế', () => {
    const throttle = new NotificationThrottle();
    const decisions = Array.from({ length: 30 }, () => throttle.take(channel.id, 0));
    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(20);
    expect(decisions.filter((decision) => !decision.allowed)).toHaveLength(10);
    expect(throttle.take(channel.id, 60_001)).toEqual({ allowed: true, groupedCount: 10 });
  });

  it('gửi một lần, ghi log và mark delivery done với fencing attempt', async () => {
    const h = harness();
    await processNotifyDeliveries(h.ctx, h.dependencies);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.markDelivery).toHaveBeenCalledWith(event.id, 'notify', 1, 'done', {});

    await processNotifyDeliveries(h.ctx, h.dependencies);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.markDelivery).toHaveBeenCalledTimes(2);
  });

  it('reveal secret đúng 1 lần/channel trong một batch nhiều delivery', async () => {
    const h = harness();
    const second = { ...event, id: '11111111-1111-7111-8111-111111111112', aggregateId: 'worker-b' };
    const claim = h.ctx.systemDb.events.claimDeliveries as ReturnType<typeof vi.fn>;
    const find = h.ctx.systemDb.events.findEvent as ReturnType<typeof vi.fn>;
    claim.mockResolvedValueOnce([
      {
        eventId: event.id,
        organizationId: event.organizationId,
        consumer: 'notify',
        status: 'pending',
        attempts: 1,
        lastError: null,
        nextAttemptAt: new Date(),
        processedAt: null,
      },
      {
        eventId: second.id,
        organizationId: second.organizationId,
        consumer: 'notify',
        status: 'pending',
        attempts: 1,
        lastError: null,
        nextAttemptAt: new Date(),
        processedAt: null,
      },
    ]);
    find.mockImplementation(async (id: string) => (id === second.id ? second : event));
    await processNotifyDeliveries(h.ctx, h.dependencies);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.reveal).toHaveBeenCalledTimes(1);
  });

  it('Telegram 429 retry theo retry_after', async () => {
    const send = vi.fn(async () => {
      throw new TelegramError('RATE_LIMIT', 'rate', 3_000);
    });
    const h = harness(send);
    await processNotifyDeliveries(h.ctx, h.dependencies);
    expect(h.markDelivery).toHaveBeenCalledWith(event.id, 'notify', 1, 'retry', {
      error: 'telegram_retryable',
      retryAt: new Date('2026-11-06T00:00:03.000Z'),
    });
  });

  it('Telegram 401/403 là terminal failed', async () => {
    const send = vi.fn(async () => {
      throw new TelegramError('AUTH', 'auth');
    });
    const h = harness(send);
    await processNotifyDeliveries(h.ctx, h.dependencies);
    expect(h.markDelivery).toHaveBeenCalledWith(event.id, 'notify', 1, 'failed', {
      error: 'telegram_auth',
    });
  });
});
