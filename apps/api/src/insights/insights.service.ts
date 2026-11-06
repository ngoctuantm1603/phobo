import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  FacebookPageRepository,
  BrandRepository,
  IdempotencyKeyRepository,
  InsightSyncRunRepository,
  JobOutboxRepository,
  PageGrantRepository,
  PageGroupRepository,
  PageMetricSnapshotRepository,
  withTenantTx,
  type FacebookPage,
} from '@phobo/database';
import { AppError, ErrorCodes, escapeSpreadsheetFormula, type TenantContext } from '@phobo/shared';
import ExcelJS from 'exceljs';
import type { FastifyRequest } from 'fastify';
import { AuditService } from '../audit/audit.service.js';
import type { RequestActor } from '../auth/auth.types.js';
import { getConfig } from '../config.js';

export const INSIGHT_METRICS = [
  'followers_count',
  'post_engagements',
  'media_views',
  'media_views_unique',
] as const;
export type InsightMetric = (typeof INSIGHT_METRICS)[number];
export type Granularity = 'day' | 'week' | 'month';

export interface InsightPageFilters {
  pageIds?: string[];
  groupId?: string;
  tagId?: string;
  brandId?: string;
}

export interface InsightPageQuery extends InsightPageFilters {
  metrics: InsightMetric[];
  from: string;
  to: string;
  granularity: Granularity;
  compare?: 'previous_period';
  only?: 'needs_attention';
}

export interface InsightCompareQuery extends InsightPageFilters {
  metric: InsightMetric;
  from: string;
  to: string;
  vs: 'previous_period';
  compare?: 'previous_period';
}

export interface InsightSummaryQuery {
  by: 'brand' | 'group';
  metric: InsightMetric;
  from: string;
  to: string;
  compare?: 'previous_period';
}

const FULL_PAGE_ACCESS = new Set(['owner', 'admin']);
const SYNC_ROLES = new Set(['owner', 'admin', 'manager']);
const SYNC_COOLDOWN_MS = 5 * 60_000;
const MAX_SYNC_DAYS = 90;
const MAX_EXPORT_PAGES = 50;
const MAX_EXPORT_DAYS = 366;
const SYNC_RATE_SCOPE = 'insights.sync.rate';

@Injectable()
export class InsightsService {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  async pages(ctx: TenantContext, actor: RequestActor, query: InsightPageQuery) {
    const range = parseRange(query.from, query.to);
    if (query.compare) assertMaxRange(range);
    const pages = await this.selectPages(ctx, actor, query, 'view');
    const repo = new PageMetricSnapshotRepository(ctx);
    const previous = previousPeriod(range);
    const [rows, lifetime, previousRows, anomalyRows] = await Promise.all([
      repo.series(
        pages.map((page) => page.id),
        query.metrics,
        range.from,
        range.to,
      ),
      repo.latestLifetime(pages.map((page) => page.id)),
      query.compare
        ? repo.series(
            pages.map((page) => page.id),
            query.metrics,
            previous.from,
            previous.to,
          )
        : Promise.resolve([]),
      repo.series(
        pages.map((page) => page.id),
        [...INSIGHT_METRICS],
        addUtcDays(range.to, -7),
        range.to,
      ),
    ]);
    const followers = new Map(
      lifetime
        .filter((row) => row.metric === 'followers_count')
        .map((row) => [row.facebookPageId, metricNumber(row.value)] as const),
    );
    const resultPages = pages.map((page) => ({
      pageId: page.id,
      name: page.name,
      followers: followers.get(page.id) ?? null,
      series: buildSeriesForPage(rows, page.id, query.metrics, query.granularity),
      totals: buildTotalsForPage(rows, page.id, query.metrics),
      ...(query.compare
        ? {
            previous: {
              totals: buildTotalsForPage(previousRows, page.id, query.metrics),
              series: buildSeriesForPage(previousRows, page.id, query.metrics, query.granularity),
            },
            delta_pct: Object.fromEntries(
              query.metrics.map((metric) => [
                metric,
                comparePercent(sumRows(rows, page.id, metric), sumRows(previousRows, page.id, metric)),
              ]),
            ),
          }
        : {}),
      anomaly: detectPageAnomaly(anomalyRows, page.id, range.to, getConfig().INSIGHTS_DROP_PCT),
      needs_attention: hasAnomaly(anomalyRows, page.id, range.to, getConfig().INSIGHTS_DROP_PCT),
    }));
    if (query.only === 'needs_attention') {
      return {
        pages: resultPages
          .filter((page) => page.needs_attention)
          .map(({ pageId, name, followers, anomaly, needs_attention }) => ({
            pageId,
            name,
            followers,
            anomaly,
            needs_attention,
          })),
      };
    }
    return { pages: resultPages };
  }

  async compare(ctx: TenantContext, actor: RequestActor, query: InsightCompareQuery) {
    const current = parseRange(query.from, query.to);
    assertMaxRange(current);
    const { from: previousFrom, to: previousTo } = previousPeriod(current);
    const pages = await this.selectPages(ctx, actor, query, 'view');
    const ids = pages.map((page) => page.id);
    const repo = new PageMetricSnapshotRepository(ctx);
    const [currentRows, previousRows] = await Promise.all([
      repo.series(ids, [query.metric], current.from, current.to),
      repo.series(ids, [query.metric], previousFrom, previousTo),
    ]);
    return {
      data: {
        metric: query.metric,
        from: query.from,
        to: query.to,
        previous: { from: dateKey(previousFrom), to: dateKey(previousTo) },
        rows: pages.map((page) => {
          const currentValue = sumRows(currentRows, page.id, query.metric);
          const previousValue = sumRows(previousRows, page.id, query.metric);
          return {
            pageId: page.id,
            name: page.name,
            current: currentValue,
            previous: previousValue,
            changePercent: comparePercent(currentValue, previousValue),
            delta_pct: comparePercent(currentValue, previousValue),
          };
        }),
      },
    };
  }

  async summary(ctx: TenantContext, actor: RequestActor, query: InsightSummaryQuery) {
    const range = parseRange(query.from, query.to);
    assertMaxRange(range);
    const previous = previousPeriod(range);
    const pages = await this.selectPages(ctx, actor, {}, 'view');
    const repo = new PageMetricSnapshotRepository(ctx);
    const ids = pages.map((page) => page.id);
    const [currentRows, previousRows, lifetime, categories] = await Promise.all([
      repo.series(ids, [query.metric], range.from, range.to),
      repo.series(ids, [query.metric], previous.from, previous.to),
      repo.latestLifetime(ids),
      query.by === 'brand' ? new BrandRepository(ctx).list() : new PageGroupRepository(ctx).list(),
    ]);
    const latestFollowers = new Map(
      lifetime
        .filter((row) => row.metric === 'followers_count')
        .map((row) => [row.facebookPageId, metricNumber(row.value)]),
    );
    const memberships =
      query.by === 'group'
        ? await Promise.all(
            categories.map((category) => new PageGroupRepository(ctx).memberPageIds(category.id)),
          )
        : [];
    return {
      data: categories.flatMap((category, index) => {
        const memberIds =
          query.by === 'brand'
            ? new Set(pages.filter((page) => page.brandId === category.id).map((page) => page.id))
            : new Set(memberships[index] ?? []);
        const members = pages.filter((page) => memberIds.has(page.id));
        if (!members.length) return [];
        const ranked = members.map((page) => ({
          page_id: page.id,
          name: page.name,
          delta_pct: comparePercent(
            sumRows(currentRows, page.id, query.metric),
            sumRows(previousRows, page.id, query.metric),
          ),
        }));
        const total = members.reduce(
          (sum, page) => sum + (sumRows(currentRows, page.id, query.metric) ?? 0),
          0,
        );
        const prior = members.reduce(
          (sum, page) => sum + (sumRows(previousRows, page.id, query.metric) ?? 0),
          0,
        );
        const comparable = ranked.filter(
          (row): row is typeof row & { delta_pct: number } => row.delta_pct !== null,
        );
        return [
          {
            id: category.id,
            name: category.name,
            page_count: members.length,
            total,
            followers: members.reduce((sum, page) => sum + (latestFollowers.get(page.id) ?? 0), 0),
            delta_pct: comparePercent(total, prior),
            top_up: comparable
              .filter((row) => row.delta_pct > 0)
              .sort((a, b) => b.delta_pct - a.delta_pct)
              .slice(0, 3),
            top_down: comparable
              .filter((row) => row.delta_pct < 0)
              .sort((a, b) => a.delta_pct - b.delta_pct)
              .slice(0, 3),
          },
        ];
      }),
    };
  }

  async exportXlsx(
    ctx: TenantContext,
    actor: RequestActor,
    query: InsightPageQuery,
    req?: FastifyRequest,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const range = parseRange(query.from, query.to);
    const days = inclusiveDays(range.from, range.to);
    const pages = await this.selectPages(ctx, actor, query, 'export');
    if (pages.length > MAX_EXPORT_PAGES || days > MAX_EXPORT_DAYS) {
      throw new AppError(ErrorCodes.VALIDATION, 'Export vượt giới hạn 50 Page × 366 ngày', 413, {
        pages: pages.length,
        days,
      });
    }

    const repo = new PageMetricSnapshotRepository(ctx);
    const [rows, lifetime] = await Promise.all([
      repo.series(
        pages.map((page) => page.id),
        query.metrics,
        range.from,
        range.to,
      ),
      repo.latestLifetime(pages.map((page) => page.id)),
    ]);
    const followers = new Map(
      lifetime
        .filter((row) => row.metric === 'followers_count')
        .map((row) => [row.facebookPageId, metricNumber(row.value)] as const),
    );
    const pageNames = new Map(pages.map((page) => [page.id, page.name] as const));

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'TDH Pho Bo Manager';
    workbook.created = new Date();
    const pageSheet = workbook.addWorksheet('Pages');
    pageSheet.addRow(['Page ID', 'Name', 'Followers', ...query.metrics]);
    for (const page of pages) {
      const totals = buildTotalsForPage(rows, page.id, query.metrics);
      pageSheet.addRow([
        escapeSpreadsheetFormula(page.id),
        escapeSpreadsheetFormula(page.name),
        followers.get(page.id) ?? null,
        ...query.metrics.map((metric) => totals[metric] ?? 0),
      ]);
    }
    pageSheet.views = [{ state: 'frozen', ySplit: 1 }];

    const dailySheet = workbook.addWorksheet('Daily');
    dailySheet.addRow(['Date', 'Page ID', 'Page Name', 'Metric', 'Value']);
    for (const row of rows) {
      dailySheet.addRow([
        dateKey(row.metricDate),
        escapeSpreadsheetFormula(row.facebookPageId),
        escapeSpreadsheetFormula(pageNames.get(row.facebookPageId) ?? ''),
        escapeSpreadsheetFormula(row.metric),
        metricNumber(row.value),
      ]);
    }
    dailySheet.views = [{ state: 'frozen', ySplit: 1 }];

    const bytes = await workbook.xlsx.writeBuffer();
    await this.audit.record(
      ctx,
      'insights.export',
      {
        payload: {
          pageIds: pages.map((page) => page.id),
          from: query.from,
          to: query.to,
          rows: rows.length,
        },
      },
      req,
    );
    return {
      buffer: Buffer.from(bytes),
      filename: `insights-${ctx.organizationId}-${query.from}-${query.to}.xlsx`,
    };
  }

  async sync(
    ctx: TenantContext,
    actor: RequestActor,
    input: { page_ids?: string[]; since?: string; until?: string },
    req?: FastifyRequest,
  ) {
    if (!SYNC_ROLES.has(actor.role)) throw forbidden('insights.view');
    const until = input.until ? parseDate(input.until) : utcToday();
    const since = input.since ? parseDate(input.since) : addUtcDays(until, -6);
    if (since > until) throw validation('since phải nhỏ hơn hoặc bằng until');
    if (inclusiveDays(since, until) > MAX_SYNC_DAYS) {
      throw validation('Khoảng sync tối đa 90 ngày');
    }
    const pages = await this.selectSyncPages(ctx, actor, input.page_ids);
    if (pages.length > 50) {
      throw new AppError(
        ErrorCodes.VALIDATION,
        'Sync thủ công tối đa 50 Page/lần; dùng cron hằng ngày cho nhiều Page',
        422,
        { maxPages: 50, suggestion: 'insights_sync cron' },
      );
    }
    const now = new Date();
    const generation = Math.floor(now.getTime() / 60_000);
    const runIds = await withTenantTx(ctx, async (tx) => {
      const runs = new InsightSyncRunRepository(ctx, tx);
      const outbox = new JobOutboxRepository(ctx, tx);
      const rateKeys = new IdempotencyKeyRepository(ctx, tx);
      const createdIds: string[] = [];
      const orderedPages = [...pages].sort((a, b) => a.id.localeCompare(b.id));
      for (const page of orderedPages) {
        const reservation = await rateKeys.reserve({
          scope: SYNC_RATE_SCOPE,
          key: page.id,
          requestHash: syncRateHash(page.id),
          now,
          expiresAt: new Date(now.getTime() + SYNC_COOLDOWN_MS),
        });
        if (!reservation.created) {
          throw new AppError(
            'SYNC_TOO_SOON' as never,
            'Page vừa được yêu cầu sync trong 5 phút gần đây',
            409,
            {
              pageId: page.id,
              retryAt: reservation.record.expiresAt.toISOString(),
            },
          );
        }
      }
      for (const page of orderedPages) {
        const run = await runs.create({
          facebookPageId: page.id,
          rangeStart: since,
          rangeEnd: until,
          startedAt: now,
        });
        await outbox.enqueue({
          kind: 'insights_sync',
          aggregateId: page.id,
          generation,
          payload: {
            pageId: page.id,
            since: dateKey(since),
            until: dateKey(until),
            runId: run.id,
          },
        });
        createdIds.push(run.id);
      }
      await this.audit.record(
        ctx,
        'insights.sync_requested',
        {
          payload: {
            pageIds: pages.map((page) => page.id),
            since: dateKey(since),
            until: dateKey(until),
          },
        },
        req,
        tx,
      );
      return createdIds;
    });
    return { runIds };
  }

  async syncRuns(
    ctx: TenantContext,
    actor: RequestActor,
    pageId: string,
    query: { cursor?: string; limit?: number },
  ) {
    const page = await new FacebookPageRepository(ctx).findById(pageId);
    if (!page) throw notFound();
    await this.assertPagePermission(ctx, actor, pageId, 'view');
    const result = await new InsightSyncRunRepository(ctx).list({ pageId, ...query });
    return {
      data: result.data.map((row) => ({
        id: row.id,
        pageId: row.facebookPageId,
        rangeStart: dateKey(row.rangeStart),
        rangeEnd: dateKey(row.rangeEnd),
        status: row.status,
        error: row.error,
        startedAt: row.startedAt.toISOString(),
        finishedAt: row.finishedAt?.toISOString() ?? null,
      })),
      next_cursor: result.nextCursor,
    };
  }

  private async selectPages(
    ctx: TenantContext,
    actor: RequestActor,
    filters: InsightPageFilters,
    permission: 'view' | 'export',
  ): Promise<FacebookPage[]> {
    const rows = await new FacebookPageRepository(ctx).exportRows({
      ids: filters.pageIds,
      groupId: filters.groupId,
      tagId: filters.tagId,
      brandId: filters.brandId,
    });
    if (FULL_PAGE_ACCESS.has(actor.role)) return rows;
    actor.pageGrants ??= await new PageGrantRepository(ctx).mapForUser(actor.userId);
    const required = permission === 'export' ? 'analytics' : 'view';
    return rows.filter((page) => actor.pageGrants?.get(page.id)?.has(required));
  }

  private async selectSyncPages(
    ctx: TenantContext,
    actor: RequestActor,
    requestedIds?: string[],
  ): Promise<FacebookPage[]> {
    const unique = requestedIds ? [...new Set(requestedIds)] : undefined;
    const rows = await new FacebookPageRepository(ctx).exportRows({ ids: unique, status: 'active' });
    if (unique && rows.length !== unique.length) throw notFound();
    if (FULL_PAGE_ACCESS.has(actor.role)) return rows;
    actor.pageGrants ??= await new PageGrantRepository(ctx).mapForUser(actor.userId);
    if (unique) {
      for (const page of rows) {
        if (!actor.pageGrants?.get(page.id)?.has('view')) throw forbidden('insights.view');
      }
      return rows;
    }
    return rows.filter((page) => actor.pageGrants?.get(page.id)?.has('view'));
  }

  private async assertPagePermission(
    ctx: TenantContext,
    actor: RequestActor,
    pageId: string,
    permission: 'view' | 'analytics',
  ): Promise<void> {
    if (FULL_PAGE_ACCESS.has(actor.role)) return;
    actor.pageGrants ??= await new PageGrantRepository(ctx).mapForUser(actor.userId);
    if (!actor.pageGrants.get(pageId)?.has(permission)) {
      throw forbidden(permission === 'view' ? 'insights.view' : 'insights.export');
    }
  }
}

export function comparePercent(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export function previousPeriod(range: { from: Date; to: Date }) {
  const to = addUtcDays(range.from, -1);
  return { from: addUtcDays(to, 1 - inclusiveDays(range.from, range.to)), to };
}

function assertMaxRange(range: { from: Date; to: Date }) {
  if (inclusiveDays(range.from, range.to) > 90) throw validation('Khoảng báo cáo tối đa 90 ngày');
}

type MetricRows = Awaited<ReturnType<PageMetricSnapshotRepository['series']>>;

export function detectPageAnomaly(rows: MetricRows, pageId: string, to: Date, threshold = 30) {
  const day = dateKey(to);
  const drops: Array<{ metric: InsightMetric; drop_pct: number }> = [];
  for (const metric of INSIGHT_METRICS.filter((item) => item !== 'followers_count')) {
    const samples = rows.filter((row) => row.facebookPageId === pageId && row.metric === metric);
    const latest = samples.find((row) => dateKey(row.metricDate) === day);
    const baseline = samples.filter(
      (row) => dateKey(row.metricDate) < day && row.metricDate >= addUtcDays(to, -7),
    );
    if (!latest || baseline.length < 5) continue;
    const average = baseline.reduce((sum, row) => sum + metricNumber(row.value), 0) / baseline.length;
    if (average <= 0) continue;
    const drop = ((average - metricNumber(latest.value)) / average) * 100;
    if (drop >= threshold) drops.push({ metric, drop_pct: drop });
  }
  const followers = rows
    .filter(
      (row) => row.facebookPageId === pageId && row.metric === 'followers_count' && row.metricDate <= to,
    )
    .sort((a, b) => b.metricDate.getTime() - a.metricDate.getTime());
  const followersDecrease =
    followers.length >= 2 &&
    dateKey(followers[0]!.metricDate) === day &&
    metricNumber(followers[0]!.value) < metricNumber(followers[1]!.value);
  const strongest = drops.sort((a, b) => b.drop_pct - a.drop_pct)[0];
  return {
    drop: drops.length > 0,
    followers_decrease: followersDecrease,
    metric: strongest?.metric ?? null,
    drop_pct: strongest?.drop_pct ?? null,
  };
}

function hasAnomaly(rows: MetricRows, pageId: string, to: Date, threshold: number): boolean {
  const anomaly = detectPageAnomaly(rows, pageId, to, threshold);
  return anomaly.drop || anomaly.followers_decrease;
}

function buildSeriesForPage(
  rows: Awaited<ReturnType<PageMetricSnapshotRepository['series']>>,
  pageId: string,
  metrics: InsightMetric[],
  granularity: Granularity,
): Partial<Record<InsightMetric, Array<{ date: string; value: number }>>> {
  const result: Partial<Record<InsightMetric, Array<{ date: string; value: number }>>> = {};
  const buckets = new Map<string, number>();
  for (const row of rows) {
    if (row.facebookPageId !== pageId || !metrics.includes(row.metric as InsightMetric)) continue;
    const metric = row.metric as InsightMetric;
    const date = bucketDate(row.metricDate, granularity);
    const key = metric + ':' + date;
    buckets.set(key, (buckets.get(key) ?? 0) + metricNumber(row.value));
  }
  for (const metric of metrics) {
    result[metric] = [...buckets.entries()]
      .filter(([key]) => key.startsWith(metric + ':'))
      .map(([key, value]) => ({ date: key.slice(metric.length + 1), value }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }
  return result;
}

function buildTotalsForPage(
  rows: Awaited<ReturnType<PageMetricSnapshotRepository['series']>>,
  pageId: string,
  metrics: InsightMetric[],
): Record<InsightMetric, number> {
  return Object.fromEntries(metrics.map((metric) => [metric, sumRows(rows, pageId, metric) ?? 0])) as Record<
    InsightMetric,
    number
  >;
}

function sumRows(
  rows: Awaited<ReturnType<PageMetricSnapshotRepository['series']>>,
  pageId: string,
  metric: InsightMetric,
): number | null {
  const matches = rows.filter((row) => row.facebookPageId === pageId && row.metric === metric);
  if (!matches.length) return null;
  return matches.reduce((sum, row) => sum + metricNumber(row.value), 0);
}

function bucketDate(value: Date, granularity: Granularity): string {
  const date = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  if (granularity === 'month') {
    date.setUTCDate(1);
    return dateKey(date);
  }
  if (granularity === 'week') {
    const weekday = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() - (weekday - 1));
  }
  return dateKey(date);
}

function parseRange(fromRaw: string, toRaw: string): { from: Date; to: Date } {
  const from = parseDate(fromRaw);
  const to = parseDate(toRaw);
  if (from > to) throw validation('from phải nhỏ hơn hoặc bằng to');
  return { from, to };
}

function parseDate(value: string): Date {
  const date = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime())) throw validation('Ngày không hợp lệ');
  return date;
}

function utcToday(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function addUtcDays(value: Date, days: number): Date {
  return new Date(value.getTime() + days * 86_400_000);
}

function inclusiveDays(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / 86_400_000) + 1;
}

function dateKey(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function metricNumber(value: bigint): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new AppError(ErrorCodes.INTERNAL, 'Metric vượt giới hạn số an toàn', 500);
  }
  return number;
}

function syncRateHash(pageId: string): string {
  return createHash('sha256').update(`manual-insights-sync:${pageId}`, 'utf8').digest('hex');
}

function forbidden(action: 'insights.view' | 'insights.export'): AppError {
  return new AppError(ErrorCodes.FORBIDDEN, 'Không có quyền truy cập insights', 403, { action });
}

function notFound(): AppError {
  return new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy Page', 404);
}

function validation(message: string): AppError {
  return new AppError(ErrorCodes.VALIDATION, message, 422);
}
