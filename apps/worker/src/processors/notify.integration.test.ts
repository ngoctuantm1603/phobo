/* eslint-disable no-restricted-imports -- integration fixture setup needs direct DB test helpers */
import pino from 'pino';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DomainEventRepository,
  DomainEventSystemRepository,
  NotificationChannelRepository,
  createSystemClient,
  disconnectPrisma,
} from '@phobo/database';
import { deleteTestOrgs } from '@phobo/database/testing';
import { systemContext, tenantContext } from '@phobo/shared';
import type { ProcessorContext } from './registry.js';
import { WorkerSecrets } from '../secrets.js';
import { NotificationDigest, NotificationThrottle, processNotifyDeliveries } from './notify.js';

const sys = createSystemClient(systemContext('notify-integration-setup'));
const stamp = Date.now();
let orgId = '';
let channelId = '';
const logger = pino({ level: 'silent' });
const secrets = new WorkerSecrets(process.env);

beforeAll(async () => {
  const org = await sys.organization.create({
    data: { name: 'Notify Worker Integration', slug: 'notify-worker-' + stamp },
  });
  orgId = org.id;
  channelId = randomUUID();
  const configEnc = secrets.seal(
    JSON.stringify({ botToken: '123456:integration-token', chatId: '-1009999' }),
    'notification_channels:' + channelId + ':config',
  );
  await new NotificationChannelRepository(tenantContext(orgId, null)).upsert({
    id: channelId,
    kind: 'telegram',
    configEnc,
    events: ['worker.heartbeat_missed'],
    enabled: true,
  });
});

afterAll(async () => {
  await deleteTestOrgs([orgId]);
  await disconnectPrisma();
});

function context(): ProcessorContext {
  return {
    systemDb: {
      events: new DomainEventSystemRepository(systemContext('notify-integration-worker')),
    },
    secrets,
    logger,
  } as unknown as ProcessorContext;
}

describe('NOTIF-01 notify DB integration', () => {
  it('claim real delivery -> send 1 lần -> log sent -> delivery done', async () => {
    const event = await new DomainEventRepository(tenantContext(orgId, null)).append(
      {
        type: 'worker.heartbeat_missed',
        aggregateType: 'worker',
        aggregateId: 'worker-int-' + stamp,
        payload: {},
      },
      ['notify'],
    );
    const send = vi.fn(async () => undefined);
    await processNotifyDeliveries(context(), {
      send,
      throttle: new NotificationThrottle(),
      digest: new NotificationDigest(),
      now: () => new Date('2026-11-06T01:00:00.000Z'),
    });
    expect(send).toHaveBeenCalledTimes(1);

    const delivery = await sys.domainEventDelivery.findUniqueOrThrow({
      where: { eventId_consumer: { eventId: event.id, consumer: 'notify' } },
    });
    expect(delivery.status).toBe('done');
    expect(delivery.processedAt).not.toBeNull();
    const logs = await sys.notificationLog.findMany({ where: { eventId: event.id } });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.sentAt).not.toBeNull();

    await processNotifyDeliveries(context(), {
      send,
      throttle: new NotificationThrottle(),
      digest: new NotificationDigest(),
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('429 giữ delivery pending và đặt retryAt với fencing attempt mới', async () => {
    const event = await new DomainEventRepository(tenantContext(orgId, null)).append(
      {
        type: 'worker.heartbeat_missed',
        aggregateType: 'worker',
        aggregateId: 'worker-rate-' + stamp,
        payload: {},
      },
      ['notify'],
    );
    const { TelegramError } = await import('@phobo/shared');
    const send = vi.fn(async () => {
      throw new TelegramError('RATE_LIMIT', 'rate limited', 5_000);
    });
    const now = new Date('2026-11-06T01:05:00.000Z');
    await processNotifyDeliveries(context(), {
      send,
      throttle: new NotificationThrottle(),
      digest: new NotificationDigest(),
      now: () => now,
    });
    const delivery = await sys.domainEventDelivery.findUniqueOrThrow({
      where: { eventId_consumer: { eventId: event.id, consumer: 'notify' } },
    });
    expect(delivery.status).toBe('pending');
    expect(delivery.attempts).toBe(2);
    expect(delivery.nextAttemptAt.toISOString()).toBe('2026-11-06T01:05:05.000Z');
    expect(delivery.lastError).toBe('telegram_retryable');
  });
});
