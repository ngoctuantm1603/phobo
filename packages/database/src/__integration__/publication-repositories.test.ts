import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext } from '@phobo/shared';
import {
  IdempotencyKeyRepository,
  PublicationAttemptRepository,
  PublicationRepository,
  PublicationSystemRepository,
  createSystemClient,
  disconnectPrisma,
} from '../index.js';
import {
  createTestOrgs,
  createTestUser,
  deleteTestUsers,
  expectTenantIsolation,
  tenantCtx,
  tenantDb,
  type TestOrgs,
} from '../testing/index.js';

let orgs: TestOrgs;
let A = '';
let B = '';
const users: string[] = [];
const userForOrg = new Map<string, string>();
const pageForOrg = new Map<string, string>();
const sys = createSystemClient(systemContext('publication-repositories-test'));
const systemRepo = () => new PublicationSystemRepository(systemContext('publication-repositories-test'));

beforeAll(async () => {
  orgs = await createTestOrgs(2, 'publication');
  [A, B] = orgs.ids as [string, string];
  for (const org of [A, B]) {
    const user = await createTestUser('publication-' + org.slice(0, 6));
    users.push(user.id);
    userForOrg.set(org, user.id);
    const connection = await sys.metaConnection.create({
      data: {
        organizationId: org,
        connectedByUserId: user.id,
        providerUserId: 'publication-user-' + org,
        providerAppId: 'app',
        userTokenEnc: 'enc:v1:test',
      },
    });
    const page = await sys.facebookPage.create({
      data: {
        organizationId: org,
        metaConnectionId: connection.id,
        providerPageId: 'publication-page-' + org,
        name: 'Publication Page ' + org,
        pageTokenEnc: 'enc:v1:test',
      },
    });
    pageForOrg.set(org, page.id);
  }
});

afterAll(async () => {
  await orgs.cleanup();
  await deleteTestUsers(users);
  await disconnectPrisma();
});

async function publicationFor(org: string, scheduledAt = new Date(Date.now() + 60 * 60_000)) {
  const userId = userForOrg.get(org)!;
  const item = await sys.contentItem.create({
    data: {
      organizationId: org,
      title: 'Publication ' + randomUUID(),
      contentType: 'text',
      createdBy: userId,
    },
  });
  const version = await sys.contentVersion.create({
    data: {
      organizationId: org,
      contentItemId: item.id,
      versionNo: 1,
      body: 'caption',
      createdBy: userId,
    },
  });
  const approval = await sys.approval.create({
    data: {
      organizationId: org,
      contentItemId: item.id,
      contentVersionId: version.id,
      decision: 'approved',
      decidedBy: userId,
    },
  });
  return new PublicationRepository(tenantCtx(org)).createFrozen({
    contentItemId: item.id,
    contentVersionId: version.id,
    approvalId: approval.id,
    facebookPageId: pageForOrg.get(org)!,
    scheduledAt,
    renderedPayload: {
      content_type: 'text',
      body: 'caption',
      media: [],
      seed_comments: [],
    },
    fingerprint: randomUUID().replaceAll('-', ''),
    createdBy: userId,
  });
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('PUBLISH-01 database contracts', () => {
  it('digest chỉ đếm trạng thái cuối: published sau đó cancelled không còn published', async () => {
    const publication = await publicationFor(A);
    const now = new Date();
    await sys.publication.update({ where: { id: publication.id }, data: { status: 'published' } });
    const published = await systemRepo().dailyDigestCounts(
      A,
      new Date(now.getTime() - 60_000),
      new Date(now.getTime() + 60_000),
    );
    expect(published.published).toBeGreaterThanOrEqual(1);
    await sys.publication.update({ where: { id: publication.id }, data: { status: 'cancelled' } });
    const remaining = await systemRepo().dailyDigestCounts(
      A,
      new Date(now.getTime() - 60_000),
      new Date(now.getTime() + 60_000),
    );
    expect(remaining.published).toBe(published.published - 1);
  });
  it('PublicationRepository qua tenant isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'Publication',
      seed: (org) => publicationFor(org),
      readAll: async (org) => (await new PublicationRepository(tenantCtx(org)).list()).data,
      mutate: (org, row) =>
        tenantDb(org)
          .publication.updateMany({ where: { id: row.id }, data: { status: 'cancelled' } })
          .then((result) => result.count),
      createFor: async (org, target) => {
        const source = await publicationFor(org);
        return tenantDb(org).publication.create({
          data: {
            organizationId: target,
            contentItemId: source.contentItemId,
            contentVersionId: source.contentVersionId,
            approvalId: source.approvalId,
            facebookPageId: source.facebookPageId,
            scheduledAt: new Date(source.scheduledAt.getTime() + 1),
            renderedPayload: source.renderedPayload,
            fingerprint: source.fingerprint + '-cross',
            createdBy: source.createdBy,
          } as never,
        });
      },
    });
  });

  it('claimDueAndEnqueue chỉ claim đúng org và tạo outbox cùng thao tác', async () => {
    const now = new Date();
    const dueA = await publicationFor(A, new Date(now.getTime() - 60_000));
    const dueB = await publicationFor(B, new Date(now.getTime() - 60_000));

    const claimed = await systemRepo().claimDueAndEnqueue(A, 100, now);
    expect(claimed.some((row) => row.id === dueA.id)).toBe(true);
    expect(claimed.some((row) => row.id === dueB.id)).toBe(false);
    expect(claimed.every((row) => row.organizationId === A)).toBe(true);

    expect(
      await sys.jobOutbox.count({
        where: { organizationId: A, kind: 'publish', aggregateId: dueA.id, generation: dueA.generation },
      }),
    ).toBe(1);
    expect(
      await sys.jobOutbox.count({
        where: { organizationId: B, kind: 'publish', aggregateId: dueB.id, generation: dueB.generation },
      }),
    ).toBe(0);
    expect((await sys.publication.findUniqueOrThrow({ where: { id: dueB.id } })).status).toBe('scheduled');
  });

  it('hai scheduler cạnh tranh chỉ claim một lần và có đúng một outbox', async () => {
    const now = new Date();
    const due = await publicationFor(A, new Date(now.getTime() - 60_000));
    const [one, two] = await Promise.all([
      systemRepo().claimDueAndEnqueue(A, 100, now),
      systemRepo().claimDueAndEnqueue(A, 100, now),
    ]);
    expect([...one, ...two].filter((row) => row.id === due.id)).toHaveLength(1);
    expect(
      await sys.jobOutbox.count({
        where: { kind: 'publish', aggregateId: due.id, generation: due.generation },
      }),
    ).toBe(1);
  });

  it('touch chỉ heartbeat publication processing và không hồi sinh status sau concurrent transition', async () => {
    const publication = await publicationFor(A);
    const repo = new PublicationRepository(tenantCtx(A));
    expect(await repo.transition(publication.id, ['scheduled'], 'queued')).toBe(true);
    expect(await repo.transition(publication.id, ['queued'], 'processing')).toBe(true);

    const oldUpdatedAt = new Date(Date.now() - 60 * 60_000);
    await sys.publication.update({ where: { id: publication.id }, data: { updatedAt: oldUpdatedAt } });
    expect(await repo.touch(publication.id)).toBe(true);
    const touched = await sys.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(touched.status).toBe('processing');
    expect(touched.updatedAt.getTime()).toBeGreaterThan(oldUpdatedAt.getTime());

    const staleBefore = new Date(touched.updatedAt.getTime() - 1);
    expect(
      await repo.transitionStaleProcessing(publication.id, staleBefore, 'unknown', {
        lastErrorClass: 'SENT_UNKNOWN',
      }),
    ).toBe(false);
    expect((await sys.publication.findUniqueOrThrow({ where: { id: publication.id } })).status).toBe(
      'processing',
    );

    expect(await repo.transition(publication.id, ['processing'], 'unknown')).toBe(true);
    const transitioned = await sys.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(await repo.touch(publication.id)).toBe(false);
    const afterLateTouch = await sys.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(afterLateTouch.status).toBe('unknown');
    expect(afterLateTouch.updatedAt.getTime()).toBe(transitioned.updatedAt.getTime());
  });

  it('Idempotency-Key bền 24h, scoped theo tenant và lưu response', async () => {
    const now = new Date('2026-11-06T00:00:00.000Z');
    const key = 'idem-' + randomUUID();
    const scope = 'publication.create';
    const hashA = sha256('request-a');
    const hashB = sha256('request-b');
    const repoA = new IdempotencyKeyRepository(tenantCtx(A));
    const repoB = new IdempotencyKeyRepository(tenantCtx(B));

    const firstA = await repoA.reserve({ scope, key, requestHash: hashA, now });
    const firstB = await repoB.reserve({ scope, key, requestHash: hashB, now });
    expect(firstA.created).toBe(true);
    expect(firstB.created).toBe(true);
    expect(firstA.record.organizationId).toBe(A);
    expect(firstB.record.organizationId).toBe(B);
    expect(firstA.record.expiresAt.getTime() - now.getTime()).toBe(24 * 60 * 60_000);

    const replayA = await repoA.reserve({ scope, key, requestHash: hashA, now });
    expect(replayA.created).toBe(false);
    expect(replayA.record.id).toBe(firstA.record.id);

    const completed = await repoA.complete({
      scope,
      key,
      requestHash: hashA,
      responseStatus: 201,
      responseBody: { publication_id: randomUUID() },
      now,
    });
    expect(completed).toMatchObject({ responseStatus: 201, requestHash: hashA });
    expect((await repoB.findActive(scope, key, now))?.requestHash).toBe(hashB);

    const reused = await repoA.reserve({
      scope,
      key,
      requestHash: hashB,
      now: new Date(now.getTime() + 24 * 60 * 60_000 + 1),
    });
    expect(reused.created).toBe(true);
    expect(reused.record.requestHash).toBe(hashB);
    expect(reused.record.id).not.toBe(firstA.record.id);
  });

  it('publication_attempts vẫn append-only', async () => {
    const publication = await publicationFor(A);
    const attempt = await new PublicationAttemptRepository(tenantCtx(A)).append({
      publicationId: publication.id,
      attemptNo: 1,
      generation: 1,
      outcome: 'ok',
    });
    await expect(
      sys.publicationAttempt.update({
        where: { id: attempt.id },
        data: { latencyMs: 1 },
      }),
    ).rejects.toThrow(/append-only/);
  });
});
