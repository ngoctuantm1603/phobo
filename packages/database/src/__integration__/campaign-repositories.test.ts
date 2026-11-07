import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext } from '@phobo/shared';
import {
  CampaignGenerationRepository,
  CampaignRepository,
  PublicationRepository,
  createSystemClient,
  disconnectPrisma,
  withTenantTx,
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
const sys = createSystemClient(systemContext('campaign-repositories-test'));

beforeAll(async () => {
  orgs = await createTestOrgs(2, 'campaign');
  [A, B] = orgs.ids as [string, string];
  for (const org of [A, B]) {
    const user = await createTestUser('campaign-' + org.slice(0, 6));
    users.push(user.id);
    userForOrg.set(org, user.id);

    const connection = await sys.metaConnection.create({
      data: {
        organizationId: org,
        connectedByUserId: user.id,
        providerUserId: 'campaign-user-' + org,
        providerAppId: 'app',
        userTokenEnc: 'enc:v1:test',
      },
    });
    const page = await sys.facebookPage.create({
      data: {
        organizationId: org,
        metaConnectionId: connection.id,
        providerPageId: 'campaign-page-' + org,
        name: 'Campaign Page ' + org,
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

async function campaignFor(org: string, name = 'Campaign ' + randomUUID()) {
  return new CampaignRepository(tenantCtx(org)).create({
    name,
    startsAt: new Date(Date.now() + 60 * 60_000),
    settings: { timezone: 'Asia/Ho_Chi_Minh' },
    createdBy: userForOrg.get(org)!,
  });
}

async function contentFor(org: string) {
  return sys.contentItem.create({
    data: {
      organizationId: org,
      title: 'Campaign content ' + randomUUID(),
      contentType: 'text',
      createdBy: userForOrg.get(org)!,
    },
  });
}

async function publicationFor(
  org: string,
  campaignId: string,
  status: 'scheduled' | 'queued' | 'processing' | 'failed_retryable' | 'needs_review',
  offsetMs: number,
  campaignGenerationId?: string,
) {
  const userId = userForOrg.get(org)!;
  const item = await contentFor(org);
  const version = await sys.contentVersion.create({
    data: {
      organizationId: org,
      contentItemId: item.id,
      versionNo: 1,
      body: 'campaign publication',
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
  const publication = await new PublicationRepository(tenantCtx(org)).createFrozen({
    campaignId,
    campaignGenerationId,
    contentItemId: item.id,
    contentVersionId: version.id,
    approvalId: approval.id,
    facebookPageId: pageForOrg.get(org)!,
    scheduledAt: new Date(Date.now() + offsetMs),
    renderedPayload: {
      content_type: 'text',
      body: 'campaign publication',
      media: [],
      seed_comments: [],
    },
    fingerprint: randomUUID().replaceAll('-', ''),
    createdBy: userId,
  });
  if (status !== 'scheduled') {
    await sys.publication.update({ where: { id: publication.id }, data: { status } });
  }
  return publication;
}

describe('CAMPAIGN-01 database contracts', () => {
  it('CampaignRepository qua tenant isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'Campaign',
      seed: (org) => campaignFor(org),
      readAll: async (org) => (await new CampaignRepository(tenantCtx(org)).list()).data,
      mutate: (org, row) =>
        tenantDb(org)
          .campaign.updateMany({ where: { id: row.id }, data: { name: 'cross-tenant' } })
          .then((result) => result.count),
      createFor: (org, target) =>
        tenantDb(org).campaign.create({
          data: {
            organizationId: target,
            name: 'cross-create',
            startsAt: new Date(Date.now() + 60 * 60_000),
            settings: {},
            createdBy: userForOrg.get(org)!,
          } as never,
        }),
    });
  });

  it('CampaignGenerationRepository giữ Idempotency-Key 24h rồi cho reuse mà không xóa history', async () => {
    const campaignA1 = await campaignFor(A);
    const campaignA2 = await campaignFor(A);
    const campaignB = await campaignFor(B);
    const key = 'idem-' + randomUUID();
    const now = new Date('2026-11-06T00:00:00.000Z');
    const input = {
      campaignId: campaignA1.id,
      planHash: randomUUID().replaceAll('-', ''),
      idempotencyKey: key,
      createdBy: userForOrg.get(A)!,
      publicationCount: 0,
    };
    const repoA = new CampaignGenerationRepository(tenantCtx(A));
    const repoB = new CampaignGenerationRepository(tenantCtx(B));

    const first = await repoA.createIdempotent(input, now);
    expect(first.kind).toBe('created');
    if (first.kind !== 'created') throw new Error('expected created generation');
    const replay = await repoA.createIdempotent(
      { ...input, planHash: randomUUID().replaceAll('-', '') },
      now,
    );
    expect(replay.kind).toBe('replay');
    if (replay.kind !== 'replay') throw new Error('expected replay generation');
    expect(replay.generation.id).toBe(first.generation.id);

    const conflict = await repoA.createIdempotent(
      { ...input, campaignId: campaignA2.id, planHash: randomUUID().replaceAll('-', '') },
      new Date(now.getTime() + 1),
    );
    expect(conflict).toEqual({ kind: 'conflict', campaignId: campaignA1.id });

    const firstB = await repoB.createIdempotent(
      {
        campaignId: campaignB.id,
        planHash: randomUUID().replaceAll('-', ''),
        idempotencyKey: key,
        createdBy: userForOrg.get(B)!,
        publicationCount: 0,
      },
      now,
    );
    expect(firstB.kind).toBe('created');

    const referenced = await publicationFor(A, campaignA1.id, 'scheduled', 70 * 60_000, first.generation.id);
    const afterExpiry = new Date(now.getTime() + 24 * 60 * 60_000 + 1);
    const reused = await repoA.createIdempotent(
      { ...input, campaignId: campaignA2.id, planHash: randomUUID().replaceAll('-', '') },
      afterExpiry,
    );
    expect(reused.kind).toBe('created');
    if (reused.kind !== 'created') throw new Error('expected reused key to create');
    expect(reused.generation.id).not.toBe(first.generation.id);
    expect(await repoA.findByIdempotencyKey(key, afterExpiry)).toMatchObject({ id: reused.generation.id });
    expect(await sys.campaignGeneration.count({ where: { organizationId: A, idempotencyKey: key } })).toBe(2);
    expect(await sys.campaignGeneration.findUnique({ where: { id: first.generation.id } })).not.toBeNull();
    expect(
      (await sys.publication.findUniqueOrThrow({ where: { id: referenced.id } })).campaignGenerationId,
    ).toBe(first.generation.id);
    expect(await new CampaignGenerationRepository(tenantCtx(A)).listByCampaign(campaignB.id)).toEqual([]);
  });

  it('createIdempotent concurrent cùng key chỉ tạo một immutable generation', async () => {
    const campaign = await campaignFor(A);
    const key = 'race-' + randomUUID();
    const now = new Date('2026-11-06T01:00:00.000Z');
    const input = {
      campaignId: campaign.id,
      planHash: randomUUID().replaceAll('-', ''),
      idempotencyKey: key,
      createdBy: userForOrg.get(A)!,
      publicationCount: 0,
    };
    const [left, right] = await Promise.all([
      new CampaignGenerationRepository(tenantCtx(A)).createIdempotent(input, now),
      new CampaignGenerationRepository(tenantCtx(A)).createIdempotent(input, now),
    ]);
    expect([left.kind, right.kind].sort()).toEqual(['created', 'replay']);
    const ids = [left, right]
      .filter(
        (result): result is Extract<typeof result, { kind: 'created' | 'replay' }> =>
          result.kind !== 'conflict',
      )
      .map((result) => result.generation.id);
    expect(new Set(ids).size).toBe(1);
    expect(await sys.campaignGeneration.count({ where: { organizationId: A, idempotencyKey: key } })).toBe(1);
  });

  it('createFrozenIfNoConflict trả null thay vì abort transaction khi exact active schedule đã tồn tại', async () => {
    const campaign = await campaignFor(A);
    const userId = userForOrg.get(A)!;
    const item = await contentFor(A);
    const version = await sys.contentVersion.create({
      data: {
        organizationId: A,
        contentItemId: item.id,
        versionNo: 1,
        body: 'duplicate-safe',
        createdBy: userId,
      },
    });
    const approval = await sys.approval.create({
      data: {
        organizationId: A,
        contentItemId: item.id,
        contentVersionId: version.id,
        decision: 'approved',
        decidedBy: userId,
      },
    });
    const scheduledAt = new Date(Date.now() + 80 * 60_000);
    const input = {
      campaignId: campaign.id,
      contentItemId: item.id,
      contentVersionId: version.id,
      approvalId: approval.id,
      facebookPageId: pageForOrg.get(A)!,
      scheduledAt,
      renderedPayload: {
        content_type: 'text',
        body: 'duplicate-safe',
        media: [],
        seed_comments: [],
      },
      fingerprint: randomUUID().replaceAll('-', ''),
      createdBy: userId,
    };

    await withTenantTx(tenantCtx(A), async (tx) => {
      const repo = new PublicationRepository(tenantCtx(A), tx);
      expect(await repo.createFrozenIfNoConflict(input)).not.toBeNull();
      expect(
        await repo.createFrozenIfNoConflict({ ...input, fingerprint: randomUUID().replaceAll('-', '') }),
      ).toBeNull();
      expect(
        await new CampaignRepository(tenantCtx(A), tx).setStatus(campaign.id, ['draft'], 'active'),
      ).not.toBeNull();
    });
    expect(
      await sys.publication.count({
        where: {
          organizationId: A,
          facebookPageId: input.facebookPageId,
          contentVersionId: input.contentVersionId,
          scheduledAt,
          status: { not: 'cancelled' },
        },
      }),
    ).toBe(1);
    expect((await sys.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe('active');
  });

  it('cross_promo lưu kind/target và phát hiện giới hạn một bài nguồn/đích/ngày', async () => {
    const userId = userForOrg.get(A)!;
    const pageId = pageForOrg.get(A)!;
    const campaign = await new CampaignRepository(tenantCtx(A)).create({
      name: 'Cross promo rate ' + randomUUID(),
      kind: 'cross_promo',
      targetPageId: pageId,
      startsAt: new Date(Date.now() + 60 * 60_000),
      settings: { timezone: 'Asia/Ho_Chi_Minh' },
      createdBy: userId,
    });
    expect(campaign).toMatchObject({ kind: 'cross_promo', targetPageId: pageId });

    const scheduledAt = new Date(Date.now() + 90 * 60_000);
    await publicationFor(A, campaign.id, 'scheduled', 90 * 60_000);
    const repo = new CampaignRepository(tenantCtx(A));
    expect(
      await repo.hasCrossPromoPublicationOnDay({
        targetPageId: pageId,
        sourcePageId: pageId,
        from: new Date(scheduledAt.getTime() - 60 * 60_000),
        toExclusive: new Date(scheduledAt.getTime() + 60 * 60_000),
      }),
    ).toBe(true);
  });

  it('composite FK chặn target/content/generation khác tenant', async () => {
    const campaignA = await campaignFor(A);
    const campaignB = await campaignFor(B);
    const contentB = await contentFor(B);

    await expect(
      tenantDb(A).campaignTarget.create({
        data: {
          organizationId: A,
          campaignId: campaignA.id,
          facebookPageId: pageForOrg.get(B)!,
        },
      }),
    ).rejects.toThrow();

    await expect(
      tenantDb(A).campaignContent.create({
        data: {
          organizationId: A,
          campaignId: campaignA.id,
          contentItemId: contentB.id,
          sortOrder: 0,
        },
      }),
    ).rejects.toThrow();

    await expect(
      tenantDb(A).campaignGeneration.create({
        data: {
          organizationId: A,
          campaignId: campaignB.id,
          planHash: randomUUID().replaceAll('-', ''),
          idempotencyKey: 'cross-' + randomUUID(),
          createdBy: userForOrg.get(A)!,
          publicationCount: 0,
        },
      }),
    ).rejects.toThrow();
  });

  it('pause/resume/cancel campaign chỉ tác động publication scheduled', async () => {
    const campaign = await campaignFor(A);
    const scheduled = await publicationFor(A, campaign.id, 'scheduled', 60 * 60_000);
    const queued = await publicationFor(A, campaign.id, 'queued', 61 * 60_000);
    const processing = await publicationFor(A, campaign.id, 'processing', 62 * 60_000);
    const retryable = await publicationFor(A, campaign.id, 'failed_retryable', 63 * 60_000);
    const needsReview = await publicationFor(A, campaign.id, 'needs_review', 64 * 60_000);
    const publications = new PublicationRepository(tenantCtx(A));
    const campaigns = new CampaignRepository(tenantCtx(A));

    expect(await publications.bulkPause(campaign.id)).toBe(1);
    expect(
      (await sys.publication.findUniqueOrThrow({ where: { id: scheduled.id } })).pausedAt,
    ).not.toBeNull();
    for (const row of [queued, processing, retryable, needsReview]) {
      expect((await sys.publication.findUniqueOrThrow({ where: { id: row.id } })).pausedAt).toBeNull();
    }

    expect(await publications.bulkResume(campaign.id)).toBe(1);
    expect((await sys.publication.findUniqueOrThrow({ where: { id: scheduled.id } })).pausedAt).toBeNull();

    expect(await campaigns.bulkCancelScheduled(campaign.id)).toBe(1);
    expect((await sys.publication.findUniqueOrThrow({ where: { id: scheduled.id } })).status).toBe(
      'cancelled',
    );
    expect((await sys.publication.findUniqueOrThrow({ where: { id: queued.id } })).status).toBe('queued');
    expect((await sys.publication.findUniqueOrThrow({ where: { id: processing.id } })).status).toBe(
      'processing',
    );
    expect((await sys.publication.findUniqueOrThrow({ where: { id: retryable.id } })).status).toBe(
      'failed_retryable',
    );
    expect((await sys.publication.findUniqueOrThrow({ where: { id: needsReview.id } })).status).toBe(
      'needs_review',
    );
  });
});
