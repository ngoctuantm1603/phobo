import { Body, Controller, Get, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { NOTIFICATION_EVENTS, type TenantContext } from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentTenant } from '../auth/auth.decorators.js';
import { Can } from '../rbac/rbac.decorators.js';
import { NotificationsService } from './notifications.service.js';

const channelInput = z
  .object({
    botToken: z.string().trim().min(5).max(512).optional(),
    chatId: z.string().trim().min(1).max(128),
    events: z.array(z.enum(NOTIFICATION_EVENTS)).max(NOTIFICATION_EVENTS.length),
    enabled: z.boolean(),
    daily_report_hour: z.number().int().min(0).max(23).nullable().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (new Set(input.events).size !== input.events.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['events'], message: 'events không được trùng' });
    }
  });

const detectChatInput = z.object({ botToken: z.string().trim().min(5).max(512).optional() }).strict();
const logStatus = z.enum(['sent', 'error', 'pending']);
const logId = z.string().uuid();

@Controller('notifications')
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly service: NotificationsService) {}

  @Can('notification.manage')
  @Get('channels/telegram')
  getChannel(@CurrentTenant() ctx: TenantContext) {
    return this.service.getTelegram(ctx);
  }

  @Can('notification.manage')
  @Put('channels/telegram')
  putChannel(@Body() raw: unknown, @CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    const parsed = channelInput.safeParse(raw);
    if (!parsed.success) return this.service.invalidInput(parsed.error);
    return this.service.putTelegram(ctx, parsed.data, req);
  }

  @Can('notification.manage')
  @Post('channels/telegram/test')
  testChannel(@CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    return this.service.testTelegram(ctx, req);
  }

  @Can('notification.manage')
  @Post('channels/telegram/test-weekly')
  testWeeklyReport(@CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    return this.service.testWeeklyTelegram(ctx, req);
  }

  @Can('notification.manage')
  @Post('channels/telegram/detect-chat')
  detectChat(@Body() raw: unknown, @CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    const parsed = detectChatInput.safeParse(raw ?? {});
    if (!parsed.success) return this.service.invalidInput(parsed.error);
    return this.service.detectTelegramChat(ctx, parsed.data, req);
  }

  @Can('notification.manage')
  @Get('log')
  listLog(
    @CurrentTenant() ctx: TenantContext,
    @Query('cursor') cursor?: string,
    @Query('limit') limitRaw?: string,
    @Query('event_type') eventTypeRaw?: string,
    @Query('status') statusRaw?: string,
  ) {
    const eventType = eventTypeRaw ? z.enum(NOTIFICATION_EVENTS).safeParse(eventTypeRaw) : null;
    if (eventType && !eventType.success) return this.service.invalidInput(eventType.error);
    const status = statusRaw ? logStatus.safeParse(statusRaw) : null;
    if (status && !status.success) return this.service.invalidInput(status.error);
    return this.service.listLog(ctx, {
      cursor,
      limit: limitRaw ? Number(limitRaw) : undefined,
      eventType: eventType?.data,
      status: status?.data,
    });
  }

  @Can('notification.manage')
  @Post('log/:id/retry')
  retryLog(@Param('id') rawId: string, @CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    const parsed = logId.safeParse(rawId);
    if (!parsed.success) return this.service.invalidInput(parsed.error);
    return this.service.retryLog(ctx, parsed.data, req);
  }
}
