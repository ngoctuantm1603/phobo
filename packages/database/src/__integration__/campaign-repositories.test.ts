import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext } from '@phobo/shared';
import {
  CampaignGenerationRepository,
  CampaignRepository,
  PublicationRepository,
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

async function generationFor(org: string, campaignId: string, key = 'key-' + randomUUID()) {
  return new CampaignGenerationRepository(tenantCtx(org)).create({
    campaignId,
    planHash: randomUUID().replaceAll('-', ''),
    idempotencyKey: key,
    createdBy: userForOrg.get(org)!,
    publicationCount: 0,
  });
}

async function publicationFor(
  org: string,
  campaignId: string,
  status: 'scheduled' | 'queued' | 'processing' | 'failed_retryable' | 'needs_review',
  offsetMs: number,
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

  it('CampaignGenerationRepository cô lập tenant và unique idempotency key theo organization', async () => {
    const campaignA1 = await campaignFor(A);
    const campaignA2 = await campaignFor(A);
    const campaignB = await campaignFor(B);
    const key = 'idem-' + randomUUID();

    const firstA = await generationFor(A, campaignA1.id, key);
    const firstB = await generationFor(B, campaignB.id, key);
    expect((await new CampaignGenerationRepository(tenantCtx(A)).findByIdempotencyKey(key))?.id).toBe(
      firstA.id,
    );
    expect((await new CampaignGenerationRepository(tenantCtx(B)).findByIdempotencyKey(key))?.id).toBe(
      firstB.id,
    );
    await expect(generationFor(A, campaignA2.id, key)).rejects.toThrow();
    expect(await new CampaignGenerationRepository(tenantCtx(A)).listByCampaign(campaignB.id)).toEqual([]);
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
