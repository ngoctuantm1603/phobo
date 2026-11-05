import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext } from '@phobo/shared';
import {
  ApprovalRepository,
  ContentItemRepository,
  ContentVariantRepository,
  ContentVersionRepository,
  MediaAssetRepository,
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
const mediaForOrg = new Map<string, string>();
const sys = createSystemClient(systemContext('content-repositories-test'));

beforeAll(async () => {
  orgs = await createTestOrgs(2, 'content');
  [A, B] = orgs.ids as [string, string];
  for (const org of [A, B]) {
    const user = await createTestUser('content-' + org.slice(0, 6));
    users.push(user.id);
    userForOrg.set(org, user.id);
    const connection = await sys.metaConnection.create({
      data: {
        organizationId: org,
        connectedByUserId: user.id,
        providerUserId: 'pu-' + org,
        providerAppId: 'app',
        userTokenEnc: 'enc:v1:test',
      },
    });
    const page = await sys.facebookPage.create({
      data: {
        organizationId: org,
        metaConnectionId: connection.id,
        providerPageId: 'pp-' + org,
        name: 'Page ' + org,
        pageTokenEnc: 'enc:v1:test',
      },
    });
    pageForOrg.set(org, page.id);
    const media = await new MediaAssetRepository(tenantCtx(org)).create({
      uploadedBy: user.id,
      kind: 'image',
      storageKey: org + '/content-test.png',
      originalName: 'content-test.png',
      mime: 'image/png',
      sizeBytes: 123n,
      sha256: 'content-' + org,
    });
    await new MediaAssetRepository(tenantCtx(org)).markReady(media.id, { width: 10, height: 10 });
    mediaForOrg.set(org, media.id);
  }
});

afterAll(async () => {
  await orgs.cleanup();
  await deleteTestUsers(users);
  await disconnectPrisma();
});

async function itemFor(org: string) {
  return new ContentItemRepository(tenantCtx(org)).create({
    title: 'Item ' + randomUUID(),
    contentType: 'photo',
    createdBy: userForOrg.get(org)!,
  });
}

async function versionFor(org: string) {
  const item = await itemFor(org);
  const version = await new ContentVersionRepository(tenantCtx(org)).createVersion({
    contentItemId: item.id,
    body: 'caption',
    createdBy: userForOrg.get(org)!,
    mediaIds: [mediaForOrg.get(org)!],
  });
  await new ContentItemRepository(tenantCtx(org)).setCurrentVersion(item.id, version.id);
  return version;
}

describe('CONTENT-01 repositories', () => {
  it('ContentItemRepository qua isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'ContentItem',
      seed: (org) => itemFor(org),
      readAll: async (org) => (await new ContentItemRepository(tenantCtx(org)).list()).data,
      mutate: (org, row) =>
        tenantDb(org)
          .contentItem.updateMany({ where: { id: row.id }, data: { title: 'x' } })
          .then((r) => r.count),
      createFor: (org, target) =>
        tenantDb(org).contentItem.create({
          data: {
            organizationId: target,
            title: 'cross',
            contentType: 'text',
            createdBy: userForOrg.get(org)!,
          } as never,
        }),
    });
  });

  it('ContentVersionRepository qua isolation harness và append-only', async () => {
    await expectTenantIsolation(A, B, {
      model: 'ContentVersion',
      seed: (org) => versionFor(org),
      readAll: (org) => tenantDb(org).contentVersion.findMany(),
      mutate: (org, row) =>
        tenantDb(org)
          .contentVersion.updateMany({ where: { id: row.id }, data: { changeNote: 'cross' } })
          .then((r) => r.count),
      createFor: async (org, target) => {
        const item = await itemFor(org);
        return tenantDb(org).contentVersion.create({
          data: {
            organizationId: target,
            contentItemId: item.id,
            versionNo: 99,
            createdBy: userForOrg.get(org)!,
          } as never,
        });
      },
    });
    const own = await versionFor(A);
    await expect(
      sys.contentVersion.update({ where: { id: own.id }, data: { changeNote: 'blocked' } }),
    ).rejects.toThrow(/append-only/);
  });

  it('ContentVariantRepository qua isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'ContentVariant',
      seed: async (org) => {
        const item = await itemFor(org);
        return new ContentVariantRepository(tenantCtx(org)).upsertForPage({
          contentItemId: item.id,
          facebookPageId: pageForOrg.get(org)!,
          mediaMode: 'inherit',
          createdBy: userForOrg.get(org)!,
        });
      },
      readAll: (org) => tenantDb(org).contentVariant.findMany(),
      mutate: (org, row) =>
        tenantDb(org)
          .contentVariant.deleteMany({ where: { id: row.id } })
          .then((r) => r.count),
      createFor: async (org, target) => {
        const item = await itemFor(org);
        return tenantDb(org).contentVariant.create({
          data: {
            organizationId: target,
            contentItemId: item.id,
            facebookPageId: pageForOrg.get(org)!,
            mediaMode: 'inherit',
            createdBy: userForOrg.get(org)!,
          } as never,
        });
      },
    });
  });

  it('ApprovalRepository qua isolation harness và append-only', async () => {
    await expectTenantIsolation(A, B, {
      model: 'Approval',
      seed: async (org) => {
        const version = await versionFor(org);
        return new ApprovalRepository(tenantCtx(org)).create({
          contentItemId: version.contentItemId,
          contentVersionId: version.id,
          decision: 'approved',
          decidedBy: userForOrg.get(org)!,
        });
      },
      readAll: (org) => tenantDb(org).approval.findMany(),
      mutate: (org, row) =>
        tenantDb(org)
          .approval.updateMany({ where: { id: row.id }, data: { note: 'cross' } })
          .then((r) => r.count),
      createFor: async (org, target) => {
        const version = await versionFor(org);
        return tenantDb(org).approval.create({
          data: {
            organizationId: target,
            contentItemId: version.contentItemId,
            contentVersionId: version.id,
            decision: 'approved',
            decidedBy: userForOrg.get(org)!,
          } as never,
        });
      },
    });
    const version = await versionFor(A);
    const own = await new ApprovalRepository(tenantCtx(A)).create({
      contentItemId: version.contentItemId,
      contentVersionId: version.id,
      decision: 'approved',
      decidedBy: userForOrg.get(A)!,
    });
    await expect(sys.approval.delete({ where: { id: own.id } })).rejects.toThrow(/append-only/);
  });

  it('composite FK chặn media org B gắn version org A', async () => {
    const version = await versionFor(A);
    await expect(
      tenantDb(A).contentVersionMedia.create({
        data: {
          organizationId: A,
          contentVersionId: version.id,
          mediaAssetId: mediaForOrg.get(B)!,
          sortOrder: 0,
        },
      }),
    ).rejects.toThrow();
  });
});
