import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  NotificationChannelRepository,
  NotificationChannelSystemRepository,
  NotificationLogRepository,
  NotificationLogSystemRepository,
  JobOutboxSystemRepository,
  PublicationSystemRepository,
  createSystemClient,
  disconnectPrisma,
} from '../index.js';
import { deleteTestOrgs } from '../testing/index.js';
import { systemContext, tenantContext } from '@phobo/shared';

const sys = createSystemClient(systemContext('notification-repositories-test'));
const stamp = Date.now();
let orgA = '';
let orgB = '';
let channelA = '';
let eventA = '';

beforeAll(async () => {
  const [a, b] = await Promise.all([
    sys.organization.create({ data: { name: 'Notif Repo A', slug: 'notif-repo-a-' + stamp } }),
    sys.organization.create({ data: { name: 'Notif Repo B', slug: 'notif-repo-b-' + stamp } }),
  ]);
  orgA = a.id;
  orgB = b.id;
});

afterAll(async () => {
  await deleteTestOrgs([orgA, orgB]);
  await disconnectPrisma();
});

describe('NOTIF-01 repositories', () => {
  it('channel tenant upsert + system lookup + log dedup/list giữ isolation', async () => {
    const repoA = new NotificationChannelRepository(tenantContext(orgA, null));
    const id = randomUUID();
    const channel = await repoA.upsert({
      id,
      kind: 'telegram',
      configEnc: 'enc:v1:test-a',
      events: ['worker.heartbeat_missed'],
      enabled: true,
    });
    channelA = channel.id;
    expect(channel.id).toBe(id);
    expect(await new NotificationChannelRepository(tenantContext(orgB, null)).get('telegram')).toBeNull();

    const enabled = await new NotificationChannelSystemRepository(
      systemContext('notification-repositories-system'),
    ).findEnabledForOrg(orgA);
    expect(enabled.map((row) => row.id)).toContain(channelA);

    const event = await sys.domainEvent.create({
      data: {
        organizationId: orgA,
        type: 'worker.heartbeat_missed',
        aggregateType: 'worker',
        aggregateId: 'worker-a',
        payload: {},
      },
    });
    eventA = event.id;
    const logs = new NotificationLogSystemRepository(systemContext('notification-log-system'));
    expect(
      await logs.insertIfAbsent({
        organizationId: orgA,
        channelId: channelA,
        eventId: eventA,
        dedupKey: eventA + ':' + channelA,
      }),
    ).toBe(true);
    expect(
      await logs.insertIfAbsent({
        organizationId: orgA,
        channelId: channelA,
        eventId: eventA,
        dedupKey: eventA + ':' + channelA,
      }),
    ).toBe(false);
    await logs.markSent(channelA, eventA + ':' + channelA);
    expect((await logs.findByDedup(channelA, eventA + ':' + channelA))?.sentAt).not.toBeNull();

    const pageA = await new NotificationLogRepository(tenantContext(orgA, null)).list();
    const pageB = await new NotificationLogRepository(tenantContext(orgB, null)).list();
    expect(pageA.data).toHaveLength(1);
    expect(pageB.data).toHaveLength(0);
  });
});

describe('NOTIF-02 daily report and alert queries', () => {
  it('filters log by event type and retries a failed notify delivery only once', async () => {
    const event = await sys.domainEvent.create({
      data: {
        organizationId: orgA,
        type: 'jobs.failure_rate',
        aggregateType: 'job',
        aggregateId: randomUUID(),
        payload: {},
      },
    });
    await sys.domainEventDelivery.create({
      data: { eventId: event.id, organizationId: orgA, consumer: 'notify', status: 'failed', attempts: 3 },
    });
    const logId = randomUUID();
    await sys.notificationLog.create({
      data: {
        id: logId,
        organizationId: orgA,
        channelId: channelA,
        eventId: event.id,
        dedupKey: event.id + ':' + channelA,
        error: 'simulated delivery error',
      },
    });
    const repository = new NotificationLogRepository(tenantContext(orgA, null));
    const rows = await repository.list({ eventType: 'jobs.failure_rate', status: 'error' });
    expect(rows.data.map((row) => row.eventType)).toContain('jobs.failure_rate');
    expect(
      await new NotificationLogRepository(tenantContext(orgB, null)).retryFailedDelivery(logId),
    ).toBeNull();
    const attempts = await Promise.all([
      repository.retryFailedDelivery(logId),
      repository.retryFailedDelivery(logId),
    ]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    const delivery = await sys.domainEventDelivery.findUniqueOrThrow({
      where: { eventId_consumer: { eventId: event.id, consumer: 'notify' } },
    });
    expect(delivery).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
  });

  it('validates daily report hour, persists it and atomically claims once per channel/day', async () => {
    const repo = new NotificationChannelRepository(tenantContext(orgA, null));
    await expect(
      repo.upsert({
        kind: 'telegram',
        configEnc: 'enc:v1:test',
        enabled: true,
        events: [],
        dailyReportHour: 24,
      }),
    ).rejects.toThrow(RangeError);
    const updated = await repo.upsert({
      kind: 'telegram',
      configEnc: 'enc:v1:test',
      enabled: true,
      events: ['digest.daily'],
      dailyReportHour: 8,
    });
    expect(updated.dailyReportHour).toBe(8);
    const systemRepo = new NotificationChannelSystemRepository(systemContext('daily-report-test'));
    expect((await systemRepo.findDailyReportCandidates()).some((row) => row.id === updated.id)).toBe(true);
    const claims = await Promise.all(
      Array.from({ length: 3 }, () => systemRepo.claimDailyReport(updated.id, orgA, '2026-11-06')),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await systemRepo.claimDailyReport(updated.id, orgA, '2026-11-06')).toBe(false);
    expect(await systemRepo.claimDailyReport(updated.id, orgB, '2026-11-07')).toBe(false);
    expect(await systemRepo.claimDailyReport(updated.id, orgA, '2026-11-07')).toBe(true);
  });

  it('counts worker failures by kind and stale backlog without exposing another org', async () => {
    const marker = 'notif02-kind-' + randomUUID();
    await sys.domainEvent.createMany({
      data: [
        {
          organizationId: orgA,
          type: 'worker.job_failed',
          aggregateType: 'job',
          aggregateId: randomUUID(),
          payload: { kind: marker },
        },
        {
          organizationId: orgA,
          type: 'worker.job_failed',
          aggregateType: 'job',
          aggregateId: randomUUID(),
          payload: { kind: marker },
        },
        {
          organizationId: orgB,
          type: 'worker.job_failed',
          aggregateType: 'job',
          aggregateId: randomUUID(),
          payload: { kind: marker },
        },
      ],
    });
    const outbox = new JobOutboxSystemRepository(systemContext('notif-alert-test'));
    const rows = await outbox.failureCountsSince(new Date(Date.now() - 60_000), orgA);
    expect(rows.find((row) => row.kind === marker)?.failed).toBe(2);
    const empty = await outbox.failureCountsSince(new Date(Date.now() + 60_000), orgA);
    expect(empty.find((row) => row.kind === marker)).toBeUndefined();

    const aggregateId = randomUUID();
    await sys.jobOutbox.create({
      data: {
        organizationId: orgA,
        kind: 'notify',
        aggregateId,
        generation: 1,
        availableAt: new Date(Date.now() - 20 * 60_000),
      },
    });
    const backlog = await outbox.staleBacklog(10 * 60_000);
    expect(backlog.pending).toBeGreaterThanOrEqual(1);
    expect(backlog.oldestAt).not.toBeNull();
    await sys.jobOutbox.deleteMany({ where: { organizationId: orgA, aggregateId } });
  });

  it('calculates daily worker failure and reconnect counts per organization', async () => {
    const since = new Date(Date.now() - 3 * 60_000);
    const metrics = await new PublicationSystemRepository(
      systemContext('daily-metrics-test'),
    ).dailyDigestMetrics(orgA, since);
    expect(metrics.jobs_failed).toBeGreaterThanOrEqual(2);
    expect(metrics).toMatchObject({
      published: expect.any(Number),
      failed: expect.any(Number),
      needs_review: expect.any(Number),
    });
  });
});
