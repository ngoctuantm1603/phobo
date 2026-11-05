import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext } from '@phobo/shared';
import {
  FacebookPageRepository,
  MembershipRepository,
  MetaConnectionRepository,
  PageGrantRepository,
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

const sys = createSystemClient(systemContext('rbac-repositories-test'));
let orgs: TestOrgs;
let A = '';
let B = '';
const users: string[] = [];
const memberships = new Map<string, { id: string; userId: string }>();

beforeAll(async () => {
  orgs = await createTestOrgs(2, 'rbac');
  [A, B] = orgs.ids as [string, string];
});

afterAll(async () => {
  await orgs.cleanup();
  await deleteTestUsers(users);
  await disconnectPrisma();
});

async function membershipFor(org: string) {
  const cached = memberships.get(org);
  if (cached) return cached;
  const user = await createTestUser('rbac-' + org.slice(0, 6));
  users.push(user.id);
  const membership = await new MembershipRepository(tenantCtx(org)).create({
    userId: user.id,
    role: 'manager',
    acceptedAt: new Date(),
  });
  const value = { id: membership.id, userId: user.id };
  memberships.set(org, value);
  return value;
}

async function metaFor(org: string) {
  const member = await membershipFor(org);
  return new MetaConnectionRepository(tenantCtx(org)).create({
    connectedByUserId: member.userId,
    providerUserId: 'provider-' + org + '-' + Date.now() + '-' + Math.random(),
    providerAppId: 'test-app',
    userTokenEnc: '',
  });
}

async function pageFor(org: string) {
  const meta = await metaFor(org);
  return new FacebookPageRepository(tenantCtx(org)).create({
    metaConnectionId: meta.id,
    providerPageId: 'page-' + org + '-' + Date.now() + '-' + Math.random(),
    name: 'Page ' + org,
    pageTokenEnc: '',
  });
}

describe('RBAC-01 repository tenant isolation', () => {
  it('MetaConnectionRepository qua isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'MetaConnection',
      seed: (org) => metaFor(org),
      readAll: async (org) => (await new MetaConnectionRepository(tenantCtx(org)).list()).data,
      mutate: async (org, row) =>
        (await new MetaConnectionRepository(tenantCtx(org)).setStatus(row.id, 'revoked')) ? 1 : 0,
      createFor: async (org, target) => {
        const member = await membershipFor(org);
        return tenantDb(org).metaConnection.create({
          data: {
            organizationId: target,
            connectedByUserId: member.userId,
            providerUserId: 'cross',
            providerAppId: 'test-app',
            userTokenEnc: '',
          } as never,
        });
      },
    });
  });

  it('FacebookPageRepository qua isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'FacebookPage',
      seed: (org) => pageFor(org),
      readAll: async (org) => (await new FacebookPageRepository(tenantCtx(org)).list()).data,
      mutate: async (org, row) =>
        (await new FacebookPageRepository(tenantCtx(org)).archive(row.id)) ? 1 : 0,
      createFor: async (org, target) => {
        const meta = await metaFor(org);
        return tenantDb(org).facebookPage.create({
          data: {
            organizationId: target,
            metaConnectionId: meta.id,
            providerPageId: 'cross-' + Date.now(),
            name: 'cross',
            pageTokenEnc: '',
          } as never,
        });
      },
    });
  });

  it('Meta/Facebook repository methods dùng chung tenant transaction', async () => {
    const ctx = tenantCtx(A);
    const member = await membershipFor(A);
    const providerUserId = 'provider-tx-' + Date.now();
    const providerPageId = 'page-tx-' + Date.now();
    await withTenantTx(ctx, async (tx) => {
      const metas = new MetaConnectionRepository(ctx, tx);
      const pages = new FacebookPageRepository(ctx, tx);
      const meta = await metas.create({
        connectedByUserId: member.userId,
        providerUserId,
        providerAppId: 'test-app',
        userTokenEnc: '',
      });
      expect((await metas.findByProviderUserId(providerUserId))?.id).toBe(meta.id);
      expect((await metas.update(meta.id, { userTokenEnc: 'enc:user', lastError: null }))?.userTokenEnc).toBe(
        'enc:user',
      );
      expect((await metas.listNewest()).some((row) => row.id === meta.id)).toBe(true);

      const page = await pages.create({
        metaConnectionId: meta.id,
        providerPageId,
        name: 'Tx Page',
        pageTokenEnc: '',
      });
      expect((await pages.findByProviderPageId(providerPageId))?.id).toBe(page.id);
      expect(await pages.findImportedProviderIds([providerPageId, 'missing'])).toEqual([providerPageId]);
      expect((await pages.listForConnection(meta.id)).map((row) => row.id)).toContain(page.id);
      expect((await pages.update(page.id, { pageTokenEnc: 'enc:page', status: 'limited' }))?.status).toBe(
        'limited',
      );
      expect(await pages.updateForConnection(meta.id, { status: 'disconnected' })).toBeGreaterThanOrEqual(1);
      expect((await pages.findById(page.id))?.status).toBe('disconnected');
    });
  });

  it('PageGrantRepository qua isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'PageGrant',
      seed: async (org) => {
        const member = await membershipFor(org);
        const page = await pageFor(org);
        const rows = await new PageGrantRepository(tenantCtx(org)).replaceForPage(
          page.id,
          [{ membershipId: member.id, permissions: ['view'] }],
          member.userId,
        );
        return rows[0]!;
      },
      readAll: async (org) => {
        const member = await membershipFor(org);
        return new PageGrantRepository(tenantCtx(org)).listForMembership(member.id);
      },
      mutate: (org, row) =>
        tenantDb(org)
          .pageGrant.deleteMany({ where: { id: row.id } })
          .then((result) => result.count),
      createFor: async (org, target) => {
        const member = await membershipFor(org);
        const page = await pageFor(org);
        return tenantDb(org).pageGrant.create({
          data: {
            organizationId: target,
            membershipId: member.id,
            facebookPageId: page.id,
            permissions: ['view'],
            grantedBy: member.userId,
          } as never,
        });
      },
    });
  });

  it('composite FK chặn membership org B gắn vào page org A', async () => {
    const memberB = await membershipFor(B);
    const pageA = await pageFor(A);
    await expect(
      sys.pageGrant.create({
        data: {
          organizationId: A,
          membershipId: memberB.id,
          facebookPageId: pageA.id,
          permissions: ['view'],
          grantedBy: memberB.userId,
        },
      }),
    ).rejects.toThrow();
  });

  it('mapForUser bỏ membership chưa accept', async () => {
    const page = await pageFor(A);
    const pendingUser = await createTestUser('rbac-pending');
    users.push(pendingUser.id);
    const pending = await new MembershipRepository(tenantCtx(A)).create({
      userId: pendingUser.id,
      role: 'viewer',
    });
    await sys.pageGrant.create({
      data: {
        organizationId: A,
        membershipId: pending.id,
        facebookPageId: page.id,
        permissions: ['view'],
        grantedBy: pendingUser.id,
      },
    });
    expect(await new PageGrantRepository(tenantCtx(A)).mapForUser(pendingUser.id)).toEqual(new Map());
  });
});
