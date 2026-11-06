import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  DomainEventRepository,
  FacebookPageRepository,
  MetaConnectionRepository,
  NotificationChannelRepository,
  NotificationLogRepository,
  NotificationLogSystemRepository,
  PageMetricSnapshotRepository,
  PublicationSystemRepository,
  type Prisma,
} from '@phobo/database';
import {
  AppError,
  ErrorCodes,
  TelegramError,
  detectTelegramChats,
  renderNotificationText,
  sendTelegramMessage,
  systemContext,
  type NotificationEventType,
  type TenantContext,
} from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import type { ZodError } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecretsService } from '../secrets/secrets.service.js';

interface TelegramConfig {
  botToken: string;
  chatId: string;
}

interface PutTelegramInput {
  botToken?: string;
  chatId: string;
  events: NotificationEventType[];
  enabled: boolean;
  daily_report_hour?: number | null;
}

interface DetectTelegramInput {
  botToken?: string;
}

@Injectable()
export class NotificationsService {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SecretsService) private readonly secrets: SecretsService,
  ) {}

  async getTelegram(ctx: TenantContext) {
    const row = await new NotificationChannelRepository(ctx).get('telegram');
    return { data: row ? this.safeChannel(row) : null };
  }

  async putTelegram(ctx: TenantContext, input: PutTelegramInput, req: FastifyRequest) {
    const repo = new NotificationChannelRepository(ctx);
    const existing = await repo.get('telegram');
    const current = existing ? this.openConfig(existing.id, existing.configEnc) : null;
    if (!existing && !input.botToken) {
      throw new AppError(ErrorCodes.VALIDATION, 'Cần botToken khi tạo kênh Telegram', 400);
    }
    const id = existing?.id ?? randomUUID();
    const botToken = input.botToken ?? current?.botToken;
    if (!botToken) throw new AppError(ErrorCodes.VALIDATION, 'Thiếu botToken', 400);
    const config: TelegramConfig = { botToken, chatId: input.chatId };
    const sealed = this.secrets.seal(JSON.stringify(config), this.aad(id));
    const row = await repo.upsert({
      id,
      kind: 'telegram',
      configEnc: sealed,
      chatIdMasked: maskChatId(input.chatId),
      events: input.events,
      enabled: input.enabled,
      dailyReportHour: input.daily_report_hour,
    });
    const changedKeys = changed(existing, current, input);
    await this.audit.record(
      ctx,
      'notification.channel.update',
      {
        targetId: row.id,
        payload: {
          channelId: row.id,
          enabled: row.enabled,
          changedKeys,
          events: row.events,
          dailyReportHour: row.dailyReportHour,
        },
      },
      req,
    );
    return { data: this.safeChannel(row) };
  }

  async testTelegram(ctx: TenantContext, req: FastifyRequest) {
    const row = await new NotificationChannelRepository(ctx).get('telegram');
    if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'Chưa cấu hình kênh Telegram', 404);
    try {
      const plain = await this.secrets.reveal(ctx, row.configEnc, {
        resourceType: 'notification_channels',
        resourceId: row.id,
        aadField: 'config',
        capability: 'notify',
      });
      const config = parseConfig(plain);
      await sendTelegramMessage(config.botToken, config.chatId, 'PhoBo test', { timeoutMs: 8_000 });
    } catch {
      throw new AppError(
        ErrorCodes.NOTIFICATION_UNAVAILABLE,
        'Không gửi được tin nhắn Telegram kiểm tra',
        502,
      );
    }
    await this.audit.record(
      ctx,
      'notification.test',
      { targetId: row.id, payload: { channelId: row.id } },
      req,
    );
    return { ok: true };
  }

  async testWeeklyTelegram(ctx: TenantContext, req: FastifyRequest) {
    const row = await new NotificationChannelRepository(ctx).get('telegram');
    if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'Chưa cấu hình kênh Telegram', 404);
    if (!row.enabled) throw new AppError(ErrorCodes.VALIDATION, 'Kênh Telegram đang tắt', 400);

    const payload = await weeklyPreviewPayload(ctx, new Date());
    const event = await new DomainEventRepository(ctx).append(
      {
        type: 'digest.weekly',
        aggregateType: 'notification_channel',
        aggregateId: row.id + ':manual:' + randomUUID(),
        payload: payload as Prisma.InputJsonObject,
      },
      [],
    );
    const dedupKey = event.id + ':' + row.id;
    const logs = new NotificationLogSystemRepository(systemContext('notification-weekly-test'));
    await logs.insertIfAbsent({
      organizationId: ctx.organizationId,
      channelId: row.id,
      eventId: event.id,
      dedupKey,
    });

    try {
      const plain = await this.secrets.reveal(ctx, row.configEnc, {
        resourceType: 'notification_channels',
        resourceId: row.id,
        aadField: 'config',
        capability: 'notify',
      });
      const config = parseConfig(plain);
      await sendTelegramMessage(
        config.botToken,
        config.chatId,
        renderNotificationText('digest.weekly', row.id, payload),
        {
          timeoutMs: 8_000,
        },
      );
      await logs.markSent(row.id, dedupKey, new Date());
    } catch {
      await logs.markError(row.id, dedupKey, 'telegram_send_failed');
      throw new AppError(ErrorCodes.NOTIFICATION_UNAVAILABLE, 'Không gửi được báo cáo tuần Telegram', 502);
    }

    await this.audit.record(
      ctx,
      'notification.test',
      { targetId: row.id, payload: { channelId: row.id, eventId: event.id, eventType: 'digest.weekly' } },
      req,
    );
    return { ok: true, event_id: event.id };
  }

  async detectTelegramChat(ctx: TenantContext, input: DetectTelegramInput, req: FastifyRequest) {
    const row = await new NotificationChannelRepository(ctx).get('telegram');
    let botToken = input.botToken;
    if (!botToken && row) {
      try {
        const plain = await this.secrets.reveal(ctx, row.configEnc, {
          resourceType: 'notification_channels',
          resourceId: row.id,
          aadField: 'config',
          capability: 'notify',
        });
        botToken = parseConfig(plain).botToken;
      } catch {
        throw new AppError(
          ErrorCodes.NOTIFICATION_UNAVAILABLE,
          'Không đọc được cấu hình Telegram đã lưu',
          502,
        );
      }
    }
    if (!botToken) {
      throw new AppError(ErrorCodes.VALIDATION, 'Cần botToken hoặc kênh Telegram đã lưu', 400);
    }

    let chats;
    try {
      chats = await detectTelegramChats(botToken, { timeoutMs: 8_000 });
    } catch (error) {
      if (error instanceof TelegramError && error.kind === 'AUTH') {
        throw new AppError(ErrorCodes.TELEGRAM_TOKEN_INVALID, 'Bot token Telegram không hợp lệ', 422);
      }
      throw new AppError(ErrorCodes.NOTIFICATION_UNAVAILABLE, 'Không lấy được chat từ Telegram', 502);
    }

    await this.audit.record(
      ctx,
      'notification.detect_chat',
      {
        targetId: row?.id ?? null,
        payload: {
          ...(row ? { channelId: row.id } : {}),
          chatCount: chats.length,
        },
      },
      req,
    );
    return { chats };
  }

  async listLog(
    ctx: TenantContext,
    query: {
      cursor?: string;
      limit?: number;
      eventType?: NotificationEventType;
      status?: 'sent' | 'error' | 'pending';
    },
  ) {
    if (
      query.limit !== undefined &&
      (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 200)
    ) {
      throw new AppError(ErrorCodes.VALIDATION, 'limit không hợp lệ', 400);
    }
    const page = await new NotificationLogRepository(ctx).list(query);
    return {
      data: page.data.map((row) => ({
        id: row.id,
        channelId: row.channelId,
        eventId: row.eventId,
        dedupKey: row.dedupKey,
        sentAt: row.sentAt,
        error: row.error,
        status: row.sentAt ? 'sent' : row.error ? 'error' : 'pending',
        ...('eventType' in row && typeof row.eventType === 'string' ? { event_type: row.eventType } : {}),
        createdAt: row.createdAt,
      })),
      next_cursor: page.nextCursor,
    };
  }

  async retryLog(ctx: TenantContext, id: string, req: FastifyRequest) {
    const repo = new NotificationLogRepository(ctx);
    const retried = await repo.retryFailedDelivery(id, new Date());
    if (!retried) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy notification lỗi để gửi lại', 404);
    }
    const row = typeof retried === 'object' && retried !== null ? retried : null;
    await this.audit.record(
      ctx,
      'notification.retry',
      {
        targetId: id,
        payload: {
          logId: id,
          ...(row && 'eventId' in row && typeof row.eventId === 'string' ? { eventId: row.eventId } : {}),
        },
      },
      req,
    );
    return { ok: true };
  }

  invalidInput(error: ZodError): never {
    throw new AppError(ErrorCodes.VALIDATION, 'Dữ liệu không hợp lệ', 400, {
      fields: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }

  private openConfig(id: string, sealed: string): TelegramConfig {
    return parseConfig(this.secrets.open(sealed, this.aad(id)).plain);
  }

  private aad(id: string) {
    return 'notification_channels:' + id + ':config';
  }

  private safeChannel(row: {
    id: string;
    kind: string;
    chatIdMasked?: string | null;
    events: string[];
    enabled: boolean;
    dailyReportHour?: number | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      kind: row.kind,
      chatIdMasked: row.chatIdMasked ?? null,
      events: row.events,
      enabled: row.enabled,
      daily_report_hour: row.dailyReportHour ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

function parseConfig(raw: string): TelegramConfig {
  const parsed = JSON.parse(raw) as Partial<TelegramConfig>;
  if (typeof parsed.botToken !== 'string' || typeof parsed.chatId !== 'string')
    throw new Error('invalid config');
  return { botToken: parsed.botToken, chatId: parsed.chatId };
}

function maskChatId(chatId: string): string {
  return '***' + chatId.slice(-4);
}

function changed(
  existing: { events: string[]; enabled: boolean; dailyReportHour?: number | null } | null,
  current: TelegramConfig | null,
  input: PutTelegramInput,
): string[] {
  if (!existing) return ['bot_token', 'chat_id', 'events', 'enabled', 'daily_report_hour'];
  const keys: string[] = [];
  if (input.botToken) keys.push('bot_token');
  if (current?.chatId !== input.chatId) keys.push('chat_id');
  if (JSON.stringify(existing.events) !== JSON.stringify(input.events)) keys.push('events');
  if (existing.enabled !== input.enabled) keys.push('enabled');
  if (input.daily_report_hour !== undefined && existing.dailyReportHour !== input.daily_report_hour) {
    keys.push('daily_report_hour');
  }
  return keys;
}

async function weeklyPreviewPayload(ctx: TenantContext, now: Date): Promise<Record<string, unknown>> {
  const pages = await new FacebookPageRepository(ctx).exportRows();
  const pageIds = pages.map((page) => page.id);
  const currentDate = new Date(now.toISOString().slice(0, 10) + 'T00:00:00.000Z');
  const previousDate = new Date(currentDate);
  previousDate.setUTCDate(previousDate.getUTCDate() - 7);
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
  const metrics = new WeeklyPageMetricRepository(ctx);
  const [currentRows, previousRows, publications, reconnectConnections] = await Promise.all([
    metrics.latestLifetimeAt(pageIds, currentDate),
    metrics.latestLifetimeAt(pageIds, previousDate),
    new PublicationSystemRepository(systemContext('notification-weekly-preview')).dailyDigestCounts(
      ctx.organizationId,
      since,
      now,
    ),
    new MetaConnectionRepository(ctx).listNewest(),
  ]);
  const current = latestFollowers(currentRows);
  const previous = latestFollowers(previousRows);
  const ranked = pages.flatMap((page) => {
    const delta = comparePercent(current.get(page.id), previous.get(page.id));
    return delta == null ? [] : [{ page_id: page.id, name: page.name, delta_pct: delta }];
  });
  const reconnectIds = new Set(
    reconnectConnections
      .filter((connection) => connection.status === 'needs_reconnect')
      .map((connection) => connection.id),
  );
  const totalFollowers = sumValues(current);
  const previousFollowers = sumValues(previous);
  return {
    iso_week: isoWeekKey(now),
    total_followers: totalFollowers,
    followers_delta_pct: comparePercent(totalFollowers, previousFollowers),
    top_up: ranked
      .filter((row) => row.delta_pct > 0)
      .sort((a, b) => b.delta_pct - a.delta_pct)
      .slice(0, 3),
    top_down: ranked
      .filter((row) => row.delta_pct < 0)
      .sort((a, b) => a.delta_pct - b.delta_pct)
      .slice(0, 3),
    publications_published: publications.published,
    publications_failed: publications.failed,
    pages_needs_reconnect: pages.filter((page) => reconnectIds.has(page.metaConnectionId)).length,
  };
}

class WeeklyPageMetricRepository extends PageMetricSnapshotRepository {
  async latestLifetimeAt(
    pageIds: string[],
    cutoff: Date,
  ): Promise<Array<{ facebookPageId: string; value: bigint }>> {
    if (!pageIds.length) return [];
    const rows = await this.db.pageMetricSnapshot.findMany({
      where: {
        facebookPageId: { in: pageIds },
        metric: 'followers_count',
        period: 'lifetime',
        metricDate: { lte: cutoff },
      },
      select: { id: true, facebookPageId: true, value: true, metricDate: true, fetchedAt: true },
      orderBy: [{ facebookPageId: 'asc' }, { metricDate: 'desc' }, { fetchedAt: 'desc' }, { id: 'desc' }],
    });
    const latest = new Map<string, { facebookPageId: string; value: bigint }>();
    for (const row of rows) {
      if (!latest.has(row.facebookPageId)) {
        latest.set(row.facebookPageId, { facebookPageId: row.facebookPageId, value: row.value });
      }
    }
    return [...latest.values()];
  }
}

function latestFollowers(rows: Array<{ facebookPageId: string; value: bigint }>): Map<string, number> {
  const result = new Map<string, number>();
  for (const row of rows)
    if (!result.has(row.facebookPageId)) result.set(row.facebookPageId, Number(row.value));
  return result;
}

function comparePercent(current: number | undefined, previous: number | undefined): number | null {
  if (current == null || previous == null || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

function sumValues(values: Map<string, number>): number {
  let total = 0;
  for (const value of values.values()) total += value;
  return total;
}

function isoWeekKey(value: Date): string {
  const date = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return date.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
}
