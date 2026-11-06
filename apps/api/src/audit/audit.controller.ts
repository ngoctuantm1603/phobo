import { Controller, Get, Inject, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuditActions, type AuditAction, type TenantContext } from '@phobo/shared';
import { AppError, ErrorCodes } from '@phobo/shared';
import { z } from 'zod';
import { CurrentActor, CurrentTenant } from '../auth/auth.decorators.js';
import type { RequestActor } from '../auth/auth.types.js';
import { Can } from '../rbac/rbac.decorators.js';
import { AuditService } from './audit.service.js';

const auditActionSchema = z.enum(AuditActions as [AuditAction, ...AuditAction[]]);
const querySchema = z
  .object({
    actor_user_id: z.string().uuid().optional(),
    target_type: z.string().min(1).max(100).optional(),
    target_id: z.string().min(1).max(200).optional(),
    action: auditActionSchema.optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.from && value.to && new Date(value.from) > new Date(value.to)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['from'],
        message: 'from phải nhỏ hơn hoặc bằng to',
      });
    }
  });

@Controller('audit')
export class AuditController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  @Can('audit.view')
  @Get('export.csv')
  async exportCsv(
    @Query() raw: Record<string, unknown>,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const { cursor: _cursor, limit: _limit, ...query } = parseQuery(raw);
    const csv = await this.audit.exportCsv(
      ctx,
      actor.role,
      {
        actorUserId: query.actor_user_id,
        targetType: query.target_type,
        targetId: query.target_id,
        action: query.action,
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
      },
      req,
    );
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="audit.csv"');
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(csv);
  }

  @Can('audit.view')
  @Get()
  list(
    @Query() raw: Record<string, unknown>,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    const query = parseQuery(raw);
    return this.audit.list(ctx, actor.role, {
      actorUserId: query.actor_user_id,
      targetType: query.target_type,
      targetId: query.target_id,
      action: query.action,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      cursor: query.cursor,
      limit: query.limit,
    });
  }
}

function parseQuery(raw: Record<string, unknown>) {
  const parsed = querySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION, 'Query audit không hợp lệ', 400, {
      fields: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  return parsed.data;
}
