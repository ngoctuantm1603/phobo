import { describe, expect, it, vi } from 'vitest';
import {
  eligibleInsightsPage,
  scheduleInsightsDaily,
  type InsightsDailyDependencies,
} from './insights-daily.js';

describe('INSIGHTS-01 daily cron', () => {
  it('never schedules seed pages even with insights capability', () => {
    expect(
      eligibleInsightsPage({ providerPageId: 'seed-page-1', capabilities: { canReadInsights: true } }),
    ).toBe(false);
    expect(
      eligibleInsightsPage({ providerPageId: 'real-page', capabilities: { canReadInsights: true } }),
    ).toBe(true);
  });
  it('schedules 3-day late-data window by Vietnam date and excludes flag-off organizations', async () => {
    const enqueue = vi.fn(async () => undefined);
    const deps: InsightsDailyDependencies = {
      activeOrganizations: async () => ['org-a', 'org-b'],
      enabled: async (org) => org === 'org-a',
      eligiblePages: async () => ['page-a', 'page-b'],
      enqueue,
    };

    expect(await scheduleInsightsDaily(new Date('2026-11-05T20:30:00.000Z'), deps)).toBe(2);
    expect(enqueue.mock.calls).toEqual([
      ['org-a', 'page-a', 20261106, '2026-11-03', '2026-11-05'],
      ['org-a', 'page-b', 20261106, '2026-11-03', '2026-11-05'],
    ]);
    await scheduleInsightsDaily(new Date('2026-11-05T20:31:00.000Z'), deps);
    expect(enqueue.mock.calls[2]).toEqual(enqueue.mock.calls[0]);
  });
});
