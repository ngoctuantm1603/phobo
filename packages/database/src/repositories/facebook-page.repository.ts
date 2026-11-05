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
  capabilities?: object;
  capabilityCheckedAt?: Date | null;
  status?: FacebookPageStatus;
  importedAt?: Date;
}

export interface UpdateFacebookPageInput {
  brandId?: string | null;
  metaConnectionId?: string;
  name?: string;
  category?: string | null;
  pictureUrl?: string | null;
  pageTokenEnc?: string;
  tasks?: string[];
  capabilities?: object;
  capabilityCheckedAt?: Date | null;
  status?: FacebookPageStatus;
  importedAt?: Date;
  archivedAt?: Date | null;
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

  async findByProviderPageId(providerPageId: string): Promise<FacebookPage | null> {
    const row = await this.db.facebookPage.findFirst({
      where: { providerPageId, archivedAt: null },
    });
    return row ? assertTenantRow(row, this.ctx, 'FacebookPage') : null;
  }

  async findImportedProviderIds(providerPageIds: string[]): Promise<string[]> {
    if (providerPageIds.length === 0) return [];
    const rows = await this.db.facebookPage.findMany({
      where: { providerPageId: { in: providerPageIds }, archivedAt: null },
      select: { providerPageId: true, organizationId: true },
    });
    assertTenantRows(rows, this.ctx, 'FacebookPage');
    return rows.map((row) => row.providerPageId);
  }

  async listForConnection(metaConnectionId: string): Promise<FacebookPage[]> {
    const rows = await this.db.facebookPage.findMany({
      where: { metaConnectionId, archivedAt: null },
      orderBy: { id: 'asc' },
    });
    return assertTenantRows(rows, this.ctx, 'FacebookPage');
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
        capabilities: (input.capabilities ?? {}) as Prisma.InputJsonValue,
        capabilityCheckedAt: input.capabilityCheckedAt ?? null,
        status: input.status ?? 'active',
        importedAt: input.importedAt ?? new Date(),
      },
    });
  }

  async update(id: string, input: UpdateFacebookPageInput): Promise<FacebookPage | null> {
    const updated = await this.db.facebookPage.updateMany({
      where: { id, archivedAt: null },
      data: toUpdateData(input),
    });
    return updated.count === 1 ? this.findById(id) : null;
  }

  async updateForConnection(metaConnectionId: string, input: UpdateFacebookPageInput): Promise<number> {
    const updated = await this.db.facebookPage.updateMany({
      where: { metaConnectionId, archivedAt: null },
      data: toUpdateData(input),
    });
    return updated.count;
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

function toUpdateData(input: UpdateFacebookPageInput): Prisma.FacebookPageUpdateManyMutationInput {
  return {
    ...(input.brandId !== undefined ? { brandId: input.brandId } : {}),
    ...(input.metaConnectionId !== undefined ? { metaConnectionId: input.metaConnectionId } : {}),
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.category !== undefined ? { category: input.category } : {}),
    ...(input.pictureUrl !== undefined ? { pictureUrl: input.pictureUrl } : {}),
    ...(input.pageTokenEnc !== undefined ? { pageTokenEnc: input.pageTokenEnc } : {}),
    ...(input.tasks !== undefined ? { tasks: input.tasks } : {}),
    ...(input.capabilities !== undefined
      ? { capabilities: input.capabilities as Prisma.InputJsonValue }
      : {}),
    ...(input.capabilityCheckedAt !== undefined ? { capabilityCheckedAt: input.capabilityCheckedAt } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.importedAt !== undefined ? { importedAt: input.importedAt } : {}),
    ...(input.archivedAt !== undefined ? { archivedAt: input.archivedAt } : {}),
  };
}
