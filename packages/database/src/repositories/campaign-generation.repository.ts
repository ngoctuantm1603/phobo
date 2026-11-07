import { createHash } from 'node:crypto';
import type { CampaignGeneration } from '../generated/prisma/client.js';
import { TenantRepository, assertTenantRow, assertTenantRows } from './base.js';
import { IdempotencyKeyRepository } from './idempotency-key.repository.js';
import { withTenantTx } from './unit-of-work.js';

export const CAMPAIGN_GENERATE_IDEMPOTENCY_SCOPE = 'campaign.generate';

export interface CreateCampaignGenerationInput {
  campaignId: string;
  planHash: string;
  idempotencyKey: string;
  createdBy: string;
  publicationCount: number;
}

export type CreateIdempotentCampaignGenerationResult =
  { kind: 'created' | 'replay'; generation: CampaignGeneration } | { kind: 'conflict'; campaignId: string };

export class CampaignGenerationRepository extends TenantRepository {
  async findByIdempotencyKey(key: string, now = new Date()): Promise<CampaignGeneration | null> {
    const lease = await new IdempotencyKeyRepository(this.ctx, this.db).findActive(
      CAMPAIGN_GENERATE_IDEMPOTENCY_SCOPE,
      key,
      now,
    );
    if (!lease?.resourceId) return null;
    const row = await this.db.campaignGeneration.findFirst({ where: { id: lease.resourceId } });
    return row ? assertTenantRow(row, this.ctx, 'CampaignGeneration') : null;
  }

  async create(input: CreateCampaignGenerationInput): Promise<CampaignGeneration> {
    const row = await this.db.campaignGeneration.create({
      data: { organizationId: this.organizationId, ...input },
    });
    return assertTenantRow(row, this.ctx, 'CampaignGeneration');
  }

  /**
   * Durable 24h campaign-generate idempotency.
   *
   * The mutable lease lives in idempotency_keys; campaign_generations remains
   * immutable history and may contain the same raw key again after the lease
   * expires. When called on a root tenant client, the reservation + generation
   * + completion are wrapped in one transaction. When called with an existing
   * TenantTx, they join the caller's transaction.
   */
  async createIdempotent(
    input: CreateCampaignGenerationInput,
    now = new Date(),
  ): Promise<CreateIdempotentCampaignGenerationResult> {
    const execute = async (db: typeof this.db): Promise<CreateIdempotentCampaignGenerationResult> => {
      const keys = new IdempotencyKeyRepository(this.ctx, db);
      const requestHash = campaignIdempotencyRequestHash(input.campaignId);
      const reservation = await keys.reserve({
        scope: CAMPAIGN_GENERATE_IDEMPOTENCY_SCOPE,
        key: input.idempotencyKey,
        requestHash,
        now,
      });

      if (!reservation.created) {
        if (!reservation.record.resourceId) {
          throw new Error('Active campaign idempotency lease has no generation');
        }
        const existing = await db.campaignGeneration.findFirst({
          where: { id: reservation.record.resourceId },
        });
        if (!existing) throw new Error('Active campaign idempotency lease points to missing generation');
        const generation = assertTenantRow(existing, this.ctx, 'CampaignGeneration');
        if (reservation.record.requestHash !== requestHash) {
          return { kind: 'conflict', campaignId: generation.campaignId };
        }
        return { kind: 'replay', generation };
      }

      const generation = assertTenantRow(
        await db.campaignGeneration.create({
          data: { organizationId: this.organizationId, ...input },
        }),
        this.ctx,
        'CampaignGeneration',
      );
      const completed = await keys.complete({
        scope: CAMPAIGN_GENERATE_IDEMPOTENCY_SCOPE,
        key: input.idempotencyKey,
        requestHash,
        responseStatus: 201,
        responseBody: { campaignId: generation.campaignId, generationId: generation.id },
        resourceId: generation.id,
        now,
      });
      if (!completed) throw new Error('Could not complete campaign idempotency lease');
      return { kind: 'created', generation };
    };

    return '$transaction' in this.db ? withTenantTx(this.ctx, async (tx) => execute(tx)) : execute(this.db);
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

function campaignIdempotencyRequestHash(campaignId: string): string {
  return createHash('sha256').update(campaignId, 'utf8').digest('hex');
}
