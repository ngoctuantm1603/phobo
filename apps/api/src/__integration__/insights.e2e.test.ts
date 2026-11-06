import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import ExcelJS from 'exceljs';
import { createApp } from '../app.js';

const sys = createSystemClient(systemContext('insights-api-e2e-setup'));
const stamp = Date.now();
const password = 'INSIGHTS-01-Strong-Password!';
const orgSlugA = `insights-api-a-${stamp}`;
const orgSlugB = `insights-api-b-${stamp}`;
const emails = {
  owner: `insights-owner-${stamp}@test.local`,
  manager: `insights-manager-${stamp}@test.local`,
  viewer: `insights-viewer-${stamp}@test.local`,
  cross: `insights-cross-${stamp}@test.local`,
};

let app: Awaited<ReturnType<typeof createApp>>;
let orgA = '';
let orgB = '';
let ownerId = '';
let managerId = '';
let viewerId = '';
let crossId = '';
let managerMembership = '';
let viewerMembership = '';
let page1 = '';
let page2 = '';
let pageB = '';
let metaA = '';

beforeAll(async () => {
  app = await createApp();
  await app.init();

  const [a, b] = await Promise.all([
    sys.organization.create({ data: { name: 'Insights API A', slug: orgSlugA } }),
    sys.organization.create({ data: { name: 'Insights API B', slug: orgSlugB } }),
  ]);
  orgA = a.id;
  orgB = b.id;

  const [owner, manager, viewer, cross] = await Promise.all([
    createUser(emails.owner, 'Insights Owner'),
    createUser(emails.manager, 'Insights Manager'),
    createUser(emails.viewer, 'Insights Viewer'),
    createUser(emails.cross, 'Insights Cross'),
  ]);
  ownerId = owner.id;
  managerId = manager.id;
  viewerId = viewer.id;
  crossId = cross.id;

  const memberships = await Promise.all([
    sys.membership.create({
      data: { organizationId: orgA, userId: ownerId, role: 'owner', acceptedAt: new Date() },
    }),
    sys.membership.create({
      data: { organizationId: orgA, userId: managerId, role: 'manager', acceptedAt: new Date() },
    }),
    sys.membership.create({
      data: { organizationId: orgA, userId: viewerId, role: 'viewer', acceptedAt: new Date() },
    }),
    sys.membership.create({
      data: { organizationId: orgB, userId: crossId, role: 'owner', acceptedAt: new Date() },
    }),
  ]);
  managerMembership = memberships[1].id;
  viewerMembership = memberships[2].id;

  const connectionA = await sys.metaConnection.create({
    data: {
      organizationId: orgA,
      connectedByUserId: ownerId,
      providerUserId: `insights-provider-a-${stamp}`,
      providerAppId: 'insights-app',
      userTokenEnc: 'enc:v1:test',
      status: 'active',
    },
  });
  metaA = connectionA.id;
  const [first, second] = await Promise.all([
    createPage(orgA, connectionA.id, `insights-page-1-${stamp}`, '=Formula Page'),
    createPage(orgA, connectionA.id, `insights-page-2-${stamp}`, 'Normal Page'),
  ]);
  page1 = first.id;
  page2 = second.id;

  const connectionB = await sys.metaConnection.create({
    data: {
      organizationId: orgB,
      connectedByUserId: crossId,
      providerUserId: `insights-provider-b-${stamp}`,
      providerAppId: 'insights-app',
      userTokenEnc: 'enc:v1:test',
      status: 'active',
    },
  });
  pageB = (await createPage(orgB, connectionB.id, `insights-page-b-${stamp}`, 'Cross Tenant Page')).id;

  await sys.pageGrant.createMany({
    data: [
      {
        organizationId: orgA,
        membershipId: viewerMembership,
        facebookPageId: page1,
        permissions: ['view'],
        grantedBy: ownerId,
      },
      {
        organizationId: orgA,
        membershipId: managerMembership,
        facebookPageId: page1,
        permissions: ['view', 'analytics'],
        grantedBy: ownerId,
      },
    ],
  });

  await sys.pageMetricSnapshot.createMany({
    data: [
      metric(page1, 'post_engagements', 'day', '2026-10-31', 10),
      metric(page1, 'post_engagements', 'day', '2026-11-01', 20),
      metric(page1, 'post_engagements', 'day', '2026-11-02', 30),
      metric(page1, 'post_engagements', 'day', '2026-11-03', 40),
      metric(page1, 'post_engagements', 'day', '2026-11-04', 100),
      metric(page1, 'post_engagements', 'day', '2026-11-05', 100),
      metric(page1, 'post_engagements', 'day', '2026-11-06', 100),
      metric(page1, 'post_engagements', 'day', '2026-11-07', 100),
      metric(page1, 'post_engagements', 'day', '2026-11-08', 10),
      metric(page1, 'media_views', 'day', '2026-11-02', 100),
      metric(page1, 'media_views', 'day', '2026-11-03', 200),
      metric(page1, 'followers_count', 'lifetime', '2026-11-03', 1234),
      metric(page2, 'post_engagements', 'day', '2026-11-02', 999),
      metric(page2, 'followers_count', 'lifetime', '2026-11-03', 9999),
    ],
  });
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers([ownerId, managerId, viewerId, crossId]);
  await disconnectPrisma();
});

describe('INSIGHTS-01 API integration', () => {
  it('viewer only sees granted tenant page and day/week/month aggregation is correct', async () => {
    const viewer = await login(emails.viewer, orgSlugA);
    const base =
      `/api/v1/insights/pages?page_ids=${page1},${page2},${pageB}` +
      '&metric[]=post_engagements&from=2026-10-31&to=2026-11-03';

    const day = await app.inject({
      method: 'GET',
      url: base + '&granularity=day',
      headers: { cookie: viewer.cookies },
    });
    expect(day.statusCode).toBe(200);
    const dayPages = day.json<PagesResponse>().pages;
    expect(dayPages).toHaveLength(1);
    expect(dayPages[0]).toMatchObject({
      pageId: page1,
      name: '=Formula Page',
      followers: 1234,
      totals: { post_engagements: 100 },
    });
    expect(dayPages[0]?.series.post_engagements).toEqual([
      { date: '2026-10-31', value: 10 },
      { date: '2026-11-01', value: 20 },
      { date: '2026-11-02', value: 30 },
      { date: '2026-11-03', value: 40 },
    ]);

    const week = await app.inject({
      method: 'GET',
      url: base + '&granularity=week',
      headers: { cookie: viewer.cookies },
    });
    expect(week.statusCode).toBe(200);
    expect(week.json<PagesResponse>().pages[0]?.series.post_engagements).toEqual([
      { date: '2026-10-26', value: 30 },
      { date: '2026-11-02', value: 70 },
    ]);

    const month = await app.inject({
      method: 'GET',
      url: base + '&granularity=month',
      headers: { cookie: viewer.cookies },
    });
    expect(month.statusCode).toBe(200);
    expect(month.json<PagesResponse>().pages[0]?.series.post_engagements).toEqual([
      { date: '2026-10-01', value: 10 },
      { date: '2026-11-01', value: 90 },
    ]);
  });

  it('only=needs_attention returns only anomalous pages and omits series payload', async () => {
    const owner = await login(emails.owner, orgSlugA);
    const response = await app.inject({
      method: 'GET',
      url:
        `/api/v1/insights/pages?metric[]=post_engagements&from=2026-11-08&to=2026-11-08` +
        '&granularity=day&only=needs_attention',
      headers: { cookie: owner.cookies },
    });
    expect(response.statusCode).toBe(200);
    const pages = response.json<{ pages: Array<Record<string, unknown>> }>().pages;
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ pageId: page1, name: '=Formula Page', needs_attention: true });
    expect(pages[0]).not.toHaveProperty('series');
    expect(pages[0]).not.toHaveProperty('totals');
  });

  it('compare previous_period returns percentage change and respects view grants', async () => {
    const viewer = await login(emails.viewer, orgSlugA);
    const response = await app.inject({
      method: 'GET',
      url:
        `/api/v1/insights/compare?page_ids=${page1},${page2}` +
        '&metric=post_engagements&from=2026-11-02&to=2026-11-03&vs=previous_period',
      headers: { cookie: viewer.cookies },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<CompareResponse>().data;
    expect(body.previous).toEqual({ from: '2026-10-31', to: '2026-11-01' });
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({ pageId: page1, current: 70, previous: 30 });
    expect(body.rows[0]?.changePercent).toBeCloseTo(133.3333, 3);
  });

  it('manager export requires analytics grant, sanitizes formula-looking strings, and audits export', async () => {
    const manager = await login(emails.manager, orgSlugA);
    const response = await app.inject({
      method: 'GET',
      url:
        `/api/v1/insights/export.xlsx?page_ids=${page1},${page2}` +
        '&metric[]=post_engagements&from=2026-10-31&to=2026-11-03&granularity=day',
      headers: { cookie: manager.cookies },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(response.headers['content-disposition']).toContain(`insights-${orgA}-2026-10-31-2026-11-03.xlsx`);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(response.rawPayload);
    const pages = workbook.getWorksheet('Pages');
    const daily = workbook.getWorksheet('Daily');
    expect(pages).toBeDefined();
    expect(daily).toBeDefined();
    expect(pages?.rowCount).toBe(2);
    expect(pages?.getCell('B2').value).toBe("'=Formula Page");
    expect(daily?.getCell('C2').value).toBe("'=Formula Page");
    expect(daily?.rowCount).toBe(5);

    expect(
      await sys.auditLog.count({
        where: { organizationId: orgA, action: 'insights.export' },
      }),
    ).toBe(1);
  });

  it('viewer with analytics grant can export only the granted page', async () => {
    await sys.pageGrant.updateMany({
      where: { organizationId: orgA, membershipId: viewerMembership, facebookPageId: page1 },
      data: { permissions: ['view', 'analytics'] },
    });
    const viewer = await login(emails.viewer, orgSlugA);
    const response = await app.inject({
      method: 'GET',
      url:
        `/api/v1/insights/export.xlsx?page_ids=${page1},${page2},${pageB}` +
        '&metric[]=post_engagements&from=2026-10-31&to=2026-11-03&granularity=day',
      headers: { cookie: viewer.cookies },
    });
    expect(response.statusCode).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(response.rawPayload);
    const pages = workbook.getWorksheet('Pages');
    expect(pages?.rowCount).toBe(2);
    expect(pages?.getCell('A2').value).toBe(page1);
    expect(pages?.getCell('B2').value).toBe("'=Formula Page");
    const daily = workbook.getWorksheet('Daily');
    expect(daily?.rowCount).toBe(5);
    expect(await sys.auditLog.count({ where: { organizationId: orgA, action: 'insights.export' } })).toBe(2);
  });

  it('export enforces 50 page × 366 day cap', async () => {
    const owner = await login(emails.owner, orgSlugA);
    const tooManyDays = await app.inject({
      method: 'GET',
      url:
        `/api/v1/insights/export.xlsx?page_ids=${page1}` +
        '&metric[]=post_engagements&from=2025-01-01&to=2026-01-02&granularity=day',
      headers: { cookie: owner.cookies },
    });
    expect(tooManyDays.statusCode).toBe(413);

    await sys.facebookPage.createMany({
      data: Array.from({ length: 51 }, (_, index) => ({
        organizationId: orgA,
        metaConnectionId: metaA,
        providerPageId: `insights-cap-${stamp}-${index}`,
        name: `Cap ${index}`,
        pageTokenEnc: 'enc:v1:test',
        status: 'active' as const,
      })),
    });
    const tooManyPages = await app.inject({
      method: 'GET',
      url: '/api/v1/insights/export.xlsx?metric[]=post_engagements&from=2026-11-01&to=2026-11-02',
      headers: { cookie: owner.cookies },
    });
    expect(tooManyPages.statusCode).toBe(413);
    const excessiveManualSync = await app.inject({
      method: 'POST',
      url: '/api/v1/insights/sync',
      headers: authHeaders(owner),
      payload: { since: '2026-11-01', until: '2026-11-02' },
    });
    expect(excessiveManualSync.statusCode).toBe(422);
    expect(excessiveManualSync.json<{ error: { message: string } }>().error.message).toContain('cron');
  });

  it('manual sync creates durable run/outbox/audit and rate-limits same page for 5 minutes', async () => {
    const manager = await login(emails.manager, orgSlugA);
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/insights/sync',
      headers: authHeaders(manager),
      payload: { page_ids: [page1], since: '2026-11-01', until: '2026-11-03' },
    });
    expect(first.statusCode).toBe(201);
    const runId = first.json<{ runIds: string[] }>().runIds[0];
    expect(runId).toBeTruthy();

    const run = await sys.insightSyncRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ facebookPageId: page1, status: 'running' });
    const outbox = await sys.jobOutbox.findFirstOrThrow({
      where: { organizationId: orgA, kind: 'insights_sync', aggregateId: page1 },
      orderBy: { createdAt: 'desc' },
    });
    expect(outbox.payload).toMatchObject({
      pageId: page1,
      since: '2026-11-01',
      until: '2026-11-03',
      runId,
    });
    expect(
      await sys.auditLog.count({ where: { organizationId: orgA, action: 'insights.sync_requested' } }),
    ).toBe(1);

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/insights/sync',
      headers: authHeaders(manager),
      payload: { page_ids: [page1], since: '2026-11-01', until: '2026-11-03' },
    });
    expect(second.statusCode).toBe(409);
    expect(second.json<{ error: { code: string } }>().error.code).toBe('SYNC_TOO_SOON');
    expect(await sys.insightSyncRun.count({ where: { organizationId: orgA, facebookPageId: page1 } })).toBe(
      1,
    );

    await sys.idempotencyKey.updateMany({
      where: { organizationId: orgA, scope: 'insights.sync.rate', key: page1 },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    await sys.jobOutbox.delete({ where: { id: outbox.id } });
    const afterCooldown = await app.inject({
      method: 'POST',
      url: '/api/v1/insights/sync',
      headers: authHeaders(manager),
      payload: { page_ids: [page1], since: '2026-11-01', until: '2026-11-03' },
    });
    expect(afterCooldown.statusCode).toBe(201);
    expect(await sys.insightSyncRun.count({ where: { organizationId: orgA, facebookPageId: page1 } })).toBe(
      2,
    );

    await sys.idempotencyKey.updateMany({
      where: { organizationId: orgA, scope: 'insights.sync.rate', key: page1 },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    await sys.jobOutbox.deleteMany({
      where: { organizationId: orgA, kind: 'insights_sync', aggregateId: page1 },
    });
    const [racingA, racingB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v1/insights/sync',
        headers: authHeaders(manager),
        payload: { page_ids: [page1], since: '2026-11-01', until: '2026-11-03' },
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/insights/sync',
        headers: authHeaders(manager),
        payload: { page_ids: [page1], since: '2026-11-01', until: '2026-11-03' },
      }),
    ]);
    expect([racingA.statusCode, racingB.statusCode].sort()).toEqual([201, 409]);
    expect(await sys.insightSyncRun.count({ where: { organizationId: orgA, facebookPageId: page1 } })).toBe(
      3,
    );
  });

  it('manual sync enforces role, grant, 90-day range and cross-tenant hiding', async () => {
    const [viewer, manager] = await Promise.all([
      login(emails.viewer, orgSlugA),
      login(emails.manager, orgSlugA),
    ]);
    const viewerDenied = await app.inject({
      method: 'POST',
      url: '/api/v1/insights/sync',
      headers: authHeaders(viewer),
      payload: { page_ids: [page1], since: '2026-08-01', until: '2026-08-02' },
    });
    expect(viewerDenied.statusCode).toBe(403);

    const noGrant = await app.inject({
      method: 'POST',
      url: '/api/v1/insights/sync',
      headers: authHeaders(manager),
      payload: { page_ids: [page2], since: '2026-08-01', until: '2026-08-02' },
    });
    expect(noGrant.statusCode).toBe(403);

    const crossTenant = await app.inject({
      method: 'POST',
      url: '/api/v1/insights/sync',
      headers: authHeaders(manager),
      payload: { page_ids: [pageB], since: '2026-08-01', until: '2026-08-02' },
    });
    expect(crossTenant.statusCode).toBe(404);

    const tooLong = await app.inject({
      method: 'POST',
      url: '/api/v1/insights/sync',
      headers: authHeaders(manager),
      payload: { page_ids: [page1], since: '2026-01-01', until: '2026-04-01' },
    });
    expect(tooLong.statusCode).toBe(422);
  });

  it('sync-runs is page-grant scoped and cross-tenant safe', async () => {
    const [viewer, manager] = await Promise.all([
      login(emails.viewer, orgSlugA),
      login(emails.manager, orgSlugA),
    ]);
    const visible = await app.inject({
      method: 'GET',
      url: `/api/v1/insights/sync-runs?page_id=${page1}`,
      headers: { cookie: viewer.cookies },
    });
    expect(visible.statusCode).toBe(200);
    expect(visible.json<{ data: Array<{ pageId: string }> }>().data[0]?.pageId).toBe(page1);

    const denied = await app.inject({
      method: 'GET',
      url: `/api/v1/insights/sync-runs?page_id=${page2}`,
      headers: { cookie: manager.cookies },
    });
    expect(denied.statusCode).toBe(403);

    const cross = await app.inject({
      method: 'GET',
      url: `/api/v1/insights/sync-runs?page_id=${pageB}`,
      headers: { cookie: manager.cookies },
    });
    expect(cross.statusCode).toBe(404);
  });
});

interface PagesResponse {
  pages: Array<{
    pageId: string;
    name: string;
    followers: number | null;
    series: Record<string, Array<{ date: string; value: number }>>;
    totals: Record<string, number>;
  }>;
}

interface CompareResponse {
  data: {
    previous: { from: string; to: string };
    rows: Array<{
      pageId: string;
      current: number | null;
      previous: number | null;
      changePercent: number | null;
    }>;
  };
}

async function createUser(email: string, displayName: string) {
  return sys.user.create({ data: { email, passwordHash: await hashPassword(password), displayName } });
}

function createPage(organizationId: string, connectionId: string, providerPageId: string, name: string) {
  return sys.facebookPage.create({
    data: {
      organizationId,
      metaConnectionId: connectionId,
      providerPageId,
      name,
      pageTokenEnc: 'enc:v1:test',
      status: 'active',
      capabilities: { canReadInsights: true },
    },
  });
}

function metric(
  facebookPageId: string,
  metricName: 'followers_count' | 'post_engagements' | 'media_views' | 'media_views_unique',
  period: 'day' | 'lifetime',
  day: string,
  value: number,
) {
  return {
    organizationId: orgA,
    facebookPageId,
    metric: metricName,
    period,
    metricDate: new Date(day + 'T00:00:00.000Z'),
    value: BigInt(value),
  };
}

interface Auth {
  cookies: string;
  csrf: string;
}

async function login(email: string, organizationSlug: string): Promise<Auth> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password, organizationSlug },
  });
  expect(response.statusCode).toBe(200);
  return {
    cookies: cookieHeader(response.headers['set-cookie']),
    csrf: response.json<{ csrfToken: string }>().csrfToken,
  };
}

function authHeaders(auth: Auth) {
  return { cookie: auth.cookies, 'x-csrf-token': auth.csrf };
}

function cookieHeader(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.map((value) => value.split(';', 1)[0]).join('; ');
}
