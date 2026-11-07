import type { Prisma, Campaign, CampaignKind, CampaignStatus } from '../generated/prisma/client.js';
import {
  TenantRepository,
  assertTenantRow,
  assertTenantRows,
  clampLimit,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';
import { withTenantTx } from './unit-of-work.js';
import { lockCrossPromoRateKey } from '../tooling/claim.js';

export type CampaignDetail = Prisma.CampaignGetPayload<{
  include: {
    targets: { include: { facebookPage: true } };
    contents: { include: { contentItem: true } };
    generations: true;
  };
}>;

export interface CreateCampaignInput {
  name: string;
  brandId?: string | null;
  kind?: CampaignKind;
  targetPageId?: string | null;
  startsAt: Date;
  endsAt?: Date | null;
  settings: Prisma.InputJsonValue;
  createdBy: string;
}

export type UpdateCampaignInput = Partial<
  Pick<CreateCampaignInput, 'name' | 'brandId' | 'kind' | 'targetPageId' | 'startsAt' | 'endsAt' | 'settings'>
>;

export class CampaignRepository extends TenantRepository {
  async list(
    query: CursorQuery & { status?: CampaignStatus; kind?: CampaignKind } = {},
  ): Promise<Page<Campaign>> {
    const limit = clampLimit(query.limit);
    const rows = await this.db.campaign.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.cursor ? { id: { gt: query.cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return toPage(assertTenantRows(rows, this.ctx, 'Campaign'), limit);
  }

  async findById(id: string): Promise<Campaign | null> {
    const row = await this.db.campaign.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'Campaign') : null;
  }

  async findWithRelations(id: string): Promise<CampaignDetail | null> {
    const row = await this.db.campaign.findFirst({
      where: { id },
      include: {
        targets: { include: { facebookPage: true }, orderBy: { facebookPageId: 'asc' } },
        contents: { include: { contentItem: true }, orderBy: { sortOrder: 'asc' } },
        generations: { orderBy: { createdAt: 'desc' } },
      },
    });
    return row ? assertTenantRow(row, this.ctx, 'Campaign') : null;
  }

  async create(input: CreateCampaignInput): Promise<Campaign> {
    const row = await this.db.campaign.create({
      data: {
        organizationId: this.organizationId,
        name: input.name,
        brandId: input.brandId ?? null,
        kind: input.kind ?? 'standard',
        targetPageId: input.targetPageId ?? null,
        startsAt: input.startsAt,
        endsAt: input.endsAt ?? null,
        settings: input.settings,
        createdBy: input.createdBy,
      },
    });
    return assertTenantRow(row, this.ctx, 'Campaign');
  }

  async update(id: string, input: UpdateCampaignInput): Promise<Campaign | null> {
    const result = await this.db.campaign.updateMany({
      where: { id, status: { in: ['draft', 'paused'] } },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.brandId !== undefined ? { brandId: input.brandId } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.targetPageId !== undefined ? { targetPageId: input.targetPageId } : {}),
        ...(input.startsAt !== undefined ? { startsAt: input.startsAt } : {}),
        ...(input.endsAt !== undefined ? { endsAt: input.endsAt } : {}),
        ...(input.settings !== undefined ? { settings: input.settings } : {}),
      },
    });
    return result.count === 1 ? this.findById(id) : null;
  }

  async setStatus(id: string, from: CampaignStatus[], to: CampaignStatus): Promise<Campaign | null> {
    if (!from.length) return null;
    const updated = await this.db.campaign.updateMany({
      where: { id, status: { in: from } },
      data: { status: to },
    });
    return updated.count === 1 ? this.findById(id) : null;
  }

  async replaceTargets(id: string, pageIds: string[]): Promise<CampaignDetail | null> {
    const replace = async (db: typeof this.db) => {
      const exists = await db.campaign.findFirst({ where: { id, status: { in: ['draft', 'paused'] } } });
      if (!exists) return false;
      await db.campaignTarget.deleteMany({ where: { campaignId: id } });
      const unique = [...new Set(pageIds)];
      if (unique.length) {
        await db.campaignTarget.createMany({
          data: unique.map((facebookPageId) => ({
            organizationId: this.organizationId,
            campaignId: id,
            facebookPageId,
          })),
        });
      }
      return true;
    };
    const updated =
      '$transaction' in this.db ? await withTenantTx(this.ctx, (tx) => replace(tx)) : await replace(this.db);
    return updated ? this.findWithRelations(id) : null;
  }

  async replaceContents(id: string, contentIds: string[]): Promise<CampaignDetail | null> {
    const replace = async (db: typeof this.db) => {
      const exists = await db.campaign.findFirst({ where: { id, status: { in: ['draft', 'paused'] } } });
      if (!exists) return false;
      await db.campaignContent.deleteMany({ where: { campaignId: id } });
      const unique = [...new Set(contentIds)];
      if (unique.length) {
        await db.campaignContent.createMany({
          data: unique.map((contentItemId, sortOrder) => ({
            organizationId: this.organizationId,
            campaignId: id,
            contentItemId,
            sortOrder,
          })),
        });
      }
      return true;
    };
    const updated =
      '$transaction' in this.db ? await withTenantTx(this.ctx, (tx) => replace(tx)) : await replace(this.db);
    return updated ? this.findWithRelations(id) : null;
  }

  async publicationProgress(campaignId: string) {
    const [statusGroups, next, last, total] = await Promise.all([
      this.db.publication.groupBy({
        by: ['status'],
        where: { campaignId },
        _count: { _all: true },
      }),
      this.db.publication.findFirst({
        where: { campaignId, status: 'scheduled' },
        orderBy: { scheduledAt: 'asc' },
        select: { scheduledAt: true },
      }),
      this.db.publication.findFirst({
        where: { campaignId, status: 'published', publishedAt: { not: null } },
        orderBy: { publishedAt: 'desc' },
        select: { publishedAt: true },
      }),
      this.db.publication.count({ where: { campaignId } }),
    ]);
    return {
      counts: Object.fromEntries(statusGroups.map((group) => [group.status, group._count._all])),
      total,
      nextScheduledAt: next?.scheduledAt ?? null,
      lastPublishedAt: last?.publishedAt ?? null,
    };
  }

  async hasCrossPromoPublicationOnDay(input: {
    targetPageId: string;
    sourcePageId: string;
    from: Date;
    toExclusive: Date;
  }): Promise<boolean> {
    const count = await this.db.publication.count({
      where: {
        facebookPageId: input.sourcePageId,
        scheduledAt: { gte: input.from, lt: input.toExclusive },
        status: { not: 'cancelled' },
        campaign: {
          is: {
            kind: 'cross_promo',
            targetPageId: input.targetPageId,
          },
        },
      },
    });
    return count > 0;
  }

  async lockCrossPromoRateKey(targetPageId: string, sourcePageId: string, localDay: string): Promise<void> {
    const key = [this.organizationId, targetPageId, sourcePageId, localDay].join(':');
    await lockCrossPromoRateKey(this.db, key);
  }

  async bulkCancelScheduled(campaignId: string): Promise<number> {
    const result = await this.db.publication.updateMany({
      where: { campaignId, status: 'scheduled' },
      data: { status: 'cancelled', cancelledAt: new Date() },
    });
    return result.count;
  }
}
