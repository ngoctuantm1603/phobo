import { Body, Controller, Get, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { PageGrantPermissions } from '@phobo/permissions';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentActor, CurrentTenant } from '../auth/auth.decorators.js';
import type { RequestActor } from '../auth/auth.types.js';
import { Can } from '../rbac/rbac.decorators.js';
import { PageManagementService } from './page-management.service.js';
import { PagesService } from './pages.service.js';

const permissionSchema = z.enum(PageGrantPermissions);
const grantsSchema = z
  .object({
    grants: z.array(
      z.object({
        membership_id: z.string().uuid(),
        permissions: z.array(permissionSchema).max(PageGrantPermissions.length),
      }),
    ),
  })
  .superRefine((value, ctx) => {
    const membershipIds = new Set<string>();
    for (const [index, grant] of value.grants.entries()) {
      if (membershipIds.has(grant.membership_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['grants', index, 'membership_id'],
          message: 'membership_id bị trùng',
        });
      }
      membershipIds.add(grant.membership_id);
      if (new Set(grant.permissions).size !== grant.permissions.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['grants', index, 'permissions'],
          message: 'permissions bị trùng',
        });
      }
    }
  });
const pageStatusSchema = z.enum(['active', 'disconnected', 'limited']);
const uuid = z.string().uuid();
const pagePatch = z
  .object({
    brand_id: uuid.nullable().optional(),
    archived: z.literal(true).optional(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 0, 'Yêu cầu có ít nhất một trường');
const tagsInput = z
  .object({ tag_ids: z.array(uuid).max(200) })
  .strict()
  .refine((input) => new Set(input.tag_ids).size === input.tag_ids.length, 'tag_ids không được trùng');

@Controller('pages')
export class PagesController {
  constructor(
    @Inject(PagesService) private readonly pages: PagesService,
    @Inject(PageManagementService) private readonly management: PageManagementService,
  ) {}

  @Can('page.view', { collection: true })
  @Get()
  list(
    @Query('cursor') cursor: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @Query('status') statusRaw: string | undefined,
    @Query('group_id') groupIdRaw: string | undefined,
    @Query('tag_id') tagIdRaw: string | undefined,
    @Query('brand_id') brandIdRaw: string | undefined,
    @Query('q') queryRaw: string | undefined,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    const limit = limitRaw ? parse(z.coerce.number().int().min(1).max(200), limitRaw) : undefined;
    const status = statusRaw ? parse(pageStatusSchema, statusRaw) : undefined;
    const groupId = groupIdRaw ? parse(uuid, groupIdRaw) : undefined;
    const tagId = tagIdRaw ? parse(uuid, tagIdRaw) : undefined;
    const brandId = brandIdRaw ? parse(uuid, brandIdRaw) : undefined;
    const q = queryRaw ? parse(z.string().trim().min(1).max(200), queryRaw) : undefined;
    return this.pages.list(ctx, actor, { cursor, limit, status, groupId, tagId, brandId, q });
  }

  @Can('page.view', { collection: true })
  @Get('export.csv')
  async exportCsv(
    @Query('status') statusRaw: string | undefined,
    @Query('group_id') groupIdRaw: string | undefined,
    @Query('tag_id') tagIdRaw: string | undefined,
    @Query('brand_id') brandIdRaw: string | undefined,
    @Query('q') queryRaw: string | undefined,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const csv = await this.management.exportCsv(ctx, await this.pages.allowedIds(ctx, actor), {
      status: statusRaw ? parse(pageStatusSchema, statusRaw) : undefined,
      groupId: groupIdRaw ? parse(uuid, groupIdRaw) : undefined,
      tagId: tagIdRaw ? parse(uuid, tagIdRaw) : undefined,
      brandId: brandIdRaw ? parse(uuid, brandIdRaw) : undefined,
      q: queryRaw ? parse(z.string().trim().min(1).max(200), queryRaw) : undefined,
    });
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header(
      'content-disposition',
      'attachment; filename="pages-' +
        ctx.organizationId +
        '-' +
        new Date().toISOString().slice(0, 10) +
        '.csv"',
    );
    reply.header('x-content-type-options', 'nosniff');
    return csv;
  }

  @Can('page.view', { pageParam: 'id' })
  @Get(':id')
  get(@Param('id') id: string, @CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.pages.get(ctx, parse(uuid, id), actor);
  }

  @Can('page.import')
  @Patch(':id')
  patch(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(pagePatch, raw);
    return this.management.patchPage(
      ctx,
      parse(uuid, id),
      { brandId: input.brand_id, archived: input.archived },
      { ip: req.ip, userAgent: req.headers['user-agent'] ?? null, requestId: String(req.id) },
    );
  }

  @Can('page.tag.manage')
  @Put(':id/tags')
  tags(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(tagsInput, raw);
    return this.management.replacePageTags(ctx, parse(uuid, id), input.tag_ids, {
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
      requestId: String(req.id),
    });
  }

  @Can('page.import')
  @Post(':id/recheck-capabilities')
  recheck(@Param('id') id: string, @CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    return this.management.recheck(ctx, parse(uuid, id), {
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
      requestId: String(req.id),
    });
  }

  @Can('page.grant.manage', { pageParam: 'id' })
  @Get(':id/grants')
  grants(@Param('id') id: string, @CurrentTenant() ctx: TenantContext) {
    return this.pages.listGrants(ctx, id);
  }

  @Can('page.grant.manage', { pageParam: 'id' })
  @Put(':id/grants')
  replaceGrants(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(grantsSchema, raw);
    return this.pages.replaceGrants(
      ctx,
      actor,
      id,
      input.grants.map((grant) => ({
        membershipId: grant.membership_id,
        permissions: grant.permissions,
      })),
      { ip: req.ip, userAgent: req.headers['user-agent'] ?? null, requestId: String(req.id) },
    );
  }
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION, 'Dữ liệu không hợp lệ', 400, {
      fields: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
