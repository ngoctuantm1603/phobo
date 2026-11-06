import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSystemClient, disconnectPrisma, OrganizationRepository } from '@phobo/database';
import { deleteTestOrgs } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import { getConfig } from '../config.js';
import { HeartbeatMonitorService } from '../admin/heartbeat-monitor.service.js';

const sys = createSystemClient(systemContext('notif-02-monitor-e2e'));
const stamp = Date.now();
let organizationA = '';
let organizationB = '';

beforeAll(async () => {
  const a = await sys.organization.create({
    data: { name: 'Notif monitor A', slug: 'notif-monitor-a-' + stamp },
  });
  const b = await sys.organization.create({
    data: { name: 'Notif monitor B', slug: 'notif-monitor-b-' + stamp },
  });
  organizationA = a.id;
  organizationB = b.id;
});

afterAll(async () => {
  await deleteTestOrgs([organizationA, organizationB]);
  await disconnectPrisma();
});

describe('NOTIF-02 operational monitor', () => {
  it('DB thật: ngưỡng job failure chỉ phát một event/giờ/kind và giờ sau phát event mới', async () => {
    const threshold = getConfig().ALERT_JOB_FAILURES_PER_HOUR;
    const current = new Date();
    const now = new Date(current);
    now.setUTCMinutes(10, 0, 0);
    const kind = 'notif-e2e-' + stamp;
    await seedFailures(organizationA, kind, threshold + 2, new Date(now.getTime() - 5 * 60_000));

    const organizations = vi
      .spyOn(OrganizationRepository.prototype, 'listActiveIds')
      .mockResolvedValue([{ id: organizationA }, { id: organizationB }]);
    const service = new HeartbeatMonitorService();
    Object.defineProperty(service, 'getRedis', { value: () => null });
    try {
      await service.checkOperationalAlerts(now);
      await service.checkOperationalAlerts(new Date(now.getTime() + 5 * 60_000));
      await service.checkOperationalAlerts(new Date(now.getTime() + 10 * 60_000));

      let alertsA = await failureRateAlerts(organizationA, kind);
      let alertsB = await failureRateAlerts(organizationB, kind);
      expect(alertsA).toHaveLength(1);
      expect(alertsB).toHaveLength(0);
      expect(alertsA[0]?.payload).toMatchObject({
        kind,
        failed: threshold + 2,
        window: hourWindow(now),
      });

      const nextHour = new Date(now.getTime() + 60 * 60_000);
      await seedFailures(organizationA, kind, threshold + 1, new Date(nextHour.getTime() - 5 * 60_000));
      await service.checkOperationalAlerts(nextHour);

      alertsA = await failureRateAlerts(organizationA, kind);
      alertsB = await failureRateAlerts(organizationB, kind);
      expect(alertsA).toHaveLength(2);
      expect(alertsB).toHaveLength(0);
      expect(alertsA.map((row) => (row.payload as { window?: string }).window).sort()).toEqual(
        [hourWindow(now), hourWindow(nextHour)].sort(),
      );
    } finally {
      organizations.mockRestore();
      service.onModuleDestroy();
    }
  });
});

async function seedFailures(organizationId: string, kind: string, count: number, occurredAt: Date) {
  await sys.domainEvent.createMany({
    data: Array.from({ length: count }, (_, index) => ({
      organizationId,
      type: 'worker.job_failed',
      aggregateType: 'job',
      aggregateId: `${kind}:${occurredAt.getTime()}:${index}`,
      payload: { kind },
      occurredAt,
    })),
  });
}

async function failureRateAlerts(organizationId: string, kind: string) {
  const rows = await sys.domainEvent.findMany({
    where: { organizationId, type: 'jobs.failure_rate' },
    orderBy: { occurredAt: 'asc' },
  });
  return rows.filter((row) => (row.payload as { kind?: string }).kind === kind);
}

function hourWindow(now: Date): string {
  return now.toISOString().slice(0, 13).replace('T', '-');
}
