/* eslint-disable no-restricted-imports -- integration fixture setup needs direct DB test helpers */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NotificationChannelRepository,
  NotificationChannelSystemRepository,
  createSystemClient,
  disconnectPrisma,
} from '@phobo/database';
import { deleteTestOrgs } from '@phobo/database/testing';
import { systemContext, tenantContext } from '@phobo/shared';
import { claimAndAppendDailyDigest, type DailyDigestMetrics } from './daily-report.js';

const sysCtx = systemContext('daily-report-integration');
const sys = createSystemClient(sysCtx);
const stamp = Date.now();
let orgId = '';
let channelId = '';

const metrics: DailyDigestMetrics = {
  published: 2,
  failed: 1,
  needs_review: 0,
  campaigns_completed: 1,
  connections_needs_reconnect: 0,
  jobs_failed: 3,
};

beforeAll(async () => {
  const org = await sys.organization.create({
    data: {
      name: 'Daily Report Integration',
      slug: 'daily-report-' + stamp,
      timezone: 'Asia/Ho_Chi_Minh',
    },
  });
  orgId = org.id;
  channelId = randomUUID();
  await new NotificationChannelRepository(tenantContext(orgId, null)).upsert({
    id: channelId,
    kind: 'telegram',
    configEnc: 'enc:v1:daily-report-test',
    events: ['digest.daily'],
    enabled: true,
    dailyReportHour: 8,
  });
});

afterAll(async () => {
  await deleteTestOrgs([orgId]);
  await disconnectPrisma();
});

describe('daily report scheduler DB integration', () => {
  it('claim song song chỉ append một digest.daily và một notify delivery', async () => {
    const candidate = (
      await new NotificationChannelSystemRepository(sysCtx).findDailyReportCandidates()
    ).find((row) => row.id === channelId);
    expect(candidate).toBeDefined();

    const now = new Date('2026-11-06T02:00:00.000Z');
    const results = await Promise.all([
      claimAndAppendDailyDigest(candidate!, '2026-11-06', metrics, now),
      claimAndAppendDailyDigest(candidate!, '2026-11-06', metrics, now),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await expect(claimAndAppendDailyDigest(candidate!, '2026-11-06', metrics, now)).resolves.toBe(false);

    const events = await sys.domainEvent.findMany({
      where: { organizationId: orgId, type: 'digest.daily', aggregateId: channelId },
      include: { deliveries: true },
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ date: '2026-11-06', published: 2, failed: 1, jobs_failed: 3 });
    expect(events[0]?.deliveries).toHaveLength(1);
    expect(events[0]?.deliveries[0]?.consumer).toBe('notify');
  });
});
