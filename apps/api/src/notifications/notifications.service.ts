import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { NotificationChannelRepository, NotificationLogRepository } from '@phobo/database';
import {
  AppError,
  ErrorCodes,
  sendTelegramMessage,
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

  async listLog(ctx: TenantContext, query: { cursor?: string; limit?: number }) {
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
        createdAt: row.createdAt,
      })),
      next_cursor: page.nextCursor,
    };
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
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      kind: row.kind,
      chatIdMasked: row.chatIdMasked ?? null,
      events: row.events,
      enabled: row.enabled,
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
  existing: { events: string[]; enabled: boolean } | null,
  current: TelegramConfig | null,
  input: PutTelegramInput,
): string[] {
  if (!existing) return ['bot_token', 'chat_id', 'events', 'enabled'];
  const keys: string[] = [];
  if (input.botToken) keys.push('bot_token');
  if (current?.chatId !== input.chatId) keys.push('chat_id');
  if (JSON.stringify(existing.events) !== JSON.stringify(input.events)) keys.push('events');
  if (existing.enabled !== input.enabled) keys.push('enabled');
  return keys;
}
