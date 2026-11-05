import { afterEach, describe, expect, it, vi } from 'vitest';
import { FacebookPageRepository, PageGrantRepository } from '@phobo/database';
import { tenantContext } from '@phobo/shared';
import { PagesService } from './pages.service.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PagesService.list', () => {
  it('viewer đưa allowed page ids vào repository trước pagination', async () => {
    vi.spyOn(PageGrantRepository.prototype, 'mapForUser').mockResolvedValue(
      new Map([
        ['p2', new Set(['view'] as const)],
        ['p1', new Set(['publish'] as const)],
      ]),
    );
    const list = vi
      .spyOn(FacebookPageRepository.prototype, 'list')
      .mockResolvedValue({ data: [], nextCursor: null });
    const service = new PagesService();
    const ctx = tenantContext('org-a', 'viewer-user');

    await service.list(
      ctx,
      { userId: 'viewer-user', membershipId: 'membership-a', role: 'viewer' },
      { cursor: 'cursor-a', limit: 1, status: 'active' },
    );

    expect(list).toHaveBeenCalledWith({
      cursor: 'cursor-a',
      limit: 1,
      status: 'active',
      ids: ['p2'],
    });
  });
});
