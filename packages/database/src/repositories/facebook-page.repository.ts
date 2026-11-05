import type { FacebookPage, FacebookPageStatus, Prisma } from '@prisma/client';
import {
  assertTenantRow,
  assertTenantRows,
  clampLimit,
  TenantRepository,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';

export interface FacebookPageListQuery extends CursorQuery {
  status?: FacebookPageStatus;
  ids?: string[];
}

export interface CreateFacebookPageInput {
  brandId?: string | null;
  metaConnectionId: string;
  providerPageId: string;
  name: string;
  category?: string | null;
  pictureUrl?: string | null;
  pageTokenEnc: string;
  tasks?: string[];
  capabilities?: Prisma.InputJsonValue;
  capabilityCheckedAt?: Date | null;
  status?: FacebookPageStatus;
  importedAt?: Date;
}

export class FacebookPageRepository extends TenantRepository {
  async list(q: FacebookPageListQuery = {}): Promise<Page<FacebookPage>> {
    const limit = clampLimit(q.limit);
    const rows = await this.db.facebookPage.findMany({
      where: {
        ...(q.cursor ? { id: { gt: q.cursor } } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.ids ? { id: { in: q.ids, ...(q.cursor ? { gt: q.cursor } : {}) } } : {}),
        archivedAt: null,
      },
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return toPage(assertTenantRows(rows, this.ctx, 'FacebookPage'), limit);
  }

  async findById(id: string): Promise<FacebookPage | null> {
    const row = await this.db.facebookPage.findFirst({ where: { id, archivedAt: null } });
    return row ? assertTenantRow(row, this.ctx, 'FacebookPage') : null;
  }

  create(input: CreateFacebookPageInput): Promise<FacebookPage> {
    return this.db.facebookPage.create({
      data: {
        organizationId: this.organizationId,
        brandId: input.brandId ?? null,
        metaConnectionId: input.metaConnectionId,
        providerPageId: input.providerPageId,
        name: input.name,
        category: input.category ?? null,
        pictureUrl: input.pictureUrl ?? null,
        pageTokenEnc: input.pageTokenEnc,
        tasks: input.tasks ?? [],
        capabilities: input.capabilities ?? {},
        capabilityCheckedAt: input.capabilityCheckedAt ?? null,
        status: input.status ?? 'active',
        importedAt: input.importedAt ?? new Date(),
      },
    });
  }

  async archive(id: string): Promise<FacebookPage | null> {
    const updated = await this.db.facebookPage.updateMany({
      where: { id, archivedAt: null },
      data: { archivedAt: new Date() },
    });
    if (updated.count !== 1) return null;
    const row = await this.db.facebookPage.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'FacebookPage') : null;
  }
}
