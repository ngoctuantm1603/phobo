import type { PageGrant, PageGrantPermission } from '../generated/prisma/client.js';
import { TenantRepository, assertTenantRows } from './base.js';
import { withTenantTx } from './unit-of-work.js';

export interface ReplacePageGrantInput {
  membershipId: string;
  permissions: PageGrantPermission[];
}

export class PageGrantRepository extends TenantRepository {
  listForMembership(membershipId: string): Promise<PageGrant[]> {
    return this.db.pageGrant
      .findMany({ where: { membershipId }, orderBy: [{ facebookPageId: 'asc' }, { id: 'asc' }] })
      .then((rows) => assertTenantRows(rows, this.ctx, 'PageGrant'));
  }

  listForPage(pageId: string): Promise<PageGrant[]> {
    return this.db.pageGrant
      .findMany({ where: { facebookPageId: pageId }, orderBy: [{ membershipId: 'asc' }, { id: 'asc' }] })
      .then((rows) => assertTenantRows(rows, this.ctx, 'PageGrant'));
  }

  async replaceForPage(
    pageId: string,
    grants: ReplacePageGrantInput[],
    grantedBy: string,
  ): Promise<PageGrant[]> {
    const replace = async (db: typeof this.db) => {
      const membershipIds = [...new Set(grants.map((grant) => grant.membershipId))];
      await db.pageGrant.deleteMany({
        where: {
          facebookPageId: pageId,
          ...(membershipIds.length ? { membershipId: { notIn: membershipIds } } : {}),
        },
      });
      for (const grant of grants) {
        await db.pageGrant.upsert({
          where: {
            membershipId_facebookPageId: {
              membershipId: grant.membershipId,
              facebookPageId: pageId,
            },
          },
          create: {
            organizationId: this.organizationId,
            membershipId: grant.membershipId,
            facebookPageId: pageId,
            permissions: grant.permissions,
            grantedBy,
          },
          update: {
            permissions: grant.permissions,
          },
        });
      }
      const rows = await db.pageGrant.findMany({
        where: { facebookPageId: pageId },
        orderBy: [{ membershipId: 'asc' }, { id: 'asc' }],
      });
      return assertTenantRows(rows, this.ctx, 'PageGrant');
    };

    if ('$transaction' in this.db) {
      return withTenantTx(this.ctx, async (tx) => replace(tx));
    }
    return replace(this.db);
  }

  async mapForUser(userId: string): Promise<Map<string, Set<PageGrantPermission>>> {
    const membership = await this.db.membership.findFirst({
      where: { userId, disabledAt: null, acceptedAt: { not: null } },
    });
    if (!membership) return new Map();
    const rows = await this.listForMembership(membership.id);
    return new Map(rows.map((row) => [row.facebookPageId, new Set(row.permissions)]));
  }
}
