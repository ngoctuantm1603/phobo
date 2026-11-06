import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  scheduleDailyReports,
  type DailyDigestMetrics,
  type DailyReportCandidate,
  type DailyReportSchedulerDependencies,
} from './daily-report.js';

const metrics: DailyDigestMetrics = {
  published: 2,
  failed: 1,
  needs_review: 3,
  campaigns_completed: 4,
  connections_needs_reconnect: 5,
  jobs_failed: 6,
};

function logger(): Logger {
  return { info: vi.fn(), error: vi.fn() } as unknown as Logger;
}

function candidate(patch: Partial<DailyReportCandidate> = {}): DailyReportCandidate {
  return {
    id: '33333333-3333-7333-8333-333333333333',
    organizationId: '22222222-2222-7222-8222-222222222222',
    dailyReportHour: 8,
    organization: { timezone: 'Asia/Ho_Chi_Minh' },
    ...patch,
  };
}

function dependencies(
  rows: DailyReportCandidate[],
  claim = vi.fn(async () => true),
): DailyReportSchedulerDependencies {
  return {
    listCandidates: vi.fn(async () => rows),
    metrics: vi.fn(async () => metrics),
    claimAndAppend: claim,
  };
}

describe('daily report scheduler', () => {
  it('gửi khi đã qua giờ local và dùng cửa sổ 24 giờ', async () => {
    const deps = dependencies([candidate()]);
    const now = new Date('2026-11-06T02:30:00.000Z'); // 09:30 Asia/Ho_Chi_Minh

    await expect(scheduleDailyReports(logger(), now, deps)).resolves.toBe(1);
    expect(deps.metrics).toHaveBeenCalledWith(
      '22222222-2222-7222-8222-222222222222',
      new Date('2026-11-05T02:30:00.000Z'),
      now,
    );
    expect(deps.claimAndAppend).toHaveBeenCalledWith(candidate(), '2026-11-06', metrics, now);
  });

  it('chưa tới giờ thì không tính metrics hoặc claim', async () => {
    const deps = dependencies([candidate({ dailyReportHour: 10 })]);
    await expect(scheduleDailyReports(logger(), new Date('2026-11-06T02:30:00.000Z'), deps)).resolves.toBe(0);
    expect(deps.metrics).not.toHaveBeenCalled();
    expect(deps.claimAndAppend).not.toHaveBeenCalled();
  });

  it('timezone lỗi fallback Asia/Ho_Chi_Minh', async () => {
    const row = candidate({ organization: { timezone: 'Invalid/Timezone' } });
    const deps = dependencies([row]);
    await expect(scheduleDailyReports(logger(), new Date('2026-11-06T02:30:00.000Z'), deps)).resolves.toBe(1);
    expect(deps.claimAndAppend).toHaveBeenCalledWith(row, '2026-11-06', metrics, expect.any(Date));
  });

  it('chỉ đếm lần claim thắng khi nhiều scheduler cùng tick', async () => {
    let claimed = false;
    const claim = vi.fn(async () => {
      if (claimed) return false;
      claimed = true;
      return true;
    });
    const deps = dependencies([candidate()], claim);
    const now = new Date('2026-11-06T02:30:00.000Z');
    const [first, second] = await Promise.all([
      scheduleDailyReports(logger(), now, deps),
      scheduleDailyReports(logger(), now, deps),
    ]);
    expect(first + second).toBe(1);
  });
});
