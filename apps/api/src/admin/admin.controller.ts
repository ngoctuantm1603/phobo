import { Body, Controller, Get, Inject, Put, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, ErrorCodes, FeatureFlagKeys, type TenantContext } from '@phobo/shared';
import { CurrentActor, CurrentTenant } from '../auth/auth.decorators.js';
import type { RequestActor } from '../auth/auth.types.js';
import { Authenticated, Can } from '../rbac/rbac.decorators.js';
import { AdminService } from './admin.service.js';
import { HealthService } from './health.service.js';

const outboxQuerySchema = z.object({
  status: z.enum(['pending', 'stale']).default('pending'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const jsonValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);
const flagUpdateSchema = z.object({
  key: z.enum(FeatureFlagKeys as [(typeof FeatureFlagKeys)[number], ...(typeof FeatureFlagKeys)[number][]]),
  enabled: z.boolean(),
  payload: jsonValueSchema.optional(),
  scope: z.enum(['organization', 'global']),
});

@Controller('admin')
export class AdminController {
  constructor(
    @Inject(HealthService) private readonly health: HealthService,
    @Inject(AdminService) private readonly admin: AdminService,
  ) {}

  @Authenticated()
  @Get('health')
  getHealth() {
    return this.health.check();
  }

  @Can('admin.health')
  @Get('outbox')
  listOutbox(@Query() raw: Record<string, unknown>) {
    const query = parse(outboxQuerySchema, raw);
    return this.admin.listOutbox(query.status ?? 'pending', query.limit ?? 50);
  }

  @Can('admin.health')
  @Get('queues')
  listQueues() {
    return this.admin.listQueues();
  }

  @Can('admin.flags')
  @Get('flags')
  listFlags(@CurrentTenant() ctx: TenantContext) {
    return this.admin.listFlags(ctx);
  }

  @Can('admin.flags')
  @Put('flags')
  updateFlag(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(flagUpdateSchema, raw);
    return this.admin.updateFlag(ctx, actor, input, {
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
      requestId: String(req.id),
    });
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
