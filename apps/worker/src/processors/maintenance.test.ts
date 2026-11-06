import pino from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessorContext } from './registry.js';

const mocks = vi.hoisted(() => ({
  cleanupRetention: vi.fn(),
  deleteClaimedOlderThan: vi.fn(),
  listOrphanMedia: vi.fn(),
  deleteOrphanMedia: vi.fn(),
  deleteExpiredBefore: vi.fn(),
}));

vi.mock('@phobo/database', () => ({
  DomainEventSystemRepository: class {
    cleanupRetention = mocks.cleanupRetention;
  },
  JobOutboxSystemRepository: class {
    deleteClaimedOlderThan = mocks.deleteClaimedOlderThan;
  },
  MediaAssetSystemRepository: class {
    listOrphanMedia = mocks.listOrphanMedia;
    deleteOrphanMedia = mocks.deleteOrphanMedia;
  },
  MfaChallengeSystemRepository: class {
    deleteExpiredBefore = mocks.deleteExpiredBefore;
  },
}));

import { runMaintenance } from './maintenance.js';

describe('OUTBOX-01 maintenance', () => {
  const storageDelete = vi.fn();
  const logger = pino({ level: 'silent' });
  const ctx = {
    storage: { delete: storageDelete },
    logger,
  } as unknown as ProcessorContext;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cleanupRetention.mockResolvedValue({ deliveries: 2, events: 1 });
    mocks.deleteClaimedOlderThan.mockResolvedValue(3);
    mocks.listOrphanMedia.mockResolvedValue([
      { id: 'm1', storageKey: 'org/a.mp4', thumbnailKey: 'org/a.webp' },
    ]);
    mocks.deleteOrphanMedia.mockResolvedValue(1);
    mocks.deleteExpiredBefore.mockResolvedValue(2);
    storageDelete.mockResolvedValue(undefined);
  });

  it('dọn event/outbox/media theo retention và xóa file trước row', async () => {
    const now = new Date('2026-11-06T00:00:00.000Z');
    await runMaintenance({}, ctx, now);

    expect(mocks.cleanupRetention).toHaveBeenCalledWith(now);
    expect(mocks.deleteClaimedOlderThan).toHaveBeenCalledWith(new Date('2026-10-30T00:00:00.000Z'));
    expect(mocks.listOrphanMedia).toHaveBeenCalledWith(new Date('2026-10-30T00:00:00.000Z'));
    expect(storageDelete).toHaveBeenNthCalledWith(1, 'org/a.mp4');
    expect(storageDelete).toHaveBeenNthCalledWith(2, 'org/a.webp');
    expect(mocks.deleteOrphanMedia).toHaveBeenCalledWith('m1', new Date('2026-10-30T00:00:00.000Z'));
    expect(mocks.deleteExpiredBefore).toHaveBeenCalledWith(new Date('2026-11-05T00:00:00.000Z'));
  });
});
