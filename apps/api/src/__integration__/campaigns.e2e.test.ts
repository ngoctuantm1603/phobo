import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import { createApp } from '../app.js';

const sys = createSystemClient(systemContext('campaign-api-e2e-setup'));
const stamp = Date.now();
const password = 'CAMPAIGN-01-Strong-Password!';
const orgSlugA = `campaign-api-a-${stamp}`;
const orgSlugB = `campaign-api-b-${stamp}`;
const ownerEmail = `campaign-owner-${stamp}@test.local`;
const managerEmail = `campaign-manager-${stamp}@test.local`;
const viewerEmail = `campaign-viewer-${stamp}@test.local`;
const otherOwnerEmail = `campaign-other-owner-${stamp}@test.local`;
// Anchor campaign schedules to tomorrow in Vietnam so this suite never expires.
// Calendar arithmetic is done in UTC on the local date string (DST-free in VN).
const vnToday = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
const vnDay = (offset: number): string =>
  new Date(Date.parse(vnToday + 'T00:00:00.000Z') + offset * 86_400_000).toISOString().slice(0, 10);
const vnStamp = (offset: number, time: string): string => `${vnDay(offset)}T${time}+07:00`;
const startAt = vnStamp(1, '00:00:00');
const endAt = vnStamp(1, '23:59:00');
const settings = {
  timezone: 'Asia/Ho_Chi_Minh',
  schedule: {
    mode: 'fixed_slots' as const,
    slots: ['09:00', '14:00'],
    startAt,
    endAt,
  },
  distribution: 'all_contents_each_page' as const,
  jitterMinutes: 0,
};

let app: Awaited<ReturnType<typeof createApp>>;
let orgA = '';
let orgB = '';
let ownerId = '';
let managerId = '';
let viewerId = '';
let otherOwnerId = '';
let managerMembershipId = '';
let page1 = '';
let page2 = '';
let page3 = '';
let cannotPublishPage = '';
let content1 = '';
let content2 = '';
let mainCampaignId = '';

beforeAll(async () => {
  app = await createApp();
  await app.init();

  const [organizationA, organizationB] = await Promise.all([
    sys.organization.create({ data: { name: 'Campaign API A', slug: orgSlugA } }),
    sys.organization.create({ data: { name: 'Campaign API B', slug: orgSlugB } }),
  ]);
  orgA = organizationA.id;
  orgB = organizationB.id;

  const [owner, manager, viewer, otherOwner] = await Promise.all([
    createUser(ownerEmail, 'Campaign Owner'),
    createUser(managerEmail, 'Campaign Manager'),
    createUser(viewerEmail, 'Campaign Viewer'),
    createUser(otherOwnerEmail, 'Other Campaign Owner'),
  ]);
  ownerId = owner.id;
  managerId = manager.id;
  viewerId = viewer.id;
  otherOwnerId = otherOwner.id;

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
      data: { organizationId: orgB, userId: otherOwnerId, role: 'owner', acceptedAt: new Date() },
    }),
  ]);
  managerMembershipId = memberships[1].id;

  const connection = await sys.metaConnection.create({
    data: {
      organizationId: orgA,
      connectedByUserId: ownerId,
      providerUserId: `campaign-provider-${stamp}`,
      providerAppId: 'test-app',
      userTokenEnc: 'enc:v1:test',
    },
  });
  const pages = await Promise.all([
    createPage(connection.id, 'Campaign Page 1', `campaign-page-1-${stamp}`, true),
    createPage(connection.id, 'Campaign Page 2', `campaign-page-2-${stamp}`, true),
    createPage(connection.id, 'Campaign Page 3', `campaign-page-3-${stamp}`, true),
    createPage(connection.id, 'Campaign Cannot Publish', `campaign-page-no-${stamp}`, false),
  ]);
  [page1, page2, page3, cannotPublishPage] = pages.map((page) => page.id);

  await Promise.all([grantManager(page1), grantManager(cannotPublishPage)]);

  const [first, second] = await Promise.all([
    createApprovedContent('Campaign Content 1', 'Campaign frozen body 1'),
    createApprovedContent('Campaign Content 2', 'Campaign frozen body 2'),
  ]);
  content1 = first.itemId;
  content2 = second.itemId;
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers([ownerId, managerId, viewerId, otherOwnerId]);
  await disconnectPrisma();
});

describe('CAMPAIGN-01 API integration', () => {
  it('preview is read-only and returns deterministic 3x2 plan at VN fixed slots', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    mainCampaignId = await createCampaignThroughApi(owner, 'Main 3x2 campaign');

    const targets = await app.inject({
      method: 'PUT',
      url: `/api/v1/campaigns/${mainCampaignId}/targets`,
      headers: authHeaders(owner),
      payload: { page_ids: [page1, page2, page3], group_ids: [], tag_ids: [] },
    });
    expect(targets.statusCode).toBe(200);
    const contents = await app.inject({
      method: 'PUT',
      url: `/api/v1/campaigns/${mainCampaignId}/contents`,
      headers: authHeaders(owner),
      payload: { content_item_ids: [content1, content2] },
    });
    expect(contents.statusCode).toBe(200);

    const before = await readOnlyCounters(mainCampaignId);
    const first = await preview(owner, mainCampaignId);
    const second = await preview(owner, mainCampaignId);
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    const firstBody = first.json<PreviewResponse>();
    const secondBody = second.json<PreviewResponse>();
    expect(firstBody.plan).toHaveLength(6);
    expect(firstBody.counts).toMatchObject({ pages: 3, contents: 2, planned: 6, excluded: 0 });
    expect(secondBody.plan_hash).toBe(firstBody.plan_hash);
    expect(secondBody.plan).toEqual(firstBody.plan);
    expect(new Set(firstBody.plan.map((item) => item.scheduledAtUtc))).toEqual(
      new Set([
        new Date(vnStamp(1, '09:00:00')).toISOString(),
        new Date(vnStamp(1, '14:00:00')).toISOString(),
      ]),
    );
    expect(await readOnlyCounters(mainCampaignId)).toEqual(before);
  });

  it('generate enforces plan hash + durable campaign key semantics without duplicate publications', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    const previewResponse = await preview(owner, mainCampaignId);
    const current = previewResponse.json<PreviewResponse>();

    const stale = await generate(owner, mainCampaignId, randomUUID(), '0'.repeat(64));
    expect(stale.statusCode).toBe(409);
    expect(
      stale.json<{ error: { code: string; details: { current_plan_hash: string } } }>().error,
    ).toMatchObject({
      code: 'PLAN_CHANGED',
      details: { current_plan_hash: current.plan_hash },
    });

    const key = randomUUID();
    const first = await generate(owner, mainCampaignId, key, current.plan_hash);
    expect(first.statusCode).toBe(201);
    const generated = first.json<GenerationResponse>().data;
    expect(generated).toMatchObject({
      campaignId: mainCampaignId,
      publication_count: 6,
      plan_hash: current.plan_hash,
    });
    expect(
      await sys.campaignGeneration.count({ where: { organizationId: orgA, campaignId: mainCampaignId } }),
    ).toBe(1);
    expect(await sys.publication.count({ where: { organizationId: orgA, campaignId: mainCampaignId } })).toBe(
      6,
    );
    const publicationIds = (
      await sys.publication.findMany({
        where: { organizationId: orgA, campaignId: mainCampaignId },
        select: { id: true },
      })
    ).map((row) => row.id);
    expect(
      await sys.auditLog.count({
        where: { organizationId: orgA, action: 'publication.create', targetId: { in: publicationIds } },
      }),
    ).toBe(6);

    const replay = await generate(owner, mainCampaignId, key, current.plan_hash);
    expect(replay.statusCode).toBe(200);
    expect(replay.json<GenerationResponse>().data).toMatchObject({
      generationId: generated.generationId,
      campaignId: mainCampaignId,
      publication_count: 6,
      replay: true,
    });
    expect(
      await sys.campaignGeneration.count({ where: { organizationId: orgA, campaignId: mainCampaignId } }),
    ).toBe(1);
    expect(await sys.publication.count({ where: { organizationId: orgA, campaignId: mainCampaignId } })).toBe(
      6,
    );

    const otherCampaign = await createCampaignRow('Same-key other campaign', ownerId, [page1], [content1]);
    const reusedForOther = await generate(owner, otherCampaign, key, current.plan_hash);
    expect(reusedForOther.statusCode).toBe(409);
    expect(reusedForOther.json<{ error: { code: string } }>().error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('campaign preview/generate giữ frozen payload video', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    const media = await sys.mediaAsset.create({
      data: {
        organizationId: orgA,
        uploadedBy: ownerId,
        kind: 'video',
        storageKey: orgA + '/campaign-video-' + stamp + '.mp4',
        originalName: 'campaign-video.mp4',
        mime: 'video/mp4',
        sizeBytes: 4096n,
        sha256: 'campaign-video-' + stamp,
        durationMs: 60_000,
        probe: { format: 'mp4', codec: 'h264' },
        status: 'ready',
      },
    });
    const videoContent = await createApprovedVideoContent(media.id);
    const campaignId = await createCampaignRow('Video campaign', ownerId, [page1], [videoContent]);

    const previewResponse = await preview(owner, campaignId);
    expect(previewResponse.statusCode).toBe(201);
    const previewBody = previewResponse.json<PreviewResponse>();
    expect(previewBody.counts).toMatchObject({ pages: 1, contents: 1, planned: 1, excluded: 0 });
    expect(previewBody.plan).toHaveLength(1);

    const generated = await generate(owner, campaignId, randomUUID(), previewBody.plan_hash);
    expect(generated.statusCode).toBe(201);
    expect(generated.json<GenerationResponse>().data.publication_count).toBe(1);

    const publication = await sys.publication.findFirstOrThrow({
      where: { organizationId: orgA, campaignId },
    });
    expect(publication.renderedPayload).toMatchObject({
      content_type: 'video',
      media: [
        {
          media_id: media.id,
          storage_key: media.storageKey,
          sha256: media.sha256,
        },
      ],
    });
  });

  it('reuses an Idempotency-Key only after its 24h lease expires', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    const campaignId = await createCampaignRow('Expired idempotency campaign', ownerId, [], []);
    const previewResponse = await preview(owner, campaignId);
    const planHash = previewResponse.json<PreviewResponse>().plan_hash;
    const key = randomUUID();

    const first = await generate(owner, campaignId, key, planHash);
    expect(first.statusCode).toBe(201);
    const firstGeneration = first.json<GenerationResponse>().data.generationId;
    const activeLease = await sys.idempotencyKey.findFirstOrThrow({
      where: { organizationId: orgA, scope: 'campaign.generate', key },
    });
    expect(activeLease.expiresAt.getTime() - activeLease.createdAt.getTime()).toBeGreaterThanOrEqual(
      23 * 60 * 60 * 1000,
    );

    await sys.idempotencyKey.update({
      where: { id: activeLease.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    const afterExpiry = await generate(owner, campaignId, key, planHash);
    expect(afterExpiry.statusCode).toBe(201);
    expect(afterExpiry.json<GenerationResponse>().data.generationId).not.toBe(firstGeneration);
    expect(await sys.campaignGeneration.count({ where: { organizationId: orgA, campaignId } })).toBe(2);
  });

  it('concurrent campaigns racing the same page/version/slot skip the loser without aborting either generation', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    const raceContent = await createApprovedContent('Campaign race content', 'Race-safe frozen body');
    const raceSettings = {
      ...settings,
      schedule: {
        ...settings.schedule,
        slots: ['09:00'],
        startAt: vnStamp(2, '00:00:00'),
        endAt: vnStamp(2, '23:59:00'),
      },
    };
    const [campaignA, campaignB] = await Promise.all([
      createCampaignRow('Race campaign A', ownerId, [page3], [raceContent.itemId], raceSettings),
      createCampaignRow('Race campaign B', ownerId, [page3], [raceContent.itemId], raceSettings),
    ]);
    const [previewA, previewB] = await Promise.all([preview(owner, campaignA), preview(owner, campaignB)]);
    const hashA = previewA.json<PreviewResponse>().plan_hash;
    const hashB = previewB.json<PreviewResponse>().plan_hash;

    const [generatedA, generatedB] = await Promise.all([
      generate(owner, campaignA, randomUUID(), hashA),
      generate(owner, campaignB, randomUUID(), hashB),
    ]);
    expect(generatedA.statusCode).toBe(201);
    expect(generatedB.statusCode).toBe(201);
    const bodies = [generatedA.json<GenerationResponse>().data, generatedB.json<GenerationResponse>().data];
    expect(bodies.reduce((sum, body) => sum + body.publication_count, 0)).toBe(1);
    expect(bodies.flatMap((body) => body.skipped)).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'DUPLICATE_EXACT' })]),
    );
    expect(
      await sys.publication.count({
        where: {
          organizationId: orgA,
          campaignId: { in: [campaignA, campaignB] },
          contentVersionId: raceContent.versionId,
        },
      }),
    ).toBe(1);
  });

  it('cross_promo renders frozen target variables, recommends sources, enforces daily rate, and reports sparse growth', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    const brand = await sys.brand.create({
      data: {
        organizationId: orgA,
        name: 'Growth Brand ' + stamp,
        slug: 'growth-brand-' + stamp,
      },
    });
    await sys.facebookPage.updateMany({
      where: { id: { in: [page1, page2, page3] } },
      data: { brandId: brand.id },
    });
    await sys.pageMetricSnapshot.createMany({
      data: [
        [vnDay(-14), page1, 90n],
        [vnDay(0), page1, 100n],
        [vnDay(7), page1, 115n],
        [vnDay(14), page1, 130n],
        [vnDay(14), page2, 250n],
        [vnDay(14), page3, 100n],
      ].map(([day, facebookPageId, value]) => ({
        organizationId: orgA,
        facebookPageId: facebookPageId as string,
        metric: 'followers_count' as const,
        period: 'lifetime' as const,
        metricDate: new Date(`${day as string}T00:00:00.000Z`),
        value: value as bigint,
      })),
    });

    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/campaigns',
      headers: authHeaders(owner),
      payload: { name: 'Cross promo draft', kind: 'cross_promo', settings },
    });
    expect(draft.statusCode).toBe(201);
    const campaignId = draft.json<{ data: { id: string; kind: string; targetPageId: string | null } }>().data
      .id;
    expect(draft.json<{ data: { kind: string; targetPageId: string | null } }>().data).toMatchObject({
      kind: 'cross_promo',
      targetPageId: null,
    });

    const sourceBeforeTarget = await app.inject({
      method: 'PUT',
      url: `/api/v1/campaigns/${campaignId}/targets`,
      headers: authHeaders(owner),
      payload: { page_ids: [page2], group_ids: [], tag_ids: [] },
    });
    expect(sourceBeforeTarget.statusCode).toBe(422);

    const setTarget = await app.inject({
      method: 'PATCH',
      url: `/api/v1/campaigns/${campaignId}`,
      headers: authHeaders(owner),
      payload: { target_page_id: page1 },
    });
    expect(setTarget.statusCode).toBe(200);

    const targetAsSource = await app.inject({
      method: 'PUT',
      url: `/api/v1/campaigns/${campaignId}/targets`,
      headers: authHeaders(owner),
      payload: { page_ids: [page1], group_ids: [], tag_ids: [] },
    });
    expect(targetAsSource.statusCode).toBe(422);

    const suggestions = await app.inject({
      method: 'GET',
      url: `/api/v1/campaigns/source-suggestions?target_page_id=${page1}`,
      headers: { cookie: owner.cookies },
    });
    expect(suggestions.statusCode).toBe(200);
    expect(suggestions.json<SourceSuggestionsResponse>()).toMatchObject({
      target: { page_id: page1, followers: 130 },
      data: [expect.objectContaining({ page_id: page2, followers: 250, same_brand: true })],
    });
    expect(suggestions.json<SourceSuggestionsResponse>().data.some((row) => row.page_id === page3)).toBe(
      false,
    );

    const template = await createApprovedContent(
      'Cross promo template',
      'Theo dõi {{target.name}} tại {{target.mention}} {{target.link}}',
    );
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/campaigns/${campaignId}/targets`,
          headers: authHeaders(owner),
          payload: { page_ids: [page2], group_ids: [], tag_ids: [] },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/campaigns/${campaignId}/contents`,
          headers: authHeaders(owner),
          payload: { content_item_ids: [template.itemId] },
        })
      ).statusCode,
    ).toBe(200);

    const previewResponse = await preview(owner, campaignId);
    expect(previewResponse.statusCode).toBe(201);
    const previewBody = previewResponse.json<PreviewResponse>();
    expect(previewBody.plan).toHaveLength(1);
    expect(previewBody.plan[0]?.renderedBody).toContain(`@[campaign-page-1-${stamp}]`);
    expect(previewBody.plan[0]?.renderedBody).toContain(`https://www.facebook.com/campaign-page-1-${stamp}`);

    const generated = await generate(owner, campaignId, randomUUID(), previewBody.plan_hash);
    expect(generated.statusCode).toBe(201);
    expect(generated.json<GenerationResponse>().data.publication_count).toBe(1);
    const publication = await sys.publication.findFirstOrThrow({ where: { campaignId } });
    const frozen = publication.renderedPayload as { body?: string | null };
    expect(frozen.body).toContain(`@[campaign-page-1-${stamp}]`);
    expect(frozen.body).toContain(`https://www.facebook.com/campaign-page-1-${stamp}`);

    await sys.publication.update({
      where: { id: publication.id },
      data: { status: 'published', publishedAt: new Date(vnStamp(1, '09:01:00')) },
    });
    const growth = await app.inject({
      method: 'GET',
      url: `/api/v1/campaigns/${campaignId}/growth`,
      headers: { cookie: owner.cookies },
    });
    expect(growth.statusCode).toBe(200);
    expect(growth.json<GrowthResponse>().data).toMatchObject({
      campaign_id: campaignId,
      target_page_id: page1,
      published_count: 1,
      baseline: { date: vnDay(-13), followers: 90, snapshot_date: vnDay(-14) },
      t0: { date: vnDay(1), followers: 100, snapshot_date: vnDay(0) },
      t7: { date: vnDay(8), followers: 115, snapshot_date: vnDay(7), delta: 15, delta_pct: 15 },
      t14: { date: vnDay(15), followers: 130, snapshot_date: vnDay(14), delta: 30, delta_pct: 30 },
    });

    const viewer = await login(viewerEmail, orgSlugA);
    const viewerGrowth = () =>
      app.inject({
        method: 'GET',
        url: `/api/v1/campaigns/${campaignId}/growth`,
        headers: { cookie: viewer.cookies },
      });
    expect((await viewerGrowth()).statusCode).toBe(403);
    const viewerMembership = await sys.membership.findFirstOrThrow({
      where: { organizationId: orgA, userId: viewerId },
    });
    const viewerGrant = await sys.pageGrant.create({
      data: {
        organizationId: orgA,
        membershipId: viewerMembership.id,
        facebookPageId: page1,
        permissions: ['analytics'],
        grantedBy: ownerId,
      },
    });
    expect((await viewerGrowth()).statusCode).toBe(200);
    await sys.pageGrant.update({ where: { id: viewerGrant.id }, data: { permissions: ['view'] } });
    expect((await viewerGrowth()).statusCode).toBe(200);
    const manager = await login(managerEmail, orgSlugA);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/campaigns/${campaignId}/growth`,
          headers: { cookie: manager.cookies },
        })
      ).statusCode,
    ).toBe(200);

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/campaigns',
      headers: authHeaders(owner),
      payload: {
        name: 'Cross promo rate duplicate',
        kind: 'cross_promo',
        target_page_id: page1,
        settings,
      },
    });
    expect(second.statusCode).toBe(201);
    const secondId = second.json<{ data: { id: string } }>().data.id;
    await app.inject({
      method: 'PUT',
      url: `/api/v1/campaigns/${secondId}/targets`,
      headers: authHeaders(owner),
      payload: { page_ids: [page2], group_ids: [], tag_ids: [] },
    });
    await app.inject({
      method: 'PUT',
      url: `/api/v1/campaigns/${secondId}/contents`,
      headers: authHeaders(owner),
      payload: { content_item_ids: [template.itemId] },
    });
    const secondPreview = (await preview(owner, secondId)).json<PreviewResponse>();
    expect(secondPreview.warnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'CROSS_PROMO_RATE', pageId: page2 })]),
    );
    const limited = await generate(owner, secondId, randomUUID(), secondPreview.plan_hash);
    expect(limited.statusCode).toBe(422);
    expect(limited.json<{ error: { code: string } }>().error.code).toBe('CROSS_PROMO_RATE');
  });

  it('enforces campaign.manage and filters manager targets by publish grant/capability; cross-tenant is 404', async () => {
    const [viewer, manager, otherOwner] = await Promise.all([
      login(viewerEmail, orgSlugA),
      login(managerEmail, orgSlugA),
      login(otherOwnerEmail, orgSlugB),
    ]);
    const forbidden = await preview(viewer, mainCampaignId);
    expect(forbidden.statusCode).toBe(403);

    const managerCampaign = await createCampaignRow(
      'Manager filtered campaign',
      managerId,
      [page1, page2, cannotPublishPage],
      [content1],
    );
    const managerPreview = await preview(manager, managerCampaign);
    expect(managerPreview.statusCode).toBe(201);
    const filtered = managerPreview.json<PreviewResponse>();
    expect(filtered.plan).toHaveLength(1);
    expect(filtered.plan[0]?.pageId).toBe(page1);
    expect(filtered.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'PAGE_PUBLISH_FORBIDDEN', pageId: page2 }),
        expect.objectContaining({ code: 'PAGE_CANNOT_PUBLISH', pageId: cannotPublishPage }),
      ]),
    );

    const crossTenant = await app.inject({
      method: 'GET',
      url: `/api/v1/campaigns/${mainCampaignId}`,
      headers: { cookie: otherOwner.cookies },
    });
    expect(crossTenant.statusCode).toBe(404);
  });

  it('bulk pause/resume/cancel touches only scheduled publications and reports skipped work', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    const pause = await mutateCampaign(owner, mainCampaignId, 'pause');
    expect(pause.statusCode).toBe(201);
    expect(pause.json<{ details: { affected: number; skipped: number } }>().details).toMatchObject({
      affected: 6,
      skipped: 0,
    });
    expect(
      await sys.publication.count({ where: { campaignId: mainCampaignId, pausedAt: { not: null } } }),
    ).toBe(6);

    const resume = await mutateCampaign(owner, mainCampaignId, 'resume');
    expect(resume.statusCode).toBe(201);
    expect(resume.json<{ details: { affected: number; skipped: number } }>().details).toMatchObject({
      affected: 6,
      skipped: 0,
    });
    expect(await sys.publication.count({ where: { campaignId: mainCampaignId, pausedAt: null } })).toBe(6);

    const processing = await sys.publication.findFirstOrThrow({ where: { campaignId: mainCampaignId } });
    await sys.publication.update({ where: { id: processing.id }, data: { status: 'processing' } });
    const alreadyFinal = await sys.publication.findFirstOrThrow({
      where: { campaignId: mainCampaignId, id: { not: processing.id } },
    });
    await sys.publication.update({
      where: { id: alreadyFinal.id },
      data: { status: 'published', publishedAt: new Date(), providerPostId: `already-final-${stamp}` },
    });
    const cancel = await mutateCampaign(owner, mainCampaignId, 'cancel');
    expect(cancel.statusCode).toBe(201);
    expect(cancel.json<{ details: { affected: number; skipped: number } }>().details).toMatchObject({
      affected: 4,
      skipped: 1,
    });
    expect((await sys.publication.findUniqueOrThrow({ where: { id: processing.id } })).status).toBe(
      'processing',
    );
    expect(await sys.publication.count({ where: { campaignId: mainCampaignId, status: 'cancelled' } })).toBe(
      4,
    );
    expect((await sys.campaign.findUniqueOrThrow({ where: { id: mainCampaignId } })).status).toBe(
      'cancelled',
    );
  });

  it('publication final hook completes campaign and emits event without opening progress', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    const hookSettings = {
      ...settings,
      schedule: {
        ...settings.schedule,
        slots: ['11:00', '12:00'],
        startAt: vnStamp(3, '00:00:00'),
        endAt: vnStamp(3, '23:59:00'),
      },
    };
    const campaignId = await createCampaignRow(
      'Publication final hook campaign',
      ownerId,
      [page1],
      [content1, content2],
      hookSettings,
    );
    const plan = (await preview(owner, campaignId)).json<PreviewResponse>();
    const generated = await generate(owner, campaignId, randomUUID(), plan.plan_hash);
    expect(generated.statusCode).toBe(201);
    const publications = await sys.publication.findMany({
      where: { campaignId },
      orderBy: { scheduledAt: 'asc' },
    });
    expect(publications).toHaveLength(2);
    await sys.publication.update({
      where: { id: publications[0]!.id },
      data: { status: 'published', publishedAt: new Date(), providerPostId: `hook-published-${stamp}` },
    });

    const cancelled = await app.inject({
      method: 'POST',
      url: `/api/v1/publications/${publications[1]!.id}/cancel`,
      headers: authHeaders(owner),
    });
    expect(cancelled.statusCode).toBe(201);
    expect((await sys.campaign.findUniqueOrThrow({ where: { id: campaignId } })).status).toBe('completed');
    expect(
      await sys.domainEvent.count({
        where: { organizationId: orgA, type: 'campaign.completed', aggregateId: campaignId },
      }),
    ).toBe(1);
  });

  it('progress lazily completes an active campaign once all publications are final', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    const campaignId = await createCampaignRow('Progress campaign', ownerId, [page1], [content1], {
      ...settings,
      // A previous test generated the same Page/Content at 09:00; progress needs
      // a distinct slot, otherwise duplicate suppression correctly skips it.
      schedule: { ...settings.schedule, slots: ['10:00'] },
    });
    const previewResponse = await preview(owner, campaignId);
    const planned = previewResponse.json<PreviewResponse>();
    expect(planned.plan).toHaveLength(1);
    const generated = await generate(owner, campaignId, randomUUID(), planned.plan_hash);
    expect(generated.statusCode).toBe(201);

    const publication = await sys.publication.findFirstOrThrow({ where: { campaignId } });
    const publishedAt = new Date(vnStamp(1, '09:01:00'));
    await sys.publication.update({
      where: { id: publication.id },
      data: { status: 'published', publishedAt, providerPostId: `provider-${stamp}` },
    });

    const progress = await app.inject({
      method: 'GET',
      url: `/api/v1/campaigns/${campaignId}/progress`,
      headers: { cookie: owner.cookies },
    });
    expect(progress.statusCode).toBe(200);
    expect(progress.json<ProgressResponse>().data).toMatchObject({
      campaignId,
      status: 'completed',
      counts: { published: 1 },
      total: 1,
      nextScheduledAt: null,
      lastPublishedAt: publishedAt.toISOString(),
    });
    expect(
      await sys.domainEvent.count({
        where: { organizationId: orgA, aggregateId: campaignId, type: 'campaign.completed' },
      }),
    ).toBe(1);

    const repeated = await app.inject({
      method: 'GET',
      url: `/api/v1/campaigns/${campaignId}/progress`,
      headers: { cookie: owner.cookies },
    });
    expect(repeated.statusCode).toBe(200);
    expect(
      await sys.domainEvent.count({
        where: { organizationId: orgA, aggregateId: campaignId, type: 'campaign.completed' },
      }),
    ).toBe(1);
  });

  it('defaults omitted campaign timezone from organization and rejects an invalid explicit timezone', async () => {
    const owner = await login(ownerEmail, orgSlugA);
    await sys.organization.update({ where: { id: orgA }, data: { timezone: 'Asia/Tokyo' } });
    try {
      const withoutTimezone = {
        schedule: settings.schedule,
        distribution: settings.distribution,
        jitterMinutes: settings.jitterMinutes,
      };
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/campaigns',
        headers: authHeaders(owner),
        payload: { name: 'Organization timezone campaign', settings: withoutTimezone },
      });
      expect(created.statusCode).toBe(201);
      expect(created.json<{ data: { settings: { timezone: string } } }>().data.settings.timezone).toBe(
        'Asia/Tokyo',
      );

      const invalid = await app.inject({
        method: 'POST',
        url: '/api/v1/campaigns',
        headers: authHeaders(owner),
        payload: { name: 'Invalid timezone campaign', settings: { ...settings, timezone: 'Mars/Olympus' } },
      });
      expect(invalid.statusCode).toBe(422);
      expect(invalid.json<{ error: { code: string } }>().error.code).toBe('VALIDATION');
    } finally {
      await sys.organization.update({ where: { id: orgA }, data: { timezone: 'Asia/Ho_Chi_Minh' } });
    }
  });
});

interface PreviewResponse {
  plan: Array<{
    pageId: string;
    contentItemId: string;
    scheduledAtUtc: string;
    versionId: string;
    approvalId: string;
    renderedBody?: string | null;
    renderedLink?: string | null;
  }>;
  warnings: Array<{ code: string; pageId?: string; contentId?: string }>;
  excluded: Array<{ code: string; pageId?: string; contentId?: string }>;
  plan_hash: string;
  counts: { pages: number; contents: number; planned: number; excluded: number; warnings: number };
}

interface SourceSuggestionsResponse {
  target: { page_id: string; followers: number | null };
  data: Array<{ page_id: string; followers: number | null; same_brand: boolean }>;
}

interface GrowthResponse {
  data: {
    campaign_id: string;
    target_page_id: string;
    published_count: number;
    baseline: { date: string; followers: number | null; snapshot_date: string | null };
    t0: { date: string; followers: number | null; snapshot_date: string | null };
    t7: {
      date: string;
      followers: number | null;
      snapshot_date: string | null;
      delta: number | null;
      delta_pct: number | null;
    };
    t14: {
      date: string;
      followers: number | null;
      snapshot_date: string | null;
      delta: number | null;
      delta_pct: number | null;
    };
  };
}

interface GenerationResponse {
  data: {
    generationId: string;
    campaignId: string;
    publication_count: number;
    plan_hash: string;
    skipped: unknown[];
    createdAt: string;
    replay?: true;
  };
}

interface ProgressResponse {
  data: {
    campaignId: string;
    status: string;
    counts: Record<string, number>;
    total: number;
    nextScheduledAt: string | null;
    lastPublishedAt: string | null;
  };
}

async function createUser(email: string, displayName: string) {
  return sys.user.create({ data: { email, passwordHash: await hashPassword(password), displayName } });
}

function createPage(connectionId: string, name: string, providerPageId: string, canPublish: boolean) {
  return sys.facebookPage.create({
    data: {
      organizationId: orgA,
      metaConnectionId: connectionId,
      providerPageId,
      name,
      pageTokenEnc: 'enc:v1:test',
      status: 'active',
      capabilities: { canPublish },
    },
  });
}

function grantManager(facebookPageId: string) {
  return sys.pageGrant.create({
    data: {
      organizationId: orgA,
      membershipId: managerMembershipId,
      facebookPageId,
      permissions: ['view', 'publish'],
      grantedBy: ownerId,
    },
  });
}

async function createApprovedContent(title: string, body: string) {
  const item = await sys.contentItem.create({
    data: {
      organizationId: orgA,
      title,
      contentType: 'text',
      status: 'draft',
      createdBy: ownerId,
    },
  });
  const version = await sys.contentVersion.create({
    data: {
      organizationId: orgA,
      contentItemId: item.id,
      versionNo: 1,
      body,
      linkUrl: `https://example.test/${item.id}`,
      seedComments: [],
      createdBy: ownerId,
    },
  });
  await sys.contentItem.update({
    where: { id: item.id },
    data: { currentVersionId: version.id, status: 'approved' },
  });
  const approval = await sys.approval.create({
    data: {
      organizationId: orgA,
      contentItemId: item.id,
      contentVersionId: version.id,
      decision: 'approved',
      decidedBy: ownerId,
    },
  });
  return { itemId: item.id, versionId: version.id, approvalId: approval.id };
}

async function createApprovedVideoContent(mediaAssetId: string): Promise<string> {
  const item = await sys.contentItem.create({
    data: {
      organizationId: orgA,
      title: 'Campaign video ' + mediaAssetId,
      contentType: 'video',
      status: 'draft',
      createdBy: ownerId,
    },
  });
  const version = await sys.contentVersion.create({
    data: {
      organizationId: orgA,
      contentItemId: item.id,
      versionNo: 1,
      body: 'Campaign video body',
      linkUrl: null,
      seedComments: [],
      createdBy: ownerId,
    },
  });
  await sys.contentVersionMedia.create({
    data: {
      organizationId: orgA,
      contentVersionId: version.id,
      mediaAssetId,
      sortOrder: 0,
    },
  });
  await sys.contentItem.update({
    where: { id: item.id },
    data: { currentVersionId: version.id, status: 'approved' },
  });
  await sys.approval.create({
    data: {
      organizationId: orgA,
      contentItemId: item.id,
      contentVersionId: version.id,
      decision: 'approved',
      decidedBy: ownerId,
    },
  });
  return item.id;
}

async function createCampaignThroughApi(auth: Auth, name: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/campaigns',
    headers: authHeaders(auth),
    payload: { name, settings },
  });
  expect(response.statusCode).toBe(201);
  return response.json<{ data: { id: string } }>().data.id;
}

async function createCampaignRow(
  name: string,
  createdBy: string,
  pages: string[],
  contents: string[],
  campaignSettings: typeof settings = settings,
): Promise<string> {
  const campaign = await sys.campaign.create({
    data: {
      organizationId: orgA,
      name,
      createdBy,
      startsAt: new Date(campaignSettings.schedule.startAt),
      endsAt: campaignSettings.schedule.endAt ? new Date(campaignSettings.schedule.endAt) : null,
      settings: campaignSettings,
    },
  });
  if (pages.length) {
    await sys.campaignTarget.createMany({
      data: pages.map((facebookPageId) => ({
        organizationId: orgA,
        campaignId: campaign.id,
        facebookPageId,
      })),
    });
  }
  if (contents.length) {
    await sys.campaignContent.createMany({
      data: contents.map((contentItemId, sortOrder) => ({
        organizationId: orgA,
        campaignId: campaign.id,
        contentItemId,
        sortOrder,
      })),
    });
  }
  return campaign.id;
}

async function readOnlyCounters(campaignId: string) {
  const [generations, publications, audits] = await Promise.all([
    sys.campaignGeneration.count({ where: { organizationId: orgA, campaignId } }),
    sys.publication.count({ where: { organizationId: orgA, campaignId } }),
    sys.auditLog.count({ where: { organizationId: orgA, targetId: campaignId } }),
  ]);
  return { generations, publications, audits };
}

function preview(auth: Auth, campaignId: string) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/campaigns/${campaignId}/preview`,
    headers: authHeaders(auth),
  });
}

function generate(auth: Auth, campaignId: string, idempotencyKey: string, planHash: string) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/campaigns/${campaignId}/generate`,
    headers: { ...authHeaders(auth), 'idempotency-key': idempotencyKey },
    payload: { plan_hash: planHash },
  });
}

function mutateCampaign(auth: Auth, campaignId: string, action: 'pause' | 'resume' | 'cancel') {
  return app.inject({
    method: 'POST',
    url: `/api/v1/campaigns/${campaignId}/${action}`,
    headers: authHeaders(auth),
  });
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
