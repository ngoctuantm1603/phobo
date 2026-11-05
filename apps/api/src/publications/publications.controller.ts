import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { PublicationStatuses, AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentActor, CurrentTenant } from '../auth/auth.decorators.js';
import type { RequestActor } from '../auth/auth.types.js';
import { Can } from '../rbac/rbac.decorators.js';
import { PublicationService } from './publications.service.js';

const uuid = z.string().uuid();
const instant = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));
const timezone = z.string().trim().min(1).max(100).refine(isTimezone, 'timezone không hợp lệ');
const createPayload = z
  .object({
    page_id: uuid,
    content_item_id: uuid,
    scheduled_at: instant,
    timezone,
  })
  .strict();
const reschedulePayload = z.object({ scheduled_at: instant }).strict();

@Controller('publications')
export class PublicationsController {
  constructor(@Inject(PublicationService) private readonly service: PublicationService) {}

  @Can('publication.view', { collection: true })
  @Get()
  list(
    @Query('cursor') cursor: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @Query('status') statusRaw: string | undefined,
    @Query('page_id') pageIdRaw: string | undefined,
    @Query('campaign_id') campaignIdRaw: string | undefined,
    @Query('from') fromRaw: string | undefined,
    @Query('to') toRaw: string | undefined,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.list(ctx, actor, {
      cursor,
      limit: limitRaw ? parse(z.coerce.number().int().min(1).max(200), limitRaw) : undefined,
      status: statusRaw ? parse(z.enum(PublicationStatuses), statusRaw) : undefined,
      pageId: pageIdRaw ? parse(uuid, pageIdRaw) : undefined,
      campaignId: campaignIdRaw ? parse(uuid, campaignIdRaw) : undefined,
      from: fromRaw ? parse(instant, fromRaw) : undefined,
      to: toRaw ? parse(instant, toRaw) : undefined,
    });
  }

  @Can('publication.schedule', { collection: true })
  @Post()
  create(
    @Body() raw: unknown,
    @Headers('idempotency-key') idempotencyKeyRaw: string | undefined,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(createPayload, raw);
    const idempotencyKey = parse(uuid, idempotencyKeyRaw);
    return this.service.createFrozen(
      ctx,
      {
        pageId: input.page_id,
        contentItemId: input.content_item_id,
        scheduledAt: input.scheduled_at,
        timezone: input.timezone,
        actor,
        idempotencyKey,
      },
      req,
    );
  }

  @Can('publication.view', { collection: true })
  @Get(':id')
  get(@Param('id') idRaw: string, @CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.service.get(ctx, actor, parse(uuid, idRaw));
  }

  @Can('publication.view', { collection: true })
  @Get(':id/attempts')
  attempts(
    @Param('id') idRaw: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.attempts(ctx, actor, parse(uuid, idRaw));
  }

  @Can('publication.reschedule', { collection: true })
  @Post(':id/reschedule')
  reschedule(
    @Param('id') idRaw: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(reschedulePayload, raw);
    return this.service.reschedule(ctx, actor, parse(uuid, idRaw), input.scheduled_at, req);
  }

  @Can('publication.pause', { collection: true })
  @Post(':id/pause')
  pause(
    @Param('id') idRaw: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.service.pause(ctx, actor, parse(uuid, idRaw), req);
  }

  @Can('publication.pause', { collection: true })
  @Post(':id/resume')
  resume(
    @Param('id') idRaw: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.service.resume(ctx, actor, parse(uuid, idRaw), req);
  }

  @Can('publication.cancel', { collection: true })
  @Post(':id/cancel')
  cancel(
    @Param('id') idRaw: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.service.cancel(ctx, actor, parse(uuid, idRaw), req);
  }

  @Can('publication.schedule', { collection: true })
  @Post(':id/retry')
  retry(
    @Param('id') idRaw: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.service.retry(ctx, actor, parse(uuid, idRaw), req);
  }

  @Can('publication.retry_anyway', { collection: true })
  @Post(':id/retry-anyway')
  retryAnyway(
    @Param('id') idRaw: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.service.retryAnyway(ctx, actor, parse(uuid, idRaw), req);
  }
}

function parse<TSchema extends z.ZodTypeAny>(schema: TSchema, raw: unknown): z.infer<TSchema> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new AppError(ErrorCodes.VALIDATION, 'Dữ liệu không hợp lệ', 422, parsed.error.flatten());
}

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}
