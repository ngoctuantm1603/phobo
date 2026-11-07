import type { InsightMetric, InsightPeriod, PageMetricSnapshot } from '@prisma/client';
import type { TenantContext } from '@phobo/shared';
import { SystemRepository, TenantRepository, assertTenantRows } from './base.js';

export interface UpsertPageMetricSnapshotInput {
  facebookPageId: string;
  metric: InsightMetric;
  period: InsightPeriod;
  metricDate: Date;
  value: bigint | number | string;
  fetchedAt?: Date;
}

export interface SystemUpsertPageMetricSnapshotInput extends UpsertPageMetricSnapshotInput {
  organizationId: string;
}

export class PageMetricSnapshotRepository extends TenantRepository {
  async upsertMany(rows: UpsertPageMetricSnapshotInput[]): Promise<PageMetricSnapshot[]> {
    const result: PageMetricSnapshot[] = [];
    for (const input of dedupeRows(rows)) {
      const metricDate = dateOnly(input.metricDate, 'metricDate');
      const row = await this.db.pageMetricSnapshot.upsert({
        where: {
          facebookPageId_metric_period_metricDate: {
            facebookPageId: input.facebookPageId,
            metric: input.metric,
            period: input.period,
            metricDate,
          },
        },
        create: {
          organizationId: this.organizationId,
          facebookPageId: input.facebookPageId,
          metric: input.metric,
          period: input.period,
          metricDate,
          value: toBigInt(input.value),
          fetchedAt: input.fetchedAt ?? new Date(),
        },
        update: {
          value: toBigInt(input.value),
          fetchedAt: input.fetchedAt ?? new Date(),
        },
      });
      result.push(row);
    }
    return assertTenantRows(result, this.ctx, 'PageMetricSnapshot');
  }

  async series(
    pageIds: string[],
    metrics: InsightMetric[],
    from: Date,
    to: Date,
  ): Promise<PageMetricSnapshot[]> {
    if (!pageIds.length || !metrics.length) return [];
    const rows = await this.db.pageMetricSnapshot.findMany({
      where: {
        facebookPageId: { in: [...new Set(pageIds)] },
        metric: { in: [...new Set(metrics)] },
        period: 'day',
        metricDate: { gte: dateOnly(from, 'from'), lte: dateOnly(to, 'to') },
      },
      orderBy: [{ metricDate: 'asc' }, { facebookPageId: 'asc' }, { metric: 'asc' }],
    });
    return assertTenantRows(rows, this.ctx, 'PageMetricSnapshot');
  }

  async latestLifetime(pageIds: string[]): Promise<PageMetricSnapshot[]> {
    if (!pageIds.length) return [];
    const rows = await this.db.pageMetricSnapshot.findMany({
      where: { facebookPageId: { in: [...new Set(pageIds)] }, period: 'lifetime' },
      orderBy: [
        { facebookPageId: 'asc' },
        { metric: 'asc' },
        { metricDate: 'desc' },
        { fetchedAt: 'desc' },
        { id: 'desc' },
      ],
    });
    const latest = new Map<string, PageMetricSnapshot>();
    for (const row of rows) {
      const key = row.facebookPageId + ':' + row.metric;
      if (!latest.has(key)) latest.set(key, row);
    }
    return assertTenantRows([...latest.values()], this.ctx, 'PageMetricSnapshot');
  }

  async followersAtDates(
    facebookPageId: string,
    cutoffs: Date[],
  ): Promise<Array<{ cutoff: Date; snapshot: { value: bigint; metricDate: Date } | null }>> {
    if (!cutoffs.length) return [];
    const normalized = cutoffs.map((cutoff) => dateOnly(cutoff, 'cutoff'));
    const latestCutoff = new Date(Math.max(...normalized.map((cutoff) => cutoff.getTime())));
    const rows = await this.db.pageMetricSnapshot.findMany({
      where: {
        facebookPageId,
        metric: 'followers_count',
        period: 'lifetime',
        metricDate: { lte: latestCutoff },
      },
      orderBy: [{ metricDate: 'desc' }, { fetchedAt: 'desc' }, { id: 'desc' }],
    });
    const safeRows = assertTenantRows(rows, this.ctx, 'PageMetricSnapshot');
    return normalized.map((cutoff) => {
      const row = safeRows.find((candidate) => candidate.metricDate <= cutoff);
      return {
        cutoff,
        snapshot: row ? { value: row.value, metricDate: row.metricDate } : null,
      };
    });
  }

  static async latestLifetimeAt(
    ctx: TenantContext,
    pageIds: string[],
    cutoff: Date,
  ): Promise<Array<{ facebookPageId: string; value: bigint }>> {
    if (!pageIds.length) return [];
    const repo = new PageMetricSnapshotRepository(ctx);
    const rows = await repo.db.pageMetricSnapshot.findMany({
      where: {
        facebookPageId: { in: [...new Set(pageIds)] },
        metric: 'followers_count',
        period: 'lifetime',
        metricDate: { lte: dateOnly(cutoff, 'cutoff') },
      },
      select: {
        id: true,
        organizationId: true,
        facebookPageId: true,
        value: true,
        metricDate: true,
        fetchedAt: true,
      },
      orderBy: [{ facebookPageId: 'asc' }, { metricDate: 'desc' }, { fetchedAt: 'desc' }, { id: 'desc' }],
    });
    const latest = new Map<string, { facebookPageId: string; value: bigint }>();
    for (const row of assertTenantRows(rows, ctx, 'PageMetricSnapshot')) {
      if (!latest.has(row.facebookPageId)) {
        latest.set(row.facebookPageId, { facebookPageId: row.facebookPageId, value: row.value });
      }
    }
    return [...latest.values()];
  }
}

export class PageMetricSnapshotSystemRepository extends SystemRepository {
  async findOne(input: {
    facebookPageId: string;
    metric: InsightMetric;
    period: InsightPeriod;
    metricDate: Date;
  }): Promise<PageMetricSnapshot | null> {
    return this.db.pageMetricSnapshot.findUnique({
      where: {
        facebookPageId_metric_period_metricDate: {
          facebookPageId: input.facebookPageId,
          metric: input.metric,
          period: input.period,
          metricDate: dateOnly(input.metricDate, 'metricDate'),
        },
      },
    });
  }

  async upsertMany(rows: SystemUpsertPageMetricSnapshotInput[]): Promise<PageMetricSnapshot[]> {
    const result: PageMetricSnapshot[] = [];
    for (const input of dedupeSystemRows(rows)) {
      const metricDate = dateOnly(input.metricDate, 'metricDate');
      result.push(
        await this.db.pageMetricSnapshot.upsert({
          where: {
            facebookPageId_metric_period_metricDate: {
              facebookPageId: input.facebookPageId,
              metric: input.metric,
              period: input.period,
              metricDate,
            },
          },
          create: {
            organizationId: input.organizationId,
            facebookPageId: input.facebookPageId,
            metric: input.metric,
            period: input.period,
            metricDate,
            value: toBigInt(input.value),
            fetchedAt: input.fetchedAt ?? new Date(),
          },
          update: {
            organizationId: input.organizationId,
            value: toBigInt(input.value),
            fetchedAt: input.fetchedAt ?? new Date(),
          },
        }),
      );
    }
    return result;
  }
}

function dedupeRows<T extends UpsertPageMetricSnapshotInput>(rows: T[]): T[] {
  const deduped = new Map<string, T>();
  for (const row of rows) {
    deduped.set(snapshotKey(row), row);
  }
  return [...deduped.values()];
}

function dedupeSystemRows<T extends SystemUpsertPageMetricSnapshotInput>(rows: T[]): T[] {
  const deduped = new Map<string, T>();
  for (const row of rows) {
    deduped.set(row.organizationId + ':' + snapshotKey(row), row);
  }
  return [...deduped.values()];
}

function snapshotKey(row: UpsertPageMetricSnapshotInput): string {
  return [row.facebookPageId, row.metric, row.period, dateKey(row.metricDate)].join(':');
}

function dateKey(value: Date): string {
  return dateOnly(value, 'metricDate').toISOString().slice(0, 10);
}

function dateOnly(value: Date, name: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new RangeError(`${name} must be valid`);
  const iso = value.toISOString().slice(0, 10);
  return new Date(iso + 'T00:00:00.000Z');
}

function toBigInt(value: bigint | number | string): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new RangeError('metric value number must be a safe integer');
    return BigInt(value);
  }
  if (!/^-?\d+$/.test(value)) throw new RangeError('metric value string must be an integer');
  return BigInt(value);
}
