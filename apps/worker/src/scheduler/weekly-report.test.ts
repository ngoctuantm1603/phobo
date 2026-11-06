import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  previousIsoWeek,
  scheduleWeeklyReports,
  type WeeklyDigestMetrics,
  type WeeklyReportCandidate,
  type WeeklyReportSchedulerDependencies,
} from './weekly-report.js';

const candidate: WeeklyReportCandidate = {
  id: '33333333-3333-7333-8333-333333333333',
  organizationId: '22222222-2222-7222-8222-222222222222',
  dailyReportHour: 8,
  organization: { timezone: 'Asia/Ho_Chi_Minh' },
};

const metrics: WeeklyDigestMetrics = {
  total_followers: 1500,
  followers_delta_pct: 5,
  top_up: [{ page_id: 'p1', name: 'Page A', delta_pct: 20 }],
  top_down: [{ page_id: 'p2', name: 'Page B', delta_pct: -10 }],
  publications_published: 8,
  publications_failed: 2,
  pages_needs_reconnect: 1,
};

function logger(): Logger {
  return { info: vi.fn(), error: vi.fn() } as unknown as Logger;
}

function deps(claim = vi.fn(async () => true)): WeeklyReportSchedulerDependencies {
  return {
    listCandidates: vi.fn(async () => [candidate]),
    metrics: vi.fn(async () => metrics),
    claimAndAppend: claim,
  };
}

describe('weekly report scheduler', () => {
  it('chỉ gửi thứ Hai sau daily_report_hour theo timezone org và báo cáo tuần ISO vừa kết thúc', async () => {
    const dependencies = deps();
    const now = new Date('2026-11-09T02:30:00.000Z'); // Monday 09:30 Asia/Ho_Chi_Minh
    await expect(scheduleWeeklyReports(logger(), now, dependencies)).resolves.toBe(1);
    const period = previousIsoWeek('2026-11-09', 'Asia/Ho_Chi_Minh');
    expect(period).toMatchObject({
      isoWeek: '2026-W45',
      startLocalDate: '2026-11-02',
      endLocalDate: '2026-11-08',
    });
    expect(dependencies.metrics).toHaveBeenCalledWith(candidate, period);
    expect(dependencies.claimAndAppend).toHaveBeenCalledWith(candidate, period, metrics);
  });

  it('không gửi trước giờ hoặc ngày khác', async () => {
    const early = deps();
    await expect(scheduleWeeklyReports(logger(), new Date('2026-11-09T00:30:00.000Z'), early)).resolves.toBe(
      0,
    );
    expect(early.metrics).not.toHaveBeenCalled();
    const tuesday = deps();
    await expect(
      scheduleWeeklyReports(logger(), new Date('2026-11-10T02:30:00.000Z'), tuesday),
    ).resolves.toBe(0);
    expect(tuesday.metrics).not.toHaveBeenCalled();
  });

  it('hai tick cùng ISO week chỉ đếm lần claim thắng', async () => {
    let claimed = false;
    const claim = vi.fn(async () => {
      if (claimed) return false;
      claimed = true;
      return true;
    });
    const dependencies = deps(claim);
    const now = new Date('2026-11-09T02:30:00.000Z');
    await expect(scheduleWeeklyReports(logger(), now, dependencies)).resolves.toBe(1);
    await expect(scheduleWeeklyReports(logger(), now, dependencies)).resolves.toBe(0);
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it('timezone sai fallback Asia/Ho_Chi_Minh', async () => {
    const row = { ...candidate, organization: { timezone: 'Invalid/Timezone' } };
    const dependencies: WeeklyReportSchedulerDependencies = {
      ...deps(),
      listCandidates: vi.fn(async () => [row]),
    };
    await expect(
      scheduleWeeklyReports(logger(), new Date('2026-11-09T02:30:00.000Z'), dependencies),
    ).resolves.toBe(1);
  });
});
