import { Body, Controller, Get, Inject, Post, Query, Req, Res } from '@nestjs/common';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentActor, CurrentTenant } from '../auth/auth.decorators.js';
import type { RequestActor } from '../auth/auth.types.js';
import { Can } from '../rbac/rbac.decorators.js';
import {
  INSIGHT_METRICS,
  InsightsService,
  type InsightMetric,
  type InsightPageQuery,
  type InsightSummaryQuery,
} from './insights.service.js';

const uuid = z.string().uuid();
const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => Number.isFinite(Date.parse(value + 'T00:00:00.000Z')), 'Ngày không hợp lệ');
const metricSchema = z.enum(INSIGHT_METRICS);
const granularitySchema = z.enum(['day', 'week', 'month']);
const syncBody = z
  .object({
    page_ids: z.array(uuid).max(50).optional(),
    since: dateOnly.optional(),
    until: dateOnly.optional(),
  })
  .strict();

@Controller('insights')
export class InsightsController {
  constructor(@Inject(InsightsService) private readonly insights: InsightsService) {}

  @Can('insights.view', { collection: true })
  @Get('pages')
  pages(
    @Query() raw: Record<string, unknown>,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    const query = parsePageQuery(raw);
    return this.insights.pages(ctx, actor, query);
  }

  @Can('insights.view', { collection: true })
  @Get('compare')
  compare(
    @Query() raw: Record<string, unknown>,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    const query = parseCompareQuery(raw);
    return this.insights.compare(ctx, actor, query);
  }

  @Can('insights.view', { collection: true })
  @Get('summary')
  summary(
    @Query() raw: Record<string, unknown>,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    const query: InsightSummaryQuery = {
      by: parse(z.enum(['brand', 'group']), raw.by),
      from: parse(dateOnly, raw.from),
      to: parse(dateOnly, raw.to),
      metric: parse(metricSchema, raw.metric),
      compare: raw.compare === undefined ? undefined : parse(z.literal('previous_period'), raw.compare),
    };
    return this.insights.summary(ctx, actor, query);
  }

  @Can('insights.export', { collection: true })
  @Get('export.xlsx')
  async exportXlsx(
    @Query() raw: Record<string, unknown>,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const query = parsePageQuery(raw);
    const exported = await this.insights.exportXlsx(ctx, actor, query, req);
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('content-disposition', `attachment; filename="${exported.filename}"`);
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(exported.buffer);
  }

  @Can('insights.view', { collection: true })
  @Post('sync')
  sync(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(syncBody, raw);
    return this.insights.sync(ctx, actor, input, req);
  }

  @Can('insights.view', { collection: true })
  @Get('sync-runs')
  syncRuns(
    @Query('page_id') pageIdRaw: string | undefined,
    @Query('cursor') cursorRaw: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    const pageId = parse(uuid, pageIdRaw);
    const cursor = cursorRaw ? parse(uuid, cursorRaw) : undefined;
    const limit = limitRaw ? parse(z.coerce.number().int().min(1).max(200), limitRaw) : undefined;
    return this.insights.syncRuns(ctx, actor, pageId, { cursor, limit });
  }
}

function parsePageQuery(raw: Record<string, unknown>): InsightPageQuery {
  const pageIds = parseUuidList(raw.page_ids, 'page_ids');
  const metrics = parseMetrics(raw['metric[]'] ?? raw.metric);
  return {
    pageIds,
    groupId: optionalUuid(raw.group_id, 'group_id'),
    tagId: optionalUuid(raw.tag_id, 'tag_id'),
    brandId: optionalUuid(raw.brand_id, 'brand_id'),
    metrics,
    from: parse(dateOnly, raw.from),
    to: parse(dateOnly, raw.to),
    granularity: raw.granularity ? parse(granularitySchema, raw.granularity) : 'day',
    compare: raw.compare === undefined ? undefined : parse(z.literal('previous_period'), raw.compare),
    only: raw.only === undefined ? undefined : parse(z.literal('needs_attention'), raw.only),
  };
}

function parseCompareQuery(raw: Record<string, unknown>) {
  const vs = raw.vs === undefined ? 'previous_period' : parse(z.literal('previous_period'), raw.vs);
  return {
    pageIds: parseUuidList(raw.page_ids, 'page_ids'),
    groupId: optionalUuid(raw.group_id, 'group_id'),
    brandId: optionalUuid(raw.brand_id, 'brand_id'),
    metric: parse(metricSchema, raw.metric),
    from: parse(dateOnly, raw.from),
    to: parse(dateOnly, raw.to),
    vs,
    compare: raw.compare === undefined ? undefined : parse(z.literal('previous_period'), raw.compare),
  };
}

function parseMetrics(raw: unknown): InsightMetric[] {
  const values = toStringList(raw);
  if (!values.length) return [...INSIGHT_METRICS];
  const parsed = values.map((value) => parse(metricSchema, value));
  return [...new Set(parsed)];
}

function parseUuidList(raw: unknown, field: string): string[] | undefined {
  const values = toStringList(raw)
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
  if (!values.length) return undefined;
  if (values.length > 200) throw validation(`${field} vượt giới hạn 200`);
  return [...new Set(values.map((value) => parse(uuid, value)))];
}

function toStringList(raw: unknown): string[] {
  if (typeof raw === 'string') return [raw];
  if (Array.isArray(raw)) return raw.filter((value): value is string => typeof value === 'string');
  return [];
}

function optionalUuid(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string') throw validation(`${field} không hợp lệ`);
  return parse(uuid, raw);
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION, 'Dữ liệu insights không hợp lệ', 422, {
      fields: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  return parsed.data;
}

function validation(message: string): AppError {
  return new AppError(ErrorCodes.VALIDATION, message, 422);
}
