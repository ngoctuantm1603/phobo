import type { ContentItem, ContentStatus, ContentType, Prisma } from '../generated/prisma/client.js';
import {
  TenantRepository,
  assertTenantRow,
  assertTenantRows,
  clampLimit,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';

export interface ContentItemListQuery extends CursorQuery {
  status?: ContentStatus;
  brandId?: string;
  contentType?: ContentType;
  q?: string;
}

export interface CreateContentItemInput {
  brandId?: string | null;
  title: string;
  contentType: ContentType;
  createdBy: string;
}

export type ContentItemDetail = Prisma.ContentItemGetPayload<{
  include: {
    currentVersion: {
      include: { media: { include: { mediaAsset: true } } };
    };
    variants: {
      include: {
        facebookPage: true;
        media: { include: { mediaAsset: true } };
      };
    };
  };
}>;

export class ContentItemRepository extends TenantRepository {
  async recentApprovedCaptions(brandId: string): Promise<string[]> {
    const rows = await this.db.contentItem.findMany({
      where: { brandId, status: 'approved', currentVersion: { body: { not: null } } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 5,
      include: { currentVersion: { select: { body: true } } },
    });
    return assertTenantRows(rows, this.ctx, 'ContentItem').flatMap((row) =>
      row.currentVersion?.body?.trim() ? [row.currentVersion.body.trim().slice(0, 600)] : [],
    );
  }

  async list(query: ContentItemListQuery = {}): Promise<Page<ContentItem>> {
    const limit = clampLimit(query.limit);
    const q = query.q?.trim();
    const rows = await this.db.contentItem.findMany({
      where: {
        ...(query.cursor ? { id: { gt: query.cursor } } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.brandId ? { brandId: query.brandId } : {}),
        ...(query.contentType ? { contentType: query.contentType } : {}),
        ...(q ? { title: { contains: q, mode: 'insensitive' } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return toPage(assertTenantRows(rows, this.ctx, 'ContentItem'), limit);
  }

  async findById(id: string): Promise<ContentItemDetail | null> {
    const row = await this.db.contentItem.findFirst({
      where: { id },
      include: {
        currentVersion: {
          include: {
            media: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } },
          },
        },
        variants: {
          include: {
            facebookPage: true,
            media: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } },
          },
          orderBy: { facebookPageId: 'asc' },
        },
      },
    });
    return row ? assertTenantRow(row, this.ctx, 'ContentItem') : null;
  }

  create(input: CreateContentItemInput): Promise<ContentItem> {
    return this.db.contentItem.create({
      data: {
        organizationId: this.organizationId,
        brandId: input.brandId ?? null,
        title: input.title,
        contentType: input.contentType,
        createdBy: input.createdBy,
      },
    });
  }

  async setStatus(id: string, status: ContentStatus): Promise<ContentItem | null> {
    const result = await this.db.contentItem.updateMany({ where: { id }, data: { status } });
    if (result.count !== 1) return null;
    const row = await this.db.contentItem.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'ContentItem') : null;
  }

  async setCurrentVersion(
    id: string,
    versionId: string,
    status?: ContentStatus,
  ): Promise<ContentItem | null> {
    const result = await this.db.contentItem.updateMany({
      where: { id },
      data: {
        currentVersionId: versionId,
        ...(status ? { status } : {}),
      },
    });
    if (result.count !== 1) return null;
    const row = await this.db.contentItem.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'ContentItem') : null;
  }

  archive(id: string): Promise<ContentItem | null> {
    return this.setStatus(id, 'archived');
  }
}
