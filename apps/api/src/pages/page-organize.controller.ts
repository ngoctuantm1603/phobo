import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentTenant } from '../auth/auth.decorators.js';
import { Can } from '../rbac/rbac.decorators.js';
import { PageManagementService } from './page-management.service.js';

const uuid = z.string().uuid();
const name = z.string().trim().min(1).max(120);
const groupInput = z.object({ name, sort_order: z.number().int().min(0).max(1_000_000).optional() }).strict();
const groupPatch = groupInput.partial().refine((value) => Object.keys(value).length > 0);
const idsInput = (key: 'page_ids' | 'tag_ids') =>
  z
    .object({ [key]: z.array(uuid).max(200) })
    .strict()
    .refine(
      (value) => new Set(value[key] as string[]).size === (value[key] as string[]).length,
      'Danh sách không được trùng',
    );
const groupMembers = idsInput('page_ids');

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(ErrorCodes.VALIDATION, 'Dữ liệu không hợp lệ', 400, {
      fields: result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  return result.data;
}

function requestMeta(req: FastifyRequest) {
  return { ip: req.ip, userAgent: req.headers['user-agent'] ?? null, requestId: String(req.id) };
}

@Controller('page-groups')
export class PageGroupsController {
  constructor(@Inject(PageManagementService) private readonly management: PageManagementService) {}

  @Can('page.group.manage')
  @Get()
  list(@CurrentTenant() ctx: TenantContext) {
    return this.management.groups(ctx);
  }

  @Can('page.group.manage')
  @Post()
  create(@CurrentTenant() ctx: TenantContext, @Body() raw: unknown, @Req() req: FastifyRequest) {
    const input = parse(groupInput, raw);
    return this.management.createGroup(
      ctx,
      { name: input.name, sortOrder: input.sort_order },
      requestMeta(req),
    );
  }

  @Can('page.group.manage')
  @Patch(':id')
  patch(
    @CurrentTenant() ctx: TenantContext,
    @Param('id') rawId: string,
    @Body() raw: unknown,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(groupPatch, raw);
    return this.management.patchGroup(
      ctx,
      parse(uuid, rawId),
      { name: input.name, sortOrder: input.sort_order },
      requestMeta(req),
    );
  }

  @Can('page.group.manage')
  @Delete(':id')
  remove(@CurrentTenant() ctx: TenantContext, @Param('id') rawId: string, @Req() req: FastifyRequest) {
    return this.management.deleteGroup(ctx, parse(uuid, rawId), requestMeta(req));
  }

  @Can('page.group.manage')
  @Put(':id/members')
  members(
    @CurrentTenant() ctx: TenantContext,
    @Param('id') rawId: string,
    @Body() raw: unknown,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(groupMembers, raw);
    return this.management.replaceGroupMembers(
      ctx,
      parse(uuid, rawId),
      input.page_ids as string[],
      requestMeta(req),
    );
  }
}

@Controller('page-tags')
export class PageTagsController {
  constructor(@Inject(PageManagementService) private readonly management: PageManagementService) {}

  @Can('page.tag.manage')
  @Get()
  list(@CurrentTenant() ctx: TenantContext) {
    return this.management.tags(ctx);
  }

  @Can('page.tag.manage')
  @Post()
  create(@CurrentTenant() ctx: TenantContext, @Body() raw: unknown, @Req() req: FastifyRequest) {
    const input = parse(z.object({ name }).strict(), raw);
    return this.management.createTag(ctx, input.name, requestMeta(req));
  }

  @Can('page.tag.manage')
  @Delete(':id')
  remove(@CurrentTenant() ctx: TenantContext, @Param('id') rawId: string, @Req() req: FastifyRequest) {
    return this.management.deleteTag(ctx, parse(uuid, rawId), requestMeta(req));
  }
}
