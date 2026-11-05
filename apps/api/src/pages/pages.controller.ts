import { Body, Controller, Get, Inject, Param, Put, Query, Req } from '@nestjs/common';
import { PageGrantPermissions } from '@phobo/permissions';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentActor, CurrentTenant } from '../auth/auth.decorators.js';
import type { RequestActor } from '../auth/auth.types.js';
import { Can } from '../rbac/rbac.decorators.js';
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

@Controller('pages')
export class PagesController {
  constructor(@Inject(PagesService) private readonly pages: PagesService) {}

  @Can('page.view', { collection: true })
  @Get()
  list(
    @Query('cursor') cursor: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @Query('status') statusRaw: string | undefined,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    const limit = limitRaw ? parse(z.coerce.number().int().min(1).max(200), limitRaw) : undefined;
    const status = statusRaw ? parse(pageStatusSchema, statusRaw) : undefined;
    return this.pages.list(ctx, actor, { cursor, limit, status });
  }

  @Can('page.view', { pageParam: 'id' })
  @Get(':id')
  get(@Param('id') id: string, @CurrentTenant() ctx: TenantContext) {
    return this.pages.get(ctx, id);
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
