import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext } from '@phobo/shared';
import {
  InsightSyncRunRepository,
  PageMetricSnapshotRepository,
  PageMetricSnapshotSystemRepository,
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
const pageForOrg = new Map<string, string>();
const sys = createSystemClient(systemContext('insight-repositories-test'));
const DAY = new Date('2026-11-01T12:34:56.000Z');
const DAY_ONLY = new Date('2026-11-01T00:00:00.000Z');

beforeAll(async () => {
  orgs = await createTestOrgs(2, 'insights');
  [A, B] = orgs.ids as [string, string];
  for (const org of [A, B]) {
    const user = await createTestUser('insights-' + org.slice(0, 6));
    users.push(user.id);
    const connection = await sys.metaConnection.create({
      data: {
        organizationId: org,
        connectedByUserId: user.id,
        providerUserId: 'insights-user-' + org,
        providerAppId: 'app',
        userTokenEnc: 'enc:v1:test',
      },
    });
    const page = await sys.facebookPage.create({
      data: {
        organizationId: org,
        metaConnectionId: connection.id,
        providerPageId: 'insights-page-' + org,
        name: 'Insights Page ' + org,
        pageTokenEnc: 'enc:v1:test',
        capabilities: { canReadInsights: true },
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

async function snapshotFor(org: string) {
  return (
    await new PageMetricSnapshotRepository(tenantCtx(org)).upsertMany([
      {
        facebookPageId: pageForOrg.get(org)!,
        metric: 'post_engagements',
        period: 'day',
        metricDate: DAY,
        value: 1n,
      },
    ])
  )[0]!;
}

async function runFor(org: string) {
  return new InsightSyncRunRepository(tenantCtx(org)).create({
    facebookPageId: pageForOrg.get(org)!,
    rangeStart: DAY,
    rangeEnd: DAY,
  });
}

describe('INSIGHTS-01 database contracts', () => {
  it('PageMetricSnapshotRepository qua tenant isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'PageMetricSnapshot',
      seed: snapshotFor,
      readAll: (org) =>
        new PageMetricSnapshotRepository(tenantCtx(org)).series(
          [pageForOrg.get(A)!, pageForOrg.get(B)!],
          ['post_engagements'],
          DAY_ONLY,
          DAY_ONLY,
        ),
      mutate: (org, row) =>
        tenantDb(org)
          .pageMetricSnapshot.updateMany({ where: { id: row.id }, data: { value: 9n } })
          .then((result) => result.count),
      createFor: (org, target) =>
        tenantDb(org).pageMetricSnapshot.create({
          data: {
            organizationId: target,
            facebookPageId: pageForOrg.get(target)!,
            metric: 'media_views',
            period: 'day',
            metricDate: DAY_ONLY,
            value: 1n,
          },
        }),
    });
  });

  it('upsertMany dedup idempotent, cập nhật fetchedAt và giữ bigint chính xác', async () => {
    const repo = new PageMetricSnapshotRepository(tenantCtx(A));
    const pageId = pageForOrg.get(A)!;
    const firstFetchedAt = new Date('2026-11-05T01:00:00.000Z');
    const secondFetchedAt = new Date('2026-11-05T02:00:00.000Z');
    const huge = 9_223_372_036_854_775_000n;

    const first = await repo.upsertMany([
      {
        facebookPageId: pageId,
        metric: 'media_views',
        period: 'day',
        metricDate: DAY,
        value: '12',
        fetchedAt: firstFetchedAt,
      },
      {
        facebookPageId: pageId,
        metric: 'media_views',
        period: 'day',
        metricDate: new Date('2026-11-01T23:59:59.000Z'),
        value: huge,
        fetchedAt: secondFetchedAt,
      },
    ]);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ value: huge, fetchedAt: secondFetchedAt, metricDate: DAY_ONLY });

    const replay = await repo.upsertMany([
      {
        facebookPageId: pageId,
        metric: 'media_views',
        period: 'day',
        metricDate: DAY_ONLY,
        value: huge,
        fetchedAt: new Date('2026-11-05T03:00:00.000Z'),
      },
    ]);
    expect(replay[0]?.value).toBe(huge);
    expect(
      await sys.pageMetricSnapshot.count({
        where: { facebookPageId: pageId, metric: 'media_views', period: 'day', metricDate: DAY_ONLY },
      }),
    ).toBe(1);
    await expect(
      repo.upsertMany([
        {
          facebookPageId: pageId,
          metric: 'media_views_unique',
          period: 'day',
          metricDate: DAY_ONLY,
          value: Number.MAX_SAFE_INTEGER + 1,
        },
      ]),
    ).rejects.toThrow(/safe integer/);
  });

  it('series trả day rows; latestLifetime lấy mới nhất mỗi page+metric', async () => {
    const repo = new PageMetricSnapshotRepository(tenantCtx(A));
    const pageId = pageForOrg.get(A)!;
    await repo.upsertMany([
      {
        facebookPageId: pageId,
        metric: 'followers_count',
        period: 'lifetime',
        metricDate: new Date('2026-10-31T10:00:00.000Z'),
        value: 100n,
      },
      {
        facebookPageId: pageId,
        metric: 'followers_count',
        period: 'lifetime',
        metricDate: DAY,
        value: 120n,
      },
      {
        facebookPageId: pageId,
        metric: 'post_engagements',
        period: 'day',
        metricDate: DAY,
        value: 44n,
      },
    ]);

    const series = await repo.series(
      [pageId],
      ['followers_count', 'post_engagements'],
      new Date('2026-11-01T15:00:00.000Z'),
      new Date('2026-11-01T20:00:00.000Z'),
    );
    expect(series.some((row) => row.metric === 'post_engagements' && row.value === 44n)).toBe(true);
    expect(series.some((row) => row.period === 'lifetime')).toBe(false);

    const latest = await repo.latestLifetime([pageId]);
    expect(latest.filter((row) => row.metric === 'followers_count')).toHaveLength(1);
    expect(latest.find((row) => row.metric === 'followers_count')?.value).toBe(120n);

    expect(
      await PageMetricSnapshotRepository.latestLifetimeAt(
        tenantCtx(A),
        [pageId],
        new Date('2026-10-31T23:59:59.000Z'),
      ),
    ).toEqual([{ facebookPageId: pageId, value: 100n }]);
    expect(await PageMetricSnapshotRepository.latestLifetimeAt(tenantCtx(A), [pageId], DAY)).toEqual([
      { facebookPageId: pageId, value: 120n },
    ]);

    const sparse = await repo.followersAtDates(pageId, [
      new Date('2026-10-30T00:00:00.000Z'),
      new Date('2026-10-31T00:00:00.000Z'),
      DAY,
      new Date('2026-11-08T00:00:00.000Z'),
    ]);
    expect(sparse.map((point) => point.snapshot?.value ?? null)).toEqual([null, 100n, 120n, 120n]);
    expect(sparse[1]?.snapshot?.metricDate.toISOString().slice(0, 10)).toBe('2026-10-31');
  });

  it('system upsertMany ghi nhiều tenant và composite FK chặn org/page mismatch', async () => {
    const repo = new PageMetricSnapshotSystemRepository(systemContext('insights-system-upsert-test'));
    const rows = await repo.upsertMany([
      {
        organizationId: A,
        facebookPageId: pageForOrg.get(A)!,
        metric: 'media_views_unique',
        period: 'day',
        metricDate: DAY,
        value: 10n,
      },
      {
        organizationId: B,
        facebookPageId: pageForOrg.get(B)!,
        metric: 'media_views_unique',
        period: 'day',
        metricDate: DAY,
        value: 20n,
      },
    ]);
    expect(new Set(rows.map((row) => row.organizationId))).toEqual(new Set([A, B]));

    await expect(
      repo.upsertMany([
        {
          organizationId: A,
          facebookPageId: pageForOrg.get(B)!,
          metric: 'followers_count',
          period: 'lifetime',
          metricDate: DAY,
          value: 1n,
        },
      ]),
    ).rejects.toThrow();
  });

  it('InsightSyncRunRepository qua tenant isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'InsightSyncRun',
      seed: runFor,
      readAll: async (org) => (await new InsightSyncRunRepository(tenantCtx(org)).list()).data,
      mutate: (org, row) =>
        tenantDb(org)
          .insightSyncRun.updateMany({ where: { id: row.id }, data: { error: 'cross' } })
          .then((result) => result.count),
      createFor: (org, target) =>
        tenantDb(org).insightSyncRun.create({
          data: {
            organizationId: target,
            facebookPageId: pageForOrg.get(target)!,
            rangeStart: DAY_ONLY,
            rangeEnd: DAY_ONLY,
          },
        }),
    });
  });

  it('sync run create/finish/list/lastOkForPage có running fence', async () => {
    const repo = new InsightSyncRunRepository(tenantCtx(A));
    const pageId = pageForOrg.get(A)!;
    const first = await repo.create({
      facebookPageId: pageId,
      rangeStart: new Date('2026-10-25T10:00:00.000Z'),
      rangeEnd: DAY,
      startedAt: new Date('2026-11-05T01:00:00.000Z'),
    });
    const ok = await repo.finish(first.id, {
      status: 'ok',
      finishedAt: new Date('2026-11-05T01:01:00.000Z'),
    });
    expect(ok).toMatchObject({ status: 'ok', error: null });
    expect(await repo.finish(first.id, { status: 'failed', error: 'late' })).toBeNull();

    const failed = await repo.create({
      facebookPageId: pageId,
      rangeStart: DAY,
      rangeEnd: DAY,
      startedAt: new Date('2026-11-05T02:00:00.000Z'),
    });
    expect(await repo.finish(failed.id, { status: 'failed', error: 'provider error' })).toMatchObject({
      status: 'failed',
      error: 'provider error',
    });
    expect((await repo.list({ pageId, limit: 50 })).data.some((run) => run.id === first.id)).toBe(true);
    expect((await repo.lastOkForPage(pageId))?.id).toBe(first.id);
  });

  it('composite FK chặn sync run khác tenant ở system client', async () => {
    await expect(
      sys.insightSyncRun.create({
        data: {
          organizationId: A,
          facebookPageId: pageForOrg.get(B)!,
          rangeStart: DAY_ONLY,
          rangeEnd: DAY_ONLY,
        },
      }),
    ).rejects.toThrow();
  });
});
