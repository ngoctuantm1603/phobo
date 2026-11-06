/* eslint-disable no-restricted-imports -- integration fixture setup needs direct DB test helpers */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationChannelRepository, createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs } from '@phobo/database/testing';
import { systemContext, tenantContext } from '@phobo/shared';
import {
  claimAndAppendWeeklyDigest,
  type WeeklyDigestMetrics,
  type WeeklyReportCandidate,
  type WeeklyReportPeriod,
} from './weekly-report.js';

const sysCtx = systemContext('weekly-report-integration');
const sys = createSystemClient(sysCtx);
const stamp = Date.now();
let orgId = '';
let channelId = '';

const metrics: WeeklyDigestMetrics = {
  total_followers: 1200,
  followers_delta_pct: 9.1,
  top_up: [{ page_id: 'page-up', name: 'Page Up', delta_pct: 12.5 }],
  top_down: [{ page_id: 'page-down', name: 'Page Down', delta_pct: -4.2 }],
  publications_published: 7,
  publications_failed: 1,
  pages_needs_reconnect: 2,
};

const period: WeeklyReportPeriod = {
  isoWeek: '2026-W45',
  startLocalDate: '2026-11-02',
  endLocalDate: '2026-11-08',
  start: new Date('2026-11-01T17:00:00.000Z'),
  end: new Date('2026-11-08T17:00:00.000Z'),
};

beforeAll(async () => {
  const org = await sys.organization.create({
    data: {
      name: 'Weekly Report Integration',
      slug: 'weekly-report-' + stamp,
      timezone: 'Asia/Ho_Chi_Minh',
    },
  });
  orgId = org.id;
  channelId = randomUUID();
  await new NotificationChannelRepository(tenantContext(orgId, null)).upsert({
    id: channelId,
    kind: 'telegram',
    configEnc: 'enc:v1:weekly-report-secret-that-must-not-appear',
    events: ['digest.weekly'],
    enabled: true,
    dailyReportHour: 8,
  });
});

afterAll(async () => {
  await deleteTestOrgs([orgId]);
  await disconnectPrisma();
});

describe('weekly report scheduler DB integration', () => {
  it('hai claim cùng org + ISO week chỉ tạo một digest.weekly và payload không chứa token', async () => {
    const candidate: WeeklyReportCandidate = {
      id: channelId,
      organizationId: orgId,
      dailyReportHour: 8,
      organization: { timezone: 'Asia/Ho_Chi_Minh' },
    };
    const results = await Promise.all([
      claimAndAppendWeeklyDigest(candidate, period, metrics),
      claimAndAppendWeeklyDigest(candidate, period, metrics),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await expect(claimAndAppendWeeklyDigest(candidate, period, metrics)).resolves.toBe(false);

    const events = await sys.domainEvent.findMany({
      where: { organizationId: orgId, type: 'digest.weekly' },
      include: { deliveries: true },
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.aggregateType).toBe('organization');
    expect(events[0]?.aggregateId).toBe('2026-W45');
    expect(events[0]?.payload).toMatchObject({
      iso_week: '2026-W45',
      total_followers: 1200,
      publications_published: 7,
      publications_failed: 1,
      pages_needs_reconnect: 2,
    });
    expect(JSON.stringify(events[0]?.payload)).not.toContain('weekly-report-secret');
    expect(events[0]?.deliveries).toHaveLength(1);
    expect(events[0]?.deliveries[0]?.consumer).toBe('notify');
  });
});
