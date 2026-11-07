import type { ContentVariant, MediaMode, Prisma } from '../generated/prisma/client.js';
import { TenantRepository, assertTenantRow, assertTenantRows } from './base.js';
import { withTenantTx } from './unit-of-work.js';

export interface UpsertContentVariantInput {
  contentItemId: string;
  facebookPageId: string;
  bodyOverride?: string | null;
  linkOverride?: string | null;
  mediaMode: MediaMode;
  mediaIds?: string[];
  createdBy: string;
}

export type ContentVariantDetail = Prisma.ContentVariantGetPayload<{
  include: {
    facebookPage: true;
    media: { include: { mediaAsset: true } };
  };
}>;

export class ContentVariantRepository extends TenantRepository {
  async upsertForPage(input: UpsertContentVariantInput): Promise<ContentVariantDetail> {
    const upsert = async (db: typeof this.db) => {
      const existing = await db.contentVariant.findFirst({
        where: { contentItemId: input.contentItemId, facebookPageId: input.facebookPageId },
      });
      const row = existing
        ? await db.contentVariant.update({
            where: { id: existing.id },
            data: {
              bodyOverride: input.bodyOverride ?? null,
              linkOverride: input.linkOverride ?? null,
              mediaMode: input.mediaMode,
            },
          })
        : await db.contentVariant.create({
            data: {
              organizationId: this.organizationId,
              contentItemId: input.contentItemId,
              facebookPageId: input.facebookPageId,
              bodyOverride: input.bodyOverride ?? null,
              linkOverride: input.linkOverride ?? null,
              mediaMode: input.mediaMode,
              createdBy: input.createdBy,
            },
          });
      await db.contentVariantMedia.deleteMany({ where: { contentVariantId: row.id } });
      const mediaIds = input.mediaMode === 'override' ? [...new Set(input.mediaIds ?? [])] : [];
      if (mediaIds.length) {
        await db.contentVariantMedia.createMany({
          data: mediaIds.map((mediaAssetId, sortOrder) => ({
            organizationId: this.organizationId,
            contentVariantId: row.id,
            mediaAssetId,
            sortOrder,
          })),
        });
      }
      return db.contentVariant.findFirstOrThrow({
        where: { id: row.id },
        include: {
          facebookPage: true,
          media: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } },
        },
      });
    };
    const row =
      '$transaction' in this.db
        ? await withTenantTx(this.ctx, async (tx) => upsert(tx))
        : await upsert(this.db);
    return assertTenantRow(row, this.ctx, 'ContentVariant');
  }

  async listByItem(contentItemId: string): Promise<ContentVariantDetail[]> {
    const rows = await this.db.contentVariant.findMany({
      where: { contentItemId },
      include: {
        facebookPage: true,
        media: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } },
      },
      orderBy: { facebookPageId: 'asc' },
    });
    return assertTenantRows(rows, this.ctx, 'ContentVariant');
  }

  async findForPage(contentItemId: string, facebookPageId: string): Promise<ContentVariantDetail | null> {
    const row = await this.db.contentVariant.findFirst({
      where: { contentItemId, facebookPageId },
      include: {
        facebookPage: true,
        media: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } },
      },
    });
    return row ? assertTenantRow(row, this.ctx, 'ContentVariant') : null;
  }

  async deleteForPage(contentItemId: string, facebookPageId: string): Promise<ContentVariant | null> {
    const existing = await this.db.contentVariant.findFirst({ where: { contentItemId, facebookPageId } });
    if (!existing) return null;
    await this.db.contentVariant.delete({ where: { id: existing.id } });
    return assertTenantRow(existing, this.ctx, 'ContentVariant');
  }
}
