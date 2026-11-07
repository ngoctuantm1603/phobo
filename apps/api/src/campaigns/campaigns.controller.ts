import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentActor, CurrentTenant } from '../auth/auth.decorators.js';
import type { RequestActor } from '../auth/auth.types.js';
import { Can } from '../rbac/rbac.decorators.js';
import { CampaignsService } from './campaigns.service.js';

const uuid = z.string().uuid();
const iso = z.string().datetime({ offset: true });
const campaignKind = z.enum(['standard', 'cross_promo']);
const rawSettings = z.custom<unknown>((value) => value !== undefined, { message: 'settings bắt buộc' });
const campaignCreate = z
  .object({
    name: z.string().trim().min(1).max(500),
    brand_id: uuid.nullable().optional(),
    kind: campaignKind.optional(),
    target_page_id: uuid.nullable().optional(),
    starts_at: iso.optional(),
    ends_at: iso.nullable().optional(),
    settings: rawSettings,
  })
  .strict();
const campaignPatch = campaignCreate.partial().strict();
const targetInput = z
  .object({
    page_ids: z.array(uuid).max(500).default([]),
    group_ids: z.array(uuid).max(100).default([]),
    tag_ids: z.array(uuid).max(100).default([]),
  })
  .strict();
const contentsInput = z.object({ content_item_ids: z.array(uuid).max(500) }).strict();
const generateInput = z.object({ plan_hash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();

@Controller('campaigns')
export class CampaignsController {
  constructor(@Inject(CampaignsService) private readonly service: CampaignsService) {}

  @Can('campaign.manage', { collection: true })
  @Get()
  list(
    @CurrentTenant() ctx: TenantContext,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('kind') kind?: string,
  ) {
    return this.service.list(ctx, {
      cursor: cursor ? parse(uuid, cursor) : undefined,
      limit: limit ? parse(z.coerce.number().int().min(1).max(200), limit) : undefined,
      kind: kind ? parse(campaignKind, kind) : undefined,
    });
  }

  @Can('campaign.manage')
  @Post()
  create(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.service.create(ctx, actor, parse(campaignCreate, raw), req);
  }

  @Can('campaign.manage', { collection: true })
  @Get('source-suggestions')
  sourceSuggestions(
    @Query('target_page_id') targetPageId: string | undefined,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.service.sourceSuggestions(ctx, actor, parse(uuid, targetPageId));
  }

  @Can('campaign.manage', { collection: true })
  @Get(':id')
  get(@Param('id') id: string, @CurrentTenant() ctx: TenantContext) {
    return this.service.get(ctx, parse(uuid, id));
  }

  @Can('campaign.view')
  @Get(':id/growth')
  growth(@Param('id') id: string, @CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.service.growth(ctx, actor, parse(uuid, id));
  }

  @Can('campaign.manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @Req() req: FastifyRequest,
  ) {
    return this.service.update(ctx, parse(uuid, id), parse(campaignPatch, raw), req);
  }

  @Can('campaign.manage')
  @Put(':id/targets')
  targets(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @Req() req: FastifyRequest,
  ) {
    return this.service.targets(ctx, parse(uuid, id), parse(targetInput, raw), req);
  }

  @Can('campaign.manage')
  @Put(':id/contents')
  contents(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @Req() req: FastifyRequest,
  ) {
    return this.service.contents(ctx, parse(uuid, id), parse(contentsInput, raw).content_item_ids, req);
  }

  @Can('campaign.manage')
  @Post(':id/preview')
  preview(@Param('id') id: string, @CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.service.preview(ctx, actor, parse(uuid, id));
  }

  @Can('campaign.manage')
  @Post(':id/generate')
  async generate(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const value = parse(z.string().trim().min(1).max(255), key);
    const result = await this.service.generate(
      ctx,
      actor,
      parse(uuid, id),
      value,
      parse(generateInput, raw).plan_hash,
      req,
    );
    reply.status('replay' in result.data && result.data.replay === true ? 200 : 201);
    return result;
  }

  @Can('campaign.manage')
  @Post(':id/pause')
  pause(@Param('id') id: string, @CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    return this.service.changeStatus(ctx, parse(uuid, id), 'pause', req);
  }

  @Can('campaign.manage')
  @Post(':id/resume')
  resume(@Param('id') id: string, @CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    return this.service.changeStatus(ctx, parse(uuid, id), 'resume', req);
  }

  @Can('campaign.manage')
  @Post(':id/cancel')
  cancel(@Param('id') id: string, @CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    return this.service.changeStatus(ctx, parse(uuid, id), 'cancel', req);
  }

  @Can('campaign.manage', { collection: true })
  @Get(':id/progress')
  progress(@Param('id') id: string, @CurrentTenant() ctx: TenantContext) {
    return this.service.progress(ctx, parse(uuid, id));
  }
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new AppError(ErrorCodes.VALIDATION, 'Dữ liệu không hợp lệ', 422, {
      fields: result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  return result.data;
}
