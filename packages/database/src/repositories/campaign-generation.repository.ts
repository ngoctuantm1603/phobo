import type { CampaignGeneration } from '@prisma/client';
import { TenantRepository, assertTenantRow, assertTenantRows } from './base.js';

export interface CreateCampaignGenerationInput {
  campaignId: string;
  planHash: string;
  idempotencyKey: string;
  createdBy: string;
  publicationCount: number;
}

export class CampaignGenerationRepository extends TenantRepository {
  async findByIdempotencyKey(key: string): Promise<CampaignGeneration | null> {
    const row = await this.db.campaignGeneration.findFirst({ where: { idempotencyKey: key } });
    return row ? assertTenantRow(row, this.ctx, 'CampaignGeneration') : null;
  }

  async create(input: CreateCampaignGenerationInput): Promise<CampaignGeneration> {
    const row = await this.db.campaignGeneration.create({
      data: { organizationId: this.organizationId, ...input },
    });
    return assertTenantRow(row, this.ctx, 'CampaignGeneration');
  }

  async listByCampaign(campaignId: string): Promise<CampaignGeneration[]> {
    const rows = await this.db.campaignGeneration.findMany({
      where: { campaignId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return assertTenantRows(rows, this.ctx, 'CampaignGeneration');
  }

  async setPublicationCount(id: string, count: number): Promise<void> {
    await this.db.campaignGeneration.updateMany({
      where: { id },
      data: { publicationCount: count },
    });
  }
}
