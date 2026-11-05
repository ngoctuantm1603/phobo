import type { TenantContext } from '@phobo/shared';
import { CampaignRepository } from './campaign.repository.js';
import { DomainEventRepository } from './domain-event.repository.js';
import { withTenantTx } from './unit-of-work.js';

const PENDING_CAMPAIGN_PUBLICATION_STATUSES = new Set([
  'scheduled',
  'queued',
  'processing',
  'unknown',
  'reconciling',
  'needs_review',
]);

export async function completeCampaignIfReady(ctx: TenantContext, campaignId: string): Promise<boolean> {
  return withTenantTx(ctx, async (tx) => {
    const campaigns = new CampaignRepository(ctx, tx);
    const current = await campaigns.findById(campaignId);
    if (!current || current.status !== 'active') return false;
    const progress = await campaigns.publicationProgress(campaignId);
    const hasPending = Object.entries(progress.counts).some(
      ([status, count]) => PENDING_CAMPAIGN_PUBLICATION_STATUSES.has(status) && count > 0,
    );
    if (hasPending || (progress.counts.published ?? 0) < 1) return false;

    const updated = await campaigns.setStatus(campaignId, ['active'], 'completed');
    if (!updated) return false;
    await new DomainEventRepository(ctx, tx).append(
      {
        type: 'campaign.completed',
        aggregateType: 'campaign',
        aggregateId: campaignId,
        payload: { campaignId, counts: progress.counts },
      },
      ['notify'],
    );
    return true;
  });
}
