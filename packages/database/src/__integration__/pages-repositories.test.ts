import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  FacebookPageRepository,
  MetaConnectionRepository,
  PageGrantRepository,
  PageGroupRepository,
  PageTagRepository,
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
import { systemContext } from '@phobo/shared';

const sys = createSystemClient(systemContext('pages-repositories-test'));
let orgs: TestOrgs;
let A = '';
let B = '';
const userIds: string[] = [];

beforeAll(async () => {
  orgs = await createTestOrgs(2, 'pages-repos');
  [A, B] = orgs.ids;
});

afterAll(async () => {
  await orgs.cleanup();
  await deleteTestUsers(userIds);
  await disconnectPrisma();
});

describe('PAGES-01 repository tenant isolation', () => {
  it('PageGroupRepository qua isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'PageGroup',
      seed: (organizationId) =>
        new PageGroupRepository(tenantCtx(organizationId)).create({
          name: 'group-' + randomUUID(),
        }),
      readAll: (organizationId) => new PageGroupRepository(tenantCtx(organizationId)).list(),
      mutate: (organizationId, row) => new PageGroupRepository(tenantCtx(organizationId)).delete(row.id),
    });
  });

  it('PageTagRepository qua isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'PageTag',
      seed: (organizationId) =>
        new PageTagRepository(tenantCtx(organizationId)).create('tag-' + randomUUID()),
      readAll: (organizationId) => new PageTagRepository(tenantCtx(organizationId)).list(),
      mutate: (organizationId, row) => new PageTagRepository(tenantCtx(organizationId)).delete(row.id),
    });
  });

  it('page_group_members và page_tag_links qua isolation harness', async () => {
    const pageByOrg = new Map<string, Awaited<ReturnType<typeof seedPage>>>();
    const groupByOrg = new Map<string, Awaited<ReturnType<PageGroupRepository['create']>>>();
    const tagByOrg = new Map<string, Awaited<ReturnType<PageTagRepository['create']>>>();
    for (const organizationId of [A, B]) {
      pageByOrg.set(organizationId, await seedPage(organizationId));
      groupByOrg.set(
        organizationId,
        await new PageGroupRepository(tenantCtx(organizationId)).create({
          name: 'links-group-' + organizationId,
        }),
      );
      tagByOrg.set(
        organizationId,
        await new PageTagRepository(tenantCtx(organizationId)).create('links-tag-' + organizationId),
      );
    }

    await expectTenantIsolation(A, B, {
      model: 'PageGroupMember',
      seed: async (organizationId) =>
        tenantDb(organizationId).pageGroupMember.create({
          data: {
            organizationId,
            pageGroupId: groupByOrg.get(organizationId)!.id,
            facebookPageId: pageByOrg.get(organizationId)!.id,
          },
        }),
      readAll: (organizationId) => tenantDb(organizationId).pageGroupMember.findMany(),
      mutate: (organizationId, row) =>
        tenantDb(organizationId)
          .pageGroupMember.deleteMany({
            where: {
              pageGroupId: row.pageGroupId,
              facebookPageId: row.facebookPageId,
            },
          })
          .then((result) => result.count),
    });

    await expectTenantIsolation(A, B, {
      model: 'PageTagLink',
      seed: async (organizationId) =>
        tenantDb(organizationId).pageTagLink.create({
          data: {
            organizationId,
            pageTagId: tagByOrg.get(organizationId)!.id,
            facebookPageId: pageByOrg.get(organizationId)!.id,
          },
        }),
      readAll: (organizationId) => tenantDb(organizationId).pageTagLink.findMany(),
      mutate: (organizationId, row) =>
        tenantDb(organizationId)
          .pageTagLink.deleteMany({
            where: {
              pageTagId: row.pageTagId,
              facebookPageId: row.facebookPageId,
            },
          })
          .then((result) => result.count),
    });
  });

  it('composite FK chặn group/tag org A gắn Page org B', async () => {
    const pageB = await seedPage(B);
    const groupA = await new PageGroupRepository(tenantCtx(A)).create({ name: 'cross-' + randomUUID() });
    const tagA = await new PageTagRepository(tenantCtx(A)).create('cross-' + randomUUID());
    await expect(
      sys.pageGroupMember.create({
        data: { organizationId: A, pageGroupId: groupA.id, facebookPageId: pageB.id },
      }),
    ).rejects.toThrow();
    await expect(
      sys.pageTagLink.create({
        data: { organizationId: A, pageTagId: tagA.id, facebookPageId: pageB.id },
      }),
    ).rejects.toThrow();
  });

  it('replace members/tags và resolveTargets chỉ trả active canPublish', async () => {
    const ctx = tenantCtx(A);
    const page = await seedPage(A, { canPublish: true });
    const notPublish = await seedPage(A, { canPublish: false });
    const group = await new PageGroupRepository(ctx).create({ name: 'target-' + randomUUID() });
    const tag = await new PageTagRepository(ctx).create('target-' + randomUUID());
    expect(
      await new PageGroupRepository(ctx).replaceMembers(group.id, [page.id, notPublish.id]),
    ).toHaveLength(2);
    expect(await new PageTagRepository(ctx).replaceTagsForPage(page.id, [tag.id])).toEqual([tag.id]);
    expect(await new FacebookPageRepository(ctx).resolveTargets({ groupIds: [group.id] })).toEqual([page.id]);
    expect(await new FacebookPageRepository(ctx).resolveTargets({ tagIds: [tag.id] })).toEqual([page.id]);
  });

  it('replaceForPage upsert giữ grantedBy/createdAt của grant cũ và chỉ xóa grant bị bỏ', async () => {
    const ctx = tenantCtx(A);
    const page = await seedPage(A);
    const [firstUser, secondUser] = await Promise.all([
      createTestUser('page-grant-first'),
      createTestUser('page-grant-second'),
    ]);
    userIds.push(firstUser.id, secondUser.id);
    const [firstMembership, secondMembership] = await Promise.all([
      sys.membership.create({
        data: { organizationId: A, userId: firstUser.id, role: 'manager', acceptedAt: new Date() },
      }),
      sys.membership.create({
        data: { organizationId: A, userId: secondUser.id, role: 'viewer', acceptedAt: new Date() },
      }),
    ]);
    const firstGranter = randomUUID();
    const secondGranter = randomUUID();
    const repo = new PageGrantRepository(ctx);
    const initial = await repo.replaceForPage(
      page.id,
      [
        { membershipId: firstMembership.id, permissions: ['view'] },
        { membershipId: secondMembership.id, permissions: ['view'] },
      ],
      firstGranter,
    );
    const preserved = initial.find((row) => row.membershipId === firstMembership.id)!;
    await new Promise((resolve) => setTimeout(resolve, 5));

    const updated = await repo.replaceForPage(
      page.id,
      [{ membershipId: firstMembership.id, permissions: ['view', 'analytics'] }],
      secondGranter,
    );
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      membershipId: firstMembership.id,
      permissions: ['view', 'analytics'],
      grantedBy: firstGranter,
    });
    expect(updated[0]!.createdAt.getTime()).toBe(preserved.createdAt.getTime());
    expect(updated[0]!.updatedAt.getTime()).toBeGreaterThanOrEqual(preserved.updatedAt.getTime());
    expect(
      await sys.pageGrant.count({ where: { facebookPageId: page.id, membershipId: secondMembership.id } }),
    ).toBe(0);
  });
});

async function seedPage(
  organizationId: string,
  capabilities: { canPublish: boolean } = { canPublish: true },
) {
  const ctx = tenantCtx(organizationId);
  const connection = await new MetaConnectionRepository(ctx).create({
    connectedByUserId: randomUUID(),
    providerUserId: 'provider-' + randomUUID(),
    providerAppId: 'test-app',
    userTokenEnc: 'enc:test',
  });
  return new FacebookPageRepository(ctx).create({
    metaConnectionId: connection.id,
    providerPageId: 'page-' + randomUUID(),
    name: 'Page ' + randomUUID(),
    pageTokenEnc: 'enc:page',
    capabilities: {
      canPublish: capabilities.canPublish,
      canReadInsights: true,
      canManageEngagement: true,
      checkedAt: new Date().toISOString(),
    },
  });
}
