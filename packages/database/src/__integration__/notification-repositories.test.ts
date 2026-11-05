import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  NotificationChannelRepository,
  NotificationChannelSystemRepository,
  NotificationLogRepository,
  NotificationLogSystemRepository,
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
