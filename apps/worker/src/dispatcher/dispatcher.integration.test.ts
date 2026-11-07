import { Queue, Worker } from 'bullmq';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  disconnectPrisma,
  JobOutboxRepository,
  JobOutboxSystemRepository,
  withTenantTx,
} from '@phobo/database';
// Test-only harness required by OUTBOX-01 integration cleanup.
// eslint-disable-next-line no-restricted-imports
import { createTestOrgs, deleteTestOrgs } from '@phobo/database/testing';
import { systemContext, tenantContext } from '@phobo/shared';
import { OutboxDispatcher, type OutboxJob } from './dispatcher.js';

const redisUrl = process.env.REDIS_URL;
const stamp = Date.now();
const orgIds: string[] = [];
const logger = pino({ level: 'silent' });
const queueName = 'outbox-integration-' + stamp;
let queue: Queue<OutboxJob>;
let worker: Worker<OutboxJob>;
let handled = 0;

describe.skipIf(!redisUrl)('OUTBOX-01 Redis integration', () => {
  beforeAll(async () => {
    const orgs = await createTestOrgs(1, 'outbox-it-' + stamp);
    orgIds.push(...orgs.ids);
    const connection = { url: redisUrl!, maxRetriesPerRequest: null };
    queue = new Queue<OutboxJob>(queueName, { connection: { url: redisUrl!, maxRetriesPerRequest: 1 } });
    await queue.obliterate({ force: true }).catch(() => undefined);
    worker = new Worker<OutboxJob>(
      queueName,
      async () => {
        handled++;
      },
      { connection },
    );
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    if (worker) await worker.close();
    if (queue) {
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
    }
    await deleteTestOrgs(orgIds);
    await disconnectPrisma();
  });

  it('enqueue tenant tx -> dispatch -> ack, chạy một lần dù dispatch thêm vòng', async () => {
    const orgId = orgIds[0]!;
    const aggregateId = 'publish-once-' + stamp;
    await withTenantTx(tenantContext(orgId, null), async (tx) => {
      await new JobOutboxRepository(tenantContext(orgId, null), tx).enqueue({
        kind: 'publish',
        aggregateId,
        generation: 1,
        payload: { integration: true },
      });
    });

    const dispatcher = makeDispatcher();
    await expect(dispatcher.dispatchOnce()).resolves.toMatchObject({ claimed: 1, acked: 1, failed: 0 });
    await waitFor(() => handled === 1);
    await expect(dispatcher.dispatchOnce()).resolves.toMatchObject({ claimed: 0, acked: 0, failed: 0 });
    expect(handled).toBe(1);

    await expect(makeDispatcher().dispatchOnce()).resolves.toMatchObject({ claimed: 0, acked: 0 });
  });

  it('crash giả giữa add và ack -> watchdog release -> duplicate jobId không chạy lần hai', async () => {
    const orgId = orgIds[0]!;
    const aggregateId = 'publish-crash-' + stamp;
    await new JobOutboxRepository(tenantContext(orgId, null)).enqueue({
      kind: 'publish',
      aggregateId,
      generation: 2,
      payload: { integration: true },
    });

    const repo = new JobOutboxSystemRepository(systemContext('outbox-integration-crash'));
    const claimed = await repo.claimBatch(1);
    const row = claimed.find((item) => item.aggregateId === aggregateId);
    expect(row).toBeTruthy();
    await queue.add(
      'publish',
      {
        outboxId: row!.id,
        organizationId: row!.organizationId,
        kind: row!.kind,
        aggregateId: row!.aggregateId,
        generation: row!.generation,
        payload: row!.payload,
      },
      {
        jobId: row!.kind + ':' + row!.aggregateId + ':' + row!.generation,
        attempts: 1,
        removeOnComplete: { age: 600 },
      },
    );
    await waitFor(() => handled === 2);

    expect(await repo.countClaimedStale(0, new Date(Date.now() + 1_000))).toBe(1);
    expect(await repo.releaseStale(0, new Date(Date.now() + 1_000))).toBe(1);
    await expect(makeDispatcher(repo).dispatchOnce()).resolves.toMatchObject({
      claimed: 1,
      acked: 1,
      failed: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(handled).toBe(2);
    await expect(makeDispatcher(repo).dispatchOnce()).resolves.toMatchObject({ claimed: 0, acked: 0 });
  });
});

function makeDispatcher(repo?: JobOutboxSystemRepository): OutboxDispatcher {
  return new OutboxDispatcher({
    redisUrl: redisUrl!,
    logger,
    repo,
    queueFactory: () => queue,
  });
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timeout waiting for worker');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
