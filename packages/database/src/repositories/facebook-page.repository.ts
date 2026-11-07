import type { FacebookPage, FacebookPageStatus, Prisma } from '../generated/prisma/client.js';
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
  groupId?: string;
  tagId?: string;
  brandId?: string;
  q?: string;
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
      where: buildFacebookPageWhere(q),
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return toPage(assertTenantRows(rows, this.ctx, 'FacebookPage'), limit);
  }

  async exportRows(q: Omit<FacebookPageListQuery, 'limit' | 'cursor'> = {}): Promise<FacebookPage[]> {
    const rows = await this.db.facebookPage.findMany({
      where: buildFacebookPageWhere(q),
      orderBy: { id: 'asc' },
    });
    return assertTenantRows(rows, this.ctx, 'FacebookPage');
  }

  async resolveTargets(input: {
    pageIds?: string[];
    groupIds?: string[];
    tagIds?: string[];
  }): Promise<string[]> {
    const pageIds = [...new Set(input.pageIds ?? [])];
    const groupIds = [...new Set(input.groupIds ?? [])];
    const tagIds = [...new Set(input.tagIds ?? [])];
    if (!pageIds.length && !groupIds.length && !tagIds.length) return [];
    const rows = await this.db.facebookPage.findMany({
      where: {
        archivedAt: null,
        status: 'active',
        OR: [
          ...(pageIds.length ? [{ id: { in: pageIds } }] : []),
          ...(groupIds.length ? [{ groupMembers: { some: { pageGroupId: { in: groupIds } } } }] : []),
          ...(tagIds.length ? [{ tagLinks: { some: { pageTagId: { in: tagIds } } } }] : []),
        ],
      },
      orderBy: { id: 'asc' },
    });
    return assertTenantRows(rows, this.ctx, 'FacebookPage')
      .filter((row) => (row.capabilities as { canPublish?: boolean } | null)?.canPublish === true)
      .map((row) => row.id);
  }

  async groupsTagsForPages(ids: string[]) {
    if (!ids.length) {
      return {
        groups: new Map<string, Array<{ id: string; name: string }>>(),
        tags: new Map<string, Array<{ id: string; name: string }>>(),
      };
    }
    const [members, links] = await Promise.all([
      this.db.pageGroupMember.findMany({
        where: { facebookPageId: { in: ids } },
        include: { pageGroup: { select: { id: true, name: true } } },
      }),
      this.db.pageTagLink.findMany({
        where: { facebookPageId: { in: ids } },
        include: { pageTag: { select: { id: true, name: true } } },
      }),
    ]);
    assertTenantRows(members, this.ctx, 'PageGroupMember');
    assertTenantRows(links, this.ctx, 'PageTagLink');
    const groups = new Map<string, Array<{ id: string; name: string }>>();
    const tags = new Map<string, Array<{ id: string; name: string }>>();
    for (const member of members) {
      const entries = groups.get(member.facebookPageId) ?? [];
      entries.push(member.pageGroup);
      groups.set(member.facebookPageId, entries);
    }
    for (const link of links) {
      const entries = tags.get(link.facebookPageId) ?? [];
      entries.push(link.pageTag);
      tags.set(link.facebookPageId, entries);
    }
    return { groups, tags };
  }

  async findBrandsForPages(rows: FacebookPage[]): Promise<Map<string, { id: string; name: string }>> {
    const ids = [...new Set(rows.map((row) => row.brandId).filter((id): id is string => !!id))];
    if (!ids.length) return new Map();
    const brands = await this.db.brand.findMany({ where: { id: { in: ids } } });
    assertTenantRows(brands, this.ctx, 'Brand');
    return new Map(brands.map((row) => [row.id, { id: row.id, name: row.name }]));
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
    if (updated.count !== 1) return null;
    const row = await this.db.facebookPage.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'FacebookPage') : null;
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

export function buildFacebookPageWhere(q: FacebookPageListQuery): Prisma.FacebookPageWhereInput {
  return {
    ...(q.cursor ? { id: { gt: q.cursor } } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.ids ? { id: { in: q.ids, ...(q.cursor ? { gt: q.cursor } : {}) } } : {}),
    ...(q.groupId ? { groupMembers: { some: { pageGroupId: q.groupId } } } : {}),
    ...(q.tagId ? { tagLinks: { some: { pageTagId: q.tagId } } } : {}),
    ...(q.brandId ? { brandId: q.brandId } : {}),
    ...(q.q
      ? {
          OR: [
            { name: { contains: q.q, mode: 'insensitive' } },
            { providerPageId: { contains: q.q, mode: 'insensitive' } },
          ],
        }
      : {}),
    archivedAt: null,
  };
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
