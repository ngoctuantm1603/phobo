import { describe, expect, it, vi } from 'vitest';
import { MediaAssetRepository } from '@phobo/database';
import { tenantContext } from '@phobo/shared';
import { MediaService } from './media.service.js';

const orgId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const mediaId = '33333333-3333-4333-8333-333333333333';
const ctx = tenantContext(orgId, userId);

describe('MediaService.delete PUBLISH-01 9b', () => {
  it('trả MEDIA_IN_USE và giữ nguyên storage khi media còn được content tham chiếu', async () => {
    const audit = { record: vi.fn() };
    const service = new MediaService(audit as never);
    const storageDelete = vi.fn();
    (service as unknown as { storage: { delete: typeof storageDelete } }).storage = { delete: storageDelete };

    vi.spyOn(MediaAssetRepository.prototype, 'findById').mockResolvedValue({
      id: mediaId,
      organizationId: orgId,
      storageKey: `${orgId}/2026/11/a.png`,
      thumbnailKey: `${orgId}/2026/11/a.thumb.webp`,
    } as never);
    vi.spyOn(MediaAssetRepository.prototype, 'softDeleteIfUnreferenced').mockResolvedValue('in_use');

    await expect(service.delete(ctx, mediaId)).rejects.toMatchObject({
      code: 'MEDIA_IN_USE',
      status: 409,
      details: { mediaId },
    });
    expect(storageDelete).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});
