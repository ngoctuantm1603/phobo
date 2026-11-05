import type { ContentVersion, Prisma } from '@prisma/client';
import { TenantRepository, assertTenantRow, assertTenantRows } from './base.js';
import { withTenantTx } from './unit-of-work.js';

export interface CreateContentVersionInput {
  contentItemId: string;
  body?: string | null;
  linkUrl?: string | null;
  seedComments?: string[];
  changeNote?: string | null;
  createdBy: string;
  mediaIds?: string[];
}

export type ContentVersionDetail = Prisma.ContentVersionGetPayload<{
  include: { media: { include: { mediaAsset: true } } };
}>;

export class ContentVersionRepository extends TenantRepository {
  async createVersion(input: CreateContentVersionInput): Promise<ContentVersionDetail> {
    const create = async (db: typeof this.db) => {
      // Ghi no-op trên item để lấy row lock, serialize version_no giữa các request đồng thời.
      const lock = await db.contentItem.updateMany({
        where: { id: input.contentItemId },
        data: { updatedAt: new Date() },
      });
      if (lock.count !== 1) throw new Error('CONTENT_ITEM_NOT_FOUND');
      const latest = await db.contentVersion.findFirst({
        where: { contentItemId: input.contentItemId },
        orderBy: { versionNo: 'desc' },
        select: { versionNo: true },
      });
      const row = await db.contentVersion.create({
        data: {
          organizationId: this.organizationId,
          contentItemId: input.contentItemId,
          versionNo: (latest?.versionNo ?? 0) + 1,
          body: input.body ?? null,
          linkUrl: input.linkUrl ?? null,
          seedComments: input.seedComments ?? [],
          changeNote: input.changeNote ?? null,
          createdBy: input.createdBy,
        },
      });
      const mediaIds = [...new Set(input.mediaIds ?? [])];
      if (mediaIds.length) {
        await db.contentVersionMedia.createMany({
          data: mediaIds.map((mediaAssetId, sortOrder) => ({
            organizationId: this.organizationId,
            contentVersionId: row.id,
            mediaAssetId,
            sortOrder,
          })),
        });
      }
      return db.contentVersion.findFirstOrThrow({
        where: { id: row.id },
        include: { media: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } } },
      });
    };
    const row =
      '$transaction' in this.db
        ? await withTenantTx(this.ctx, async (tx) => create(tx))
        : await create(this.db);
    return assertTenantRow(row, this.ctx, 'ContentVersion');
  }

  async listByItem(contentItemId: string): Promise<ContentVersionDetail[]> {
    const rows = await this.db.contentVersion.findMany({
      where: { contentItemId },
      include: { media: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } } },
      orderBy: { versionNo: 'desc' },
    });
    return assertTenantRows(rows, this.ctx, 'ContentVersion');
  }

  async findById(id: string): Promise<ContentVersionDetail | null> {
    const row = await this.db.contentVersion.findFirst({
      where: { id },
      include: { media: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } } },
    });
    return row ? assertTenantRow(row, this.ctx, 'ContentVersion') : null;
  }
}
