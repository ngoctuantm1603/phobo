/* eslint-disable no-restricted-imports -- integration fixture setup needs direct DB test helpers */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { createSystemClient, disconnectPrisma, FeatureFlagRepository } from '@phobo/database';
import {
  createTestOrgs,
  createTestUser,
  deleteTestUsers,
  tenantCtx,
  type TestOrgs,
} from '@phobo/database/testing';
import { DEFAULT_META_CONFIG, GraphMetaAdapter } from '@phobo/meta-adapter';
import { systemContext } from '@phobo/shared';
import { processInsightsSync } from './insights-sync.js';
import type { ProcessorContext } from './registry.js';

const sys = createSystemClient(systemContext('insights-fix-integration'));
let orgs: TestOrgs;
let orgId: string;
let userId: string;
let pageId: string;
const providerPageId = 'insights-' + randomUUID();

beforeAll(async () => {
  orgs = await createTestOrgs(1, 'insights-fix');
  orgId = orgs.ids[0]!;
  userId = (await createTestUser(providerPageId)).id;
  const connection = await sys.metaConnection.create({
    data: {
      organizationId: orgId,
      connectedByUserId: userId,
      providerUserId: providerPageId,
      providerAppId: 'app',
      userTokenEnc: 'enc:v1:test',
    },
  });
  pageId = (
    await sys.facebookPage.create({
      data: {
        organizationId: orgId,
        metaConnectionId: connection.id,
        providerPageId,
        name: 'Insights test',
        pageTokenEnc: 'enc:v1:test',
        capabilities: { canReadInsights: true },
      },
    })
  ).id;
  await new FeatureFlagRepository(tenantCtx(orgId)).set('insights_sync', true);
});

afterAll(async () => {
  await orgs?.cleanup();
  if (userId) await deleteTestUsers([userId]);
  await disconnectPrisma();
});

describe('INSIGHTS-FIX-01 worker persistence', () => {
  it('persists follower snapshot and valid metrics, marks run partial for invalid metric', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith('/insights')) return Response.json({ followers_count: 41 });
      const metric = url.searchParams.get('metric')!;
      expect(metric).not.toContain('followers_count');
      if (metric.includes('page_media_view'))
        return Response.json(
          {
            error: { code: 100, message: 'The value must be a valid insights metric' },
          },
          { status: 400 },
        );
      return Response.json({ data: [{ name: metric, period: 'day', values: [{ value: 9 }] }] });
    });
    const adapter = new GraphMetaAdapter(
      { ...DEFAULT_META_CONFIG, appId: 'test', appSecret: 'test' },
      { fetch: mockFetch },
    );
    const ctx = {
      adapter,
      secrets: { reveal: vi.fn(async () => 'fake-token') },
      systemDb: { organizations: { findById: async () => ({ timezone: 'Asia/Ho_Chi_Minh' }) } },
      logger: pino({ level: 'silent' }),
    } as unknown as ProcessorContext;
    await processInsightsSync(
      {
        outboxId: randomUUID(),
        organizationId: orgId,
        kind: 'insights_sync',
        aggregateId: pageId,
        generation: 1,
        payload: { pageId, since: '2026-11-01', until: '2026-11-02' },
      },
      ctx,
    );
    expect(mockFetch).toHaveBeenCalledTimes(5);
    const run = await sys.insightSyncRun.findFirstOrThrow({ where: { facebookPageId: pageId } });
    expect(run).toMatchObject({ status: 'ok', error: 'PARTIAL_METRICS' });
    const rows = await sys.pageMetricSnapshot.findMany({ where: { facebookPageId: pageId } });
    expect(rows.map((row) => row.metric).sort()).toEqual([
      'followers_count',
      'media_views_unique',
      'post_engagements',
    ]);
  });
});
