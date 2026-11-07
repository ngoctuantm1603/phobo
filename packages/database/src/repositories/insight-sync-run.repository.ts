import type { InsightSyncRun, InsightSyncStatus } from '../generated/prisma/client.js';
import {
  TenantRepository,
  assertTenantRow,
  assertTenantRows,
  clampLimit,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';

export interface CreateInsightSyncRunInput {
  facebookPageId: string;
  rangeStart: Date;
  rangeEnd: Date;
  startedAt?: Date;
}

export interface FinishInsightSyncRunInput {
  status: Exclude<InsightSyncStatus, 'running'>;
  error?: string | null;
  finishedAt?: Date;
}

export interface InsightSyncRunListQuery extends CursorQuery {
  pageId?: string;
  status?: InsightSyncStatus;
}

export class InsightSyncRunRepository extends TenantRepository {
  async create(input: CreateInsightSyncRunInput): Promise<InsightSyncRun> {
    const rangeStart = dateOnly(input.rangeStart, 'rangeStart');
    const rangeEnd = dateOnly(input.rangeEnd, 'rangeEnd');
    if (rangeStart > rangeEnd) throw new RangeError('rangeStart must be <= rangeEnd');
    const row = await this.db.insightSyncRun.create({
      data: {
        organizationId: this.organizationId,
        facebookPageId: input.facebookPageId,
        rangeStart,
        rangeEnd,
        startedAt: input.startedAt ?? new Date(),
      },
    });
    return assertTenantRow(row, this.ctx, 'InsightSyncRun');
  }

  async finish(id: string, input: FinishInsightSyncRunInput): Promise<InsightSyncRun | null> {
    const updated = await this.db.insightSyncRun.updateMany({
      where: { id, status: 'running' },
      data: {
        status: input.status,
        error: input.error ?? null,
        finishedAt: input.finishedAt ?? new Date(),
      },
    });
    if (updated.count !== 1) return null;
    const row = await this.db.insightSyncRun.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'InsightSyncRun') : null;
  }

  async list(query: InsightSyncRunListQuery = {}): Promise<Page<InsightSyncRun>> {
    const limit = clampLimit(query.limit);
    const rows = await this.db.insightSyncRun.findMany({
      where: {
        ...(query.pageId ? { facebookPageId: query.pageId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    return toPage(assertTenantRows(rows, this.ctx, 'InsightSyncRun'), limit);
  }

  async lastOkForPage(pageId: string): Promise<InsightSyncRun | null> {
    const row = await this.db.insightSyncRun.findFirst({
      where: { facebookPageId: pageId, status: 'ok' },
      orderBy: [{ finishedAt: 'desc' }, { startedAt: 'desc' }, { id: 'desc' }],
    });
    return row ? assertTenantRow(row, this.ctx, 'InsightSyncRun') : null;
  }
}

function dateOnly(value: Date, name: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new RangeError(`${name} must be valid`);
  return new Date(value.toISOString().slice(0, 10) + 'T00:00:00.000Z');
}
