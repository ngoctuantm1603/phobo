import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrandRepository, FacebookPageRepository, PageMetricSnapshotRepository } from '@phobo/database';
import { tenantContext } from '@phobo/shared';
import { InsightsService } from './insights.service.js';

afterEach(() => vi.restoreAllMocks());

describe('WEB-04 summary access and aggregation', () => {
  it('only aggregates pages granted to a viewer, even within a shared brand', async () => {
    vi.spyOn(FacebookPageRepository.prototype, 'exportRows').mockResolvedValue([
      { id: 'allowed', brandId: 'brand', name: 'Visible' },
      { id: 'hidden', brandId: 'brand', name: 'Secret' },
    ] as never);
    vi.spyOn(BrandRepository.prototype, 'list').mockResolvedValue([{ id: 'brand', name: 'Brand' }] as never);
    vi.spyOn(PageMetricSnapshotRepository.prototype, 'series').mockImplementation(
      async (ids, _metrics, from) => {
        expect(ids).toEqual(['allowed']);
        return [
          {
            facebookPageId: 'allowed',
            metric: 'post_engagements',
            metricDate: from,
            value: from.toISOString().startsWith('2026-11') ? 70n : 100n,
          },
        ] as never;
      },
    );
    vi.spyOn(PageMetricSnapshotRepository.prototype, 'latestLifetime').mockResolvedValue([
      { facebookPageId: 'allowed', metric: 'followers_count', value: 900n },
    ] as never);
    const service = new InsightsService({} as never);
    const result = await service.summary(
      tenantContext('org-web-04', 'viewer'),
      {
        role: 'viewer',
        userId: 'viewer',
        pageGrants: new Map([['allowed', new Set(['view'])]]),
      } as never,
      {
        by: 'brand',
        metric: 'post_engagements',
        from: '2026-11-01',
        to: '2026-11-01',
        compare: 'previous_period',
      },
    );
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      page_count: 1,
      total: 70,
      followers: 900,
      delta_pct: -30,
      top_down: [{ page_id: 'allowed', delta_pct: -30 }],
    });
    expect(JSON.stringify(result)).not.toContain('Secret');
  });
});
