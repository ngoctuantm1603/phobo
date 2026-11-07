import type { PageGroup } from '../generated/prisma/client.js';
import { assertTenantRow, assertTenantRows, TenantRepository } from './base.js';
import { withTenantTx } from './unit-of-work.js';

export class PageGroupRepository extends TenantRepository {
  async list(): Promise<PageGroup[]> {
    const rows = await this.db.pageGroup.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
    return assertTenantRows(rows, this.ctx, 'PageGroup');
  }
  async findById(id: string): Promise<PageGroup | null> {
    const row = await this.db.pageGroup.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'PageGroup') : null;
  }
  create(input: { name: string; sortOrder?: number }): Promise<PageGroup> {
    return this.db.pageGroup.create({
      data: { organizationId: this.organizationId, name: input.name, sortOrder: input.sortOrder ?? 0 },
    });
  }
  async update(id: string, patch: { name?: string; sortOrder?: number }): Promise<PageGroup | null> {
    const result = await this.db.pageGroup.updateMany({ where: { id }, data: patch });
    return result.count ? this.findById(id) : null;
  }
  delete(id: string): Promise<number> {
    return this.db.pageGroup.deleteMany({ where: { id } }).then((result) => result.count);
  }
  async memberPageIds(groupId: string): Promise<string[] | null> {
    if (!(await this.findById(groupId))) return null;
    const rows = await this.db.pageGroupMember.findMany({
      where: { pageGroupId: groupId },
      orderBy: { facebookPageId: 'asc' },
    });
    assertTenantRows(rows, this.ctx, 'PageGroupMember');
    return rows.map((row) => row.facebookPageId);
  }
  async replaceMembers(groupId: string, pageIds: string[]): Promise<string[] | null> {
    const replace = async (db: typeof this.db) => {
      const group = await db.pageGroup.findFirst({ where: { id: groupId } });
      if (!group) return null;
      const uniqueIds = [...new Set(pageIds)];
      const matching = uniqueIds.length
        ? await db.facebookPage.count({ where: { id: { in: uniqueIds }, archivedAt: null } })
        : 0;
      if (matching !== uniqueIds.length) return null;
      await db.pageGroupMember.deleteMany({ where: { pageGroupId: groupId } });
      if (uniqueIds.length) {
        await db.pageGroupMember.createMany({
          data: uniqueIds.map((facebookPageId) => ({
            organizationId: this.organizationId,
            pageGroupId: groupId,
            facebookPageId,
          })),
        });
      }
      return uniqueIds;
    };
    return '$transaction' in this.db ? withTenantTx(this.ctx, async (tx) => replace(tx)) : replace(this.db);
  }
}
