import { createHash } from 'node:crypto';
import {
  DomainEventSystemRepository,
  FacebookPageRepository,
  MetaConnectionRepository,
  NotificationChannelSystemRepository,
  PageMetricSnapshotRepository,
  PublicationSystemRepository,
} from '@phobo/database';
import { systemContext, tenantContext, type TenantContext } from '@phobo/shared';
import type { Logger } from 'pino';

export const WEEKLY_REPORT_POLL_MS = 5 * 60_000;
const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';
const SYSTEM = systemContext('worker:weekly-report-scheduler');

export type WeeklyPageDelta = {
  page_id: string;
  name: string;
  delta_pct: number;
};

export interface WeeklyDigestMetrics {
  total_followers: number;
  followers_delta_pct: number | null;
  top_up: WeeklyPageDelta[];
  top_down: WeeklyPageDelta[];
  publications_published: number;
  publications_failed: number;
  pages_needs_reconnect: number;
}

export interface WeeklyReportCandidate {
  id: string;
  organizationId: string;
  dailyReportHour: number | null;
  organization: { timezone: string | null };
}

export interface WeeklyReportPeriod {
  isoWeek: string;
  startLocalDate: string;
  endLocalDate: string;
  start: Date;
  end: Date;
}

export interface WeeklyReportSchedulerDependencies {
  listCandidates(): Promise<WeeklyReportCandidate[]>;
  metrics(candidate: WeeklyReportCandidate, period: WeeklyReportPeriod): Promise<WeeklyDigestMetrics>;
  claimAndAppend(
    candidate: WeeklyReportCandidate,
    period: WeeklyReportPeriod,
    metrics: WeeklyDigestMetrics,
  ): Promise<boolean>;
}

const defaultDependencies: WeeklyReportSchedulerDependencies = {
  listCandidates() {
    return new NotificationChannelSystemRepository(SYSTEM).findDailyReportCandidates();
  },
  metrics: loadWeeklyDigestMetrics,
  claimAndAppend: claimAndAppendWeeklyDigest,
};

export async function scheduleWeeklyReports(
  logger: Logger,
  now = new Date(),
  dependencies: WeeklyReportSchedulerDependencies = defaultDependencies,
): Promise<number> {
  const candidates = await dependencies.listCandidates();
  let sent = 0;

  for (const candidate of candidates) {
    if (candidate.dailyReportHour == null) continue;
    const timezone = validTimezone(candidate.organization.timezone ?? DEFAULT_TIMEZONE);
    const local = localClock(now, timezone);
    if (local.weekday !== 1 || local.hour < candidate.dailyReportHour) continue;
    const period = previousIsoWeek(local.date, timezone);
    const metrics = await dependencies.metrics(candidate, period);
    if (await dependencies.claimAndAppend(candidate, period, metrics)) sent += 1;
  }

  if (sent > 0) logger.info({ count: sent }, 'weekly notification reports queued');
  return sent;
}

export async function claimAndAppendWeeklyDigest(
  candidate: WeeklyReportCandidate,
  period: WeeklyReportPeriod,
  metrics: WeeklyDigestMetrics,
): Promise<boolean> {
  const aggregateId = period.isoWeek;
  const input = {
    type: 'digest.weekly',
    aggregateType: 'organization',
    aggregateId,
    payload: {
      iso_week: period.isoWeek,
      from: period.startLocalDate,
      to: period.endLocalDate,
      total_followers: metrics.total_followers,
      followers_delta_pct: metrics.followers_delta_pct,
      top_up: metrics.top_up,
      top_down: metrics.top_down,
      publications_published: metrics.publications_published,
      publications_failed: metrics.publications_failed,
      pages_needs_reconnect: metrics.pages_needs_reconnect,
    },
  } as const;
  const events = new DomainEventSystemRepository(SYSTEM);
  const id = deterministicEventId(candidate.organizationId, input.type, input.aggregateType, aggregateId);
  if (await events.findEvent(id)) return false;
  try {
    await events.appendIdempotentForOrganization(candidate.organizationId, input, ['notify']);
    return true;
  } catch (error) {
    if (isUniqueConflict(error)) return false;
    throw error;
  }
}

export async function loadWeeklyDigestMetrics(
  candidate: WeeklyReportCandidate,
  period: WeeklyReportPeriod,
): Promise<WeeklyDigestMetrics> {
  const organizationId = candidate.organizationId;
  const tenant = tenantContext(organizationId, null);
  const pages = await new FacebookPageRepository(tenant).exportRows();
  const pageIds = pages.map((page) => page.id);
  const currentCutoff = new Date(period.endLocalDate + 'T00:00:00.000Z');
  const previousCutoff = new Date(addDays(period.startLocalDate, -1) + 'T00:00:00.000Z');
  const metrics = new WeeklyPageMetricRepository(tenant);
  const [currentRows, previousRows, publications, reconnectConnections] = await Promise.all([
    metrics.latestLifetimeAt(pageIds, currentCutoff),
    metrics.latestLifetimeAt(pageIds, previousCutoff),
    new PublicationSystemRepository(SYSTEM).dailyDigestCounts(organizationId, period.start, period.end),
    new MetaConnectionRepository(tenant).listNewest(),
  ]);

  const current = latestFollowers(currentRows);
  const previous = latestFollowers(previousRows);
  const ranked = pages.flatMap((page) => {
    const currentValue = current.get(page.id);
    const previousValue = previous.get(page.id);
    const delta = comparePercent(currentValue, previousValue);
    return delta == null ? [] : [{ page_id: page.id, name: page.name, delta_pct: delta }];
  });
  const totalFollowers = sum(current.values());
  const previousFollowers = sum(previous.values());
  const reconnectIds = new Set(
    reconnectConnections.filter((row) => row.status === 'needs_reconnect').map((row) => row.id),
  );

  return {
    total_followers: totalFollowers,
    followers_delta_pct: comparePercent(totalFollowers, previousFollowers),
    top_up: ranked
      .filter((row) => row.delta_pct > 0)
      .sort((a, b) => b.delta_pct - a.delta_pct)
      .slice(0, 3),
    top_down: ranked
      .filter((row) => row.delta_pct < 0)
      .sort((a, b) => a.delta_pct - b.delta_pct)
      .slice(0, 3),
    publications_published: publications.published,
    publications_failed: publications.failed,
    pages_needs_reconnect: pages.filter((page) => reconnectIds.has(page.metaConnectionId)).length,
  };
}

class WeeklyPageMetricRepository extends PageMetricSnapshotRepository {
  constructor(ctx: TenantContext) {
    super(ctx);
  }

  async latestLifetimeAt(
    pageIds: string[],
    cutoff: Date,
  ): Promise<Array<{ facebookPageId: string; value: bigint }>> {
    if (!pageIds.length) return [];
    const rows = await this.db.pageMetricSnapshot.findMany({
      where: {
        facebookPageId: { in: pageIds },
        metric: 'followers_count',
        period: 'lifetime',
        metricDate: { lte: cutoff },
      },
      select: { id: true, facebookPageId: true, value: true, metricDate: true, fetchedAt: true },
      orderBy: [{ facebookPageId: 'asc' }, { metricDate: 'desc' }, { fetchedAt: 'desc' }, { id: 'desc' }],
    });
    const latest = new Map<string, { facebookPageId: string; value: bigint }>();
    for (const row of rows) {
      if (!latest.has(row.facebookPageId)) {
        latest.set(row.facebookPageId, { facebookPageId: row.facebookPageId, value: row.value });
      }
    }
    return [...latest.values()];
  }
}

export function previousIsoWeek(mondayLocalDate: string, timezone = DEFAULT_TIMEZONE): WeeklyReportPeriod {
  const startLocalDate = addDays(mondayLocalDate, -7);
  const endLocalDate = addDays(mondayLocalDate, -1);
  return {
    isoWeek: isoWeekKey(endLocalDate),
    startLocalDate,
    endLocalDate,
    start: zonedMidnight(startLocalDate, timezone),
    end: zonedMidnight(mondayLocalDate, timezone),
  };
}

function localClock(now: Date, timezone: string): { date: string; hour: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  const weekdays: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return {
    date: value('year') + '-' + value('month') + '-' + value('day'),
    hour: Number(value('hour')),
    weekday: weekdays[value('weekday')] ?? 0,
  };
}

function validTimezone(timezone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date(0));
    return timezone;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return DEFAULT_TIMEZONE;
  }
}

function zonedMidnight(localDate: string, timezone: string): Date {
  const [year, month, day] = localDate.split('-').map(Number);
  const target = Date.UTC(year!, month! - 1, day!, 0, 0, 0);
  let guess = target;
  for (let iteration = 0; iteration < 2; iteration += 1) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(guess));
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value ?? 0);
    const represented = Date.UTC(
      value('year'),
      value('month') - 1,
      value('day'),
      value('hour'),
      value('minute'),
      value('second'),
    );
    guess -= represented - target;
  }
  return new Date(guess);
}

function addDays(date: string, days: number): string {
  const value = new Date(date + 'T00:00:00.000Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function isoWeekKey(date: string): string {
  const value = new Date(date + 'T00:00:00.000Z');
  const day = value.getUTCDay() || 7;
  value.setUTCDate(value.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(value.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((value.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return value.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
}

function latestFollowers(rows: Array<{ facebookPageId: string; value: bigint }>): Map<string, number> {
  const result = new Map<string, number>();
  for (const row of rows)
    if (!result.has(row.facebookPageId)) result.set(row.facebookPageId, Number(row.value));
  return result;
}

function comparePercent(current: number | undefined, previous: number | undefined): number | null {
  if (current == null || previous == null || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

function sum(values: Iterable<number>): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function deterministicEventId(
  organizationId: string,
  type: string,
  aggregateType: string,
  aggregateId: string,
): string {
  const hash = createHash('sha256')
    .update(`${organizationId}\0${type}\0${aggregateType}\0${aggregateId}`)
    .digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function isUniqueConflict(error: unknown): boolean {
  return (
    !!error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'P2002'
  );
}
