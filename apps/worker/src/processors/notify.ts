import type { DomainEvent, DomainEventDelivery, NotificationChannel } from '@phobo/database';
import {
  NotificationChannelSystemRepository,
  NotificationLogSystemRepository,
  StaleDeliveryClaimError,
} from '@phobo/database';
import {
  TelegramError,
  escapeTelegramHtml,
  notificationRetryDelayMs,
  renderNotificationText,
  sendTelegramMessage,
  systemContext,
} from '@phobo/shared';
import type { Queue } from 'bullmq';
import type { OutboxJob } from '../dispatcher/dispatcher.js';
import type { ProcessorContext } from './registry.js';

const CLAIM_LIMIT = 50;
const LEASE_MS = 120_000;
const THROTTLE_LIMIT = 20;
const THROTTLE_WINDOW_MS = 60_000;
const DIGEST_THRESHOLD = 10;
const NIL_ORG = '00000000-0000-0000-0000-000000000000';

interface TelegramConfig {
  botToken: string;
  chatId: string;
}

interface NotifyDependencies {
  now?: () => Date;
  send?: typeof sendTelegramMessage;
  channels?: NotificationChannelSystemRepository;
  logs?: NotificationLogSystemRepository;
  throttle?: NotificationThrottle;
  digest?: NotificationDigest;
}

export class NotificationThrottle {
  private readonly buckets = new Map<string, { startedAt: number; sent: number; suppressed: number }>();

  take(channelId: string, now = Date.now()): { allowed: boolean; groupedCount: number } {
    const current = this.buckets.get(channelId);
    if (!current || now - current.startedAt >= THROTTLE_WINDOW_MS) {
      const groupedCount = current?.suppressed ?? 0;
      this.buckets.set(channelId, { startedAt: now, sent: 1, suppressed: 0 });
      return { allowed: true, groupedCount };
    }
    if (current.sent < THROTTLE_LIMIT) {
      current.sent += 1;
      return { allowed: true, groupedCount: 0 };
    }
    current.suppressed += 1;
    return { allowed: false, groupedCount: 0 };
  }
}

export class NotificationDigest {
  private readonly counts = new Map<string, number>();

  key(event: DomainEvent, channelId: string, now: Date): { dedupKey: string; digest: boolean } {
    if (!isDigestType(event.type)) return { dedupKey: event.id + ':' + channelId, digest: false };
    const hour = now.toISOString().slice(0, 13);
    const counterKey = channelId + ':' + event.type + ':' + hour;
    const count = (this.counts.get(counterKey) ?? 0) + 1;
    this.counts.set(counterKey, count);
    return count > DIGEST_THRESHOLD
      ? { dedupKey: 'digest:' + event.type + ':' + hour, digest: true }
      : { dedupKey: event.id + ':' + channelId, digest: false };
  }
}

const defaultThrottle = new NotificationThrottle();
const defaultDigest = new NotificationDigest();

export async function processNotifyDeliveries(
  ctx: ProcessorContext,
  dependencies: NotifyDependencies = {},
): Promise<void> {
  const now = dependencies.now ?? (() => new Date());
  const send = dependencies.send ?? sendTelegramMessage;
  const channels =
    dependencies.channels ?? new NotificationChannelSystemRepository(systemContext('worker:notify-channels'));
  const logs = dependencies.logs ?? new NotificationLogSystemRepository(systemContext('worker:notify-logs'));
  const throttle = dependencies.throttle ?? defaultThrottle;
  const digest = dependencies.digest ?? defaultDigest;
  const configCache = new Map<string, TelegramConfig | null>();
  const deliveries = await ctx.systemDb.events.claimDeliveries('notify', CLAIM_LIMIT, LEASE_MS);

  for (const delivery of deliveries) {
    try {
      const event = await ctx.systemDb.events.findEvent(delivery.eventId);
      if (!event) {
        await mark(ctx, delivery, 'failed', { error: 'domain_event_missing' });
        continue;
      }
      const enabled = (await channels.findEnabledForOrg(event.organizationId)).filter((channel) =>
        channel.events.includes(event.type),
      );
      if (enabled.length === 0) {
        await mark(ctx, delivery, 'done');
        continue;
      }

      let retryAt: Date | null = null;
      let terminalError: string | null = null;
      for (const channel of enabled) {
        const outcome = await deliverChannel({
          ctx,
          delivery,
          event,
          channel,
          logs,
          send,
          throttle,
          digest,
          configCache,
          now: now(),
        });
        if (outcome.retryAt) retryAt = laterDate(retryAt, outcome.retryAt);
        if (outcome.terminalError) terminalError = outcome.terminalError;
      }

      if (terminalError) {
        await mark(ctx, delivery, 'failed', { error: terminalError });
      } else if (retryAt) {
        await mark(ctx, delivery, 'retry', { error: 'telegram_retryable', retryAt });
      } else {
        await mark(ctx, delivery, 'done');
      }
    } catch (error) {
      if (error instanceof StaleDeliveryClaimError) {
        ctx.logger.debug({ eventId: delivery.eventId }, 'notify delivery claim became stale');
        continue;
      }
      ctx.logger.warn(
        { eventId: delivery.eventId, errorClass: error instanceof Error ? error.name : typeof error },
        'notify delivery failed unexpectedly',
      );
      try {
        const delay = notificationRetryDelayMs(delivery.attempts);
        if (delay) {
          await mark(ctx, delivery, 'retry', {
            error: error instanceof Error ? error.message : 'notify_failed',
            retryAt: new Date(now().getTime() + delay),
          });
        } else {
          await mark(ctx, delivery, 'failed', {
            error: error instanceof Error ? error.message : 'notify_failed',
          });
        }
      } catch (markError) {
        if (!(markError instanceof StaleDeliveryClaimError)) throw markError;
      }
    }
  }
}

async function deliverChannel(input: {
  ctx: ProcessorContext;
  delivery: DomainEventDelivery;
  event: DomainEvent;
  channel: NotificationChannel;
  logs: NotificationLogSystemRepository;
  send: typeof sendTelegramMessage;
  throttle: NotificationThrottle;
  digest: NotificationDigest;
  configCache: Map<string, TelegramConfig | null>;
  now: Date;
}): Promise<{ retryAt: Date | null; terminalError: string | null }> {
  const { ctx, delivery, event, channel, logs, send, throttle, digest, configCache, now } = input;
  const digestKey = digest.key(event, channel.id, now);
  const dedupKey = digestKey.dedupKey;
  const inserted = await logs.insertIfAbsent({
    organizationId: event.organizationId,
    channelId: channel.id,
    eventId: event.id,
    dedupKey,
  });
  if (!inserted) {
    const existing = await logs.findByDedup(channel.id, dedupKey);
    if (existing?.sentAt) return { retryAt: null, terminalError: null };
    if (existing && !existing.error) {
      return { retryAt: new Date(now.getTime() + 30_000), terminalError: null };
    }
  }

  const throttleResult = throttle.take(channel.id, now.getTime());
  if (!throttleResult.allowed) {
    await logs.markError(channel.id, dedupKey, 'throttled_grouped');
    return { retryAt: null, terminalError: null };
  }

  let config: TelegramConfig;
  try {
    const cached = configCache.get(channel.id);
    if (cached === null) throw new Error('invalid cached notification config');
    if (cached) {
      config = cached;
    } else {
      const raw = await ctx.secrets.reveal(channel.configEnc, {
        organizationId: event.organizationId,
        capability: 'notify',
        resourceType: 'notification_channels',
        resourceId: channel.id,
        aadField: 'config',
      });
      config = parseConfig(raw);
      configCache.set(channel.id, config);
    }
  } catch {
    configCache.set(channel.id, null);
    await logs.markError(channel.id, dedupKey, 'notification_config_invalid');
    return { retryAt: null, terminalError: 'notification_config_invalid' };
  }

  let text =
    event.type === 'digest.daily'
      ? renderDailyDigest(event.payload)
      : digestKey.digest
        ? 'ℹ️ <b>Nhiều sự kiện ' + escapeType(event.type) + ' trong giờ này</b>'
        : renderNotificationText(event.type, event.aggregateId, isRecord(event.payload) ? event.payload : {});
  if (throttleResult.groupedCount > 0) {
    text += '\n\nℹ️ và ' + throttleResult.groupedCount + ' sự kiện khác';
  }

  try {
    await send(config.botToken, config.chatId, text, {
      parseMode: 'HTML',
      disableWebPagePreview: true,
      timeoutMs: 8_000,
    });
    await logs.markSent(channel.id, dedupKey, now);
    return { retryAt: null, terminalError: null };
  } catch (error) {
    const message =
      error instanceof TelegramError ? 'telegram_' + error.kind.toLowerCase() : 'telegram_send_failed';
    await logs.markError(channel.id, dedupKey, message);
    if (error instanceof TelegramError && (error.kind === 'AUTH' || error.kind === 'FATAL')) {
      return { retryAt: null, terminalError: message };
    }
    const delay =
      error instanceof TelegramError && error.kind === 'RATE_LIMIT'
        ? error.retryAfterMs
        : notificationRetryDelayMs(delivery.attempts);
    if (!delay || delivery.attempts > 5) return { retryAt: null, terminalError: message };
    return { retryAt: new Date(now.getTime() + delay), terminalError: null };
  }
}

async function mark(
  ctx: ProcessorContext,
  delivery: DomainEventDelivery,
  status: 'done' | 'failed' | 'retry',
  options: { error?: string; retryAt?: Date } = {},
) {
  await ctx.systemDb.events.markDelivery(delivery.eventId, 'notify', delivery.attempts, status, options);
}

function parseConfig(raw: string): TelegramConfig {
  const value = JSON.parse(raw) as Partial<TelegramConfig>;
  if (typeof value.botToken !== 'string' || value.botToken.length < 5) throw new Error('invalid bot token');
  if (typeof value.chatId !== 'string' || value.chatId.length < 1) throw new Error('invalid chat id');
  return { botToken: value.botToken, chatId: value.chatId };
}

function escapeType(type: string): string {
  return type.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function renderDailyDigest(payload: unknown): string {
  const value = isRecord(payload) ? payload : {};
  const lines = renderNotificationText('digest.daily', 'daily-report', value).split('\n');
  lines.push(webLinkLine());
  return lines.slice(0, 15).join('\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function webLinkLine(): string {
  const base = process.env.PHOBO_WEB_URL?.trim();
  if (base && /^https?:\/\//i.test(base)) {
    const href = escapeTelegramHtml(base.replace(/\/$/, '') + '/notifications');
    return '🌐 <a href="' + href + '">Mở trang thông báo</a>';
  }
  return '🌐 Web: <code>/notifications</code>';
}

function isDigestType(type: string): boolean {
  return type === 'campaign.completed' || type.startsWith('publication.');
}

function laterDate(current: Date | null, candidate: Date): Date {
  return !current || candidate > current ? candidate : current;
}

export async function scheduleNotifyConsumer(queue: Queue): Promise<void> {
  await queue.upsertJobScheduler(
    'notify-deliveries',
    { every: 5_000 },
    {
      name: 'notify-deliveries',
      data: {
        outboxId: 'notify-deliveries',
        organizationId: NIL_ORG,
        kind: 'notify',
        aggregateId: 'notify-deliveries',
        generation: 1,
        payload: {},
      } satisfies OutboxJob,
      opts: {
        removeOnComplete: { age: 60 * 60 },
        removeOnFail: { age: 24 * 60 * 60 },
        attempts: 1,
      },
    },
  );
}
