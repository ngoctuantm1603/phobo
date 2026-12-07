import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import {
  ContentStatuses,
  ContentTypes,
  MediaModes,
  AppError,
  ErrorCodes,
  type TenantContext,
} from '@phobo/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentActor, CurrentTenant } from '../auth/auth.decorators.js';
import type { RequestActor } from '../auth/auth.types.js';
import { Can } from '../rbac/rbac.decorators.js';
import { ContentService } from './content.service.js';
import { CaptionService } from './caption.service.js';

const uuid = z.string().uuid();
const versionPayload = z
  .object({
    body: z.string().max(200_000).nullable().optional(),
    link_url: z.string().max(4_000).nullable().optional(),
    seed_comments: z.array(z.string().max(1_000)).max(10).optional(),
    media_ids: z.array(uuid).max(10).optional(),
    change_note: z.string().max(1_000).nullable().optional(),
  })
  .strict();
const createPayload = versionPayload
  .extend({
    title: z.string().trim().min(1).max(500),
    brand_id: uuid.nullable().optional(),
    content_type: z.enum(ContentTypes),
  })
  .strict();
const variantPayload = z
  .object({
    body_override: z.string().max(200_000).nullable().optional(),
    link_override: z.string().max(4_000).nullable().optional(),
    media_mode: z.enum(MediaModes),
    media_ids: z.array(uuid).max(10).optional(),
  })
  .strict();
const decisionPayload = z.object({ version_id: uuid }).strict();
const rejectPayload = decisionPayload.extend({ note: z.string().trim().min(1).max(2_000) }).strict();
const captionPayload = z
  .object({
    brandId: uuid,
    brief: z.string().trim().min(10).max(1000),
    tone: z.enum(['than_thien', 'chuyen_nghiep', 'hai_huoc', 'ban_hang']),
    length: z.enum(['ngan', 'vua', 'dai']),
    count: z.number().int().min(1).max(3),
    useExamples: z.boolean().default(true),
  })
  .strict();

@Controller('content')
export class ContentController {
  constructor(
    @Inject(ContentService) private readonly service: ContentService,
    @Inject(CaptionService) private readonly captions: CaptionService,
  ) {}

  @Can('content.create')
  @Get('ai/status')
  aiStatus(@CurrentTenant() ctx: TenantContext, @Query('brandId') brandId?: string) {
    return this.captions.status(ctx, brandId ? parse(uuid, brandId) : undefined);
  }

  @Can('content.create')
  @Post('ai/caption-drafts')
  @HttpCode(200)
  captionDrafts(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.captions.generate(ctx, actor.userId, parse(captionPayload, raw), req, reply);
  }

  @Can('content.view', { collection: true })
  @Get()
  list(
    @Query('cursor') cursor: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @Query('status') statusRaw: string | undefined,
    @Query('brand_id') brandRaw: string | undefined,
    @Query('content_type') typeRaw: string | undefined,
    @Query('q') qRaw: string | undefined,
    @CurrentTenant() ctx: TenantContext,
  ) {
    return this.service.list(ctx, {
      cursor,
      limit: limitRaw ? parse(z.coerce.number().int().min(1).max(200), limitRaw) : undefined,
      status: statusRaw ? parse(z.enum(ContentStatuses), statusRaw) : undefined,
      brandId: brandRaw ? parse(uuid, brandRaw) : undefined,
      contentType: typeRaw ? parse(z.enum(ContentTypes), typeRaw) : undefined,
      q: qRaw ? parse(z.string().trim().min(1).max(200), qRaw) : undefined,
    });
  }

  @Can('content.create')
  @Post()
  create(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(createPayload, raw);
    return this.service.create(
      ctx,
      actor,
      {
        title: input.title,
        brandId: input.brand_id,
        contentType: input.content_type,
        body: input.body,
        linkUrl: input.link_url,
        seedComments: input.seed_comments,
        mediaIds: input.media_ids,
        changeNote: input.change_note,
      },
      req,
    );
  }

  @Can('content.view', { collection: true })
  @Get(':id')
  get(@Param('id') id: string, @CurrentTenant() ctx: TenantContext) {
    return this.service.get(ctx, parse(uuid, id));
  }

  @Can('content.edit')
  @Post(':id/versions')
  createVersion(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(versionPayload, raw);
    return this.service.createVersion(
      ctx,
      actor,
      parse(uuid, id),
      {
        body: input.body,
        linkUrl: input.link_url,
        seedComments: input.seed_comments,
        mediaIds: input.media_ids,
        changeNote: input.change_note,
      },
      req,
    );
  }

  @Can('content.view', { collection: true })
  @Get(':id/versions')
  versions(@Param('id') id: string, @CurrentTenant() ctx: TenantContext) {
    return this.service.listVersions(ctx, parse(uuid, id));
  }

  @Can('content.edit')
  @Put(':id/variants/:pageId')
  variant(
    @Param('id') id: string,
    @Param('pageId') pageId: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(variantPayload, raw);
    return this.service.upsertVariant(
      ctx,
      actor,
      parse(uuid, id),
      parse(uuid, pageId),
      {
        bodyOverride: input.body_override,
        linkOverride: input.link_override,
        mediaMode: input.media_mode,
        mediaIds: input.media_ids,
      },
      req,
    );
  }

  @Can('content.create')
  @Post(':id/submit')
  submit(
    @Param('id') id: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.service.submit(ctx, actor, parse(uuid, id), req);
  }

  @Can('content.approve', { collection: true })
  @Post(':id/approve')
  approve(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.service.approve(ctx, actor, parse(uuid, id), parse(decisionPayload, raw).version_id, req);
  }

  @Can('content.approve', { collection: true })
  @Post(':id/reject')
  reject(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(rejectPayload, raw);
    return this.service.reject(ctx, actor, parse(uuid, id), input.version_id, input.note, req);
  }

  @Can('content.edit')
  @Post(':id/archive')
  archive(@Param('id') id: string, @CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    return this.service.archive(ctx, parse(uuid, id), req);
  }
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION, 'Dữ liệu không hợp lệ', 400, {
      fields: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  return parsed.data;
}
