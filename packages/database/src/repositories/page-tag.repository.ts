import type { PageTag } from '../generated/prisma/client.js';
import { assertTenantRow, assertTenantRows, TenantRepository } from './base.js';
import { withTenantTx } from './unit-of-work.js';

export class PageTagRepository extends TenantRepository {
  async list(): Promise<PageTag[]> {
    const rows = await this.db.pageTag.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }] });
    return assertTenantRows(rows, this.ctx, 'PageTag');
  }
  async findById(id: string): Promise<PageTag | null> {
    const row = await this.db.pageTag.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'PageTag') : null;
  }
  create(name: string): Promise<PageTag> {
    return this.db.pageTag.create({ data: { organizationId: this.organizationId, name } });
  }
  delete(id: string): Promise<number> {
    return this.db.pageTag.deleteMany({ where: { id } }).then((result) => result.count);
  }
  async pageIds(tagId: string): Promise<string[] | null> {
    if (!(await this.findById(tagId))) return null;
    const rows = await this.db.pageTagLink.findMany({
      where: { pageTagId: tagId },
      orderBy: { facebookPageId: 'asc' },
    });
    assertTenantRows(rows, this.ctx, 'PageTagLink');
    return rows.map((row) => row.facebookPageId);
  }
  async replaceTagsForPage(pageId: string, tagIds: string[]): Promise<string[] | null> {
    const replace = async (db: typeof this.db) => {
      const page = await db.facebookPage.findFirst({ where: { id: pageId, archivedAt: null } });
      if (!page) return null;
      const uniqueIds = [...new Set(tagIds)];
      const matching = uniqueIds.length ? await db.pageTag.count({ where: { id: { in: uniqueIds } } }) : 0;
      if (matching !== uniqueIds.length) return null;
      await db.pageTagLink.deleteMany({ where: { facebookPageId: pageId } });
      if (uniqueIds.length) {
        await db.pageTagLink.createMany({
          data: uniqueIds.map((pageTagId) => ({
            organizationId: this.organizationId,
            facebookPageId: pageId,
            pageTagId,
          })),
        });
      }
      return uniqueIds;
    };
    return '$transaction' in this.db ? withTenantTx(this.ctx, async (tx) => replace(tx)) : replace(this.db);
  }
}
