import {
  DomainEventSystemRepository,
  NotificationChannelSystemRepository,
  PublicationSystemRepository,
  withSystemTx,
} from '@phobo/database';
import { systemContext } from '@phobo/shared';
import type { Logger } from 'pino';
import { scheduleWeeklyReports, WEEKLY_REPORT_POLL_MS } from './weekly-report.js';

export const DAILY_REPORT_POLL_MS = 5 * 60_000;
const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';
const SYSTEM = systemContext('worker:daily-report-scheduler');

export interface DailyDigestMetrics {
  published: number;
  failed: number;
  needs_review: number;
  campaigns_completed: number;
  connections_needs_reconnect: number;
  jobs_failed: number;
}

export interface DailyReportCandidate {
  id: string;
  organizationId: string;
  dailyReportHour: number | null;
  organization: { timezone: string | null };
}

export interface DailyReportSchedulerDependencies {
  listCandidates(): Promise<DailyReportCandidate[]>;
  metrics(organizationId: string, since: Date, until: Date): Promise<DailyDigestMetrics>;
  claimAndAppend(
    candidate: DailyReportCandidate,
    localDate: string,
    metrics: DailyDigestMetrics,
    now: Date,
  ): Promise<boolean>;
}

const defaultDependencies: DailyReportSchedulerDependencies = {
  listCandidates() {
    return new NotificationChannelSystemRepository(SYSTEM).findDailyReportCandidates();
  },
  metrics(organizationId, since, until) {
    return new PublicationSystemRepository(SYSTEM).dailyDigestMetrics(organizationId, since, until);
  },
  claimAndAppend: claimAndAppendDailyDigest,
};

export async function claimAndAppendDailyDigest(
  candidate: DailyReportCandidate,
  localDate: string,
  metrics: DailyDigestMetrics,
  _now: Date,
): Promise<boolean> {
  return withSystemTx(SYSTEM, async (tx) => {
    const channels = new NotificationChannelSystemRepository(SYSTEM, tx);
    const claimed = await channels.claimDailyReport(candidate.id, candidate.organizationId, localDate);
    if (!claimed) return false;

    await new DomainEventSystemRepository(SYSTEM, tx).appendForOrganization(
      candidate.organizationId,
      {
        type: 'digest.daily',
        aggregateType: 'notification_channel',
        aggregateId: candidate.id,
        payload: {
          date: localDate,
          published: metrics.published,
          failed: metrics.failed,
          needs_review: metrics.needs_review,
          campaigns_completed: metrics.campaigns_completed,
          connections_needs_reconnect: metrics.connections_needs_reconnect,
          jobs_failed: metrics.jobs_failed,
        },
      },
      ['notify'],
    );
    return true;
  });
}

export async function scheduleDailyReports(
  logger: Logger,
  now = new Date(),
  dependencies: DailyReportSchedulerDependencies = defaultDependencies,
): Promise<number> {
  const candidates = await dependencies.listCandidates();
  let sent = 0;

  for (const candidate of candidates) {
    if (candidate.dailyReportHour == null) continue;
    const local = localClock(now, candidate.organization.timezone ?? DEFAULT_TIMEZONE);
    if (local.hour < candidate.dailyReportHour) continue;

    const metrics = await dependencies.metrics(
      candidate.organizationId,
      new Date(now.getTime() - 24 * 60 * 60_000),
      now,
    );
    if (await dependencies.claimAndAppend(candidate, local.date, metrics, now)) sent += 1;
  }

  if (sent > 0) logger.info({ count: sent }, 'daily notification reports queued');
  return sent;
}

export function startDailyReportScheduler(logger: Logger): () => void {
  const runDaily = () =>
    void scheduleDailyReports(logger).catch((error: unknown) =>
      logger.error(
        { errorClass: error instanceof Error ? error.name : typeof error },
        'daily notification report scheduler failed',
      ),
    );
  const runWeekly = () =>
    void scheduleWeeklyReports(logger).catch((error: unknown) =>
      logger.error(
        { errorClass: error instanceof Error ? error.name : typeof error },
        'weekly notification report scheduler failed',
      ),
    );
  runDaily();
  runWeekly();
  const dailyTimer = setInterval(runDaily, DAILY_REPORT_POLL_MS);
  const weeklyTimer = setInterval(runWeekly, WEEKLY_REPORT_POLL_MS);
  return () => {
    clearInterval(dailyTimer);
    clearInterval(weeklyTimer);
  };
}

function localClock(now: Date, timezone: string): { date: string; hour: number } {
  const format = (timeZone: string) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value ?? '';
    return {
      date: value('year') + '-' + value('month') + '-' + value('day'),
      hour: Number(value('hour')),
    };
  };
  try {
    return format(timezone);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return format(DEFAULT_TIMEZONE);
  }
}
