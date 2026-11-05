import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  claimBatch: vi.fn(),
  ack: vi.fn(),
  markFailed: vi.fn(),
  findById: vi.fn(),
  markReady: vi.fn(),
  markInvalid: vi.fn(),
  streamGet: vi.fn(),
  listActiveIds: vi.fn(),
  appendIdempotentForOrganization: vi.fn(),
}));

vi.mock('@phobo/database', () => ({
  JobOutboxSystemRepository: class {
    claimBatch = mocks.claimBatch;
    ack = mocks.ack;
    markFailed = mocks.markFailed;
  },
  MediaAssetSystemRepository: class {
    findById = mocks.findById;
    markReady = mocks.markReady;
    markInvalid = mocks.markInvalid;
  },
  OrganizationRepository: class {
    listActiveIds = mocks.listActiveIds;
  },
  DomainEventSystemRepository: class {
    appendIdempotentForOrganization = mocks.appendIdempotentForOrganization;
  },
}));

vi.mock('@phobo/storage', () => ({
  createStorage: () => ({ streamGet: mocks.streamGet }),
}));

import { processMediaBatch } from './media-process.js';

describe('MEDIA-01 media_process outbox consumer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.FFPROBE_PATH = '__phobo_missing_ffprobe__';
    mocks.ack.mockResolvedValue(1);
    mocks.markFailed.mockResolvedValue({});
    mocks.markReady.mockResolvedValue({});
    mocks.markInvalid.mockResolvedValue({});
    mocks.streamGet.mockResolvedValue(Readable.from(Buffer.from('video')));
  });

  it('hai vòng chạy song song chỉ xử lý một outbox job đã claim', async () => {
    let claimed = false;
    mocks.claimBatch.mockImplementation(async () => {
      if (claimed) return [];
      claimed = true;
      return [{ id: 'job-1', kind: 'media_process', aggregateId: 'media-1' }];
    });
    mocks.findById.mockResolvedValue({
      id: 'media-1',
      kind: 'video',
      status: 'processing',
      storageKey: 'org/2026/11/video.mp4',
    });

    const result = await Promise.all([processMediaBatch(), processMediaBatch()]);

    expect(result.sort()).toEqual([0, 1]);
    expect(mocks.streamGet).toHaveBeenCalledTimes(1);
    expect(mocks.markReady).toHaveBeenCalledTimes(1);
    expect(mocks.ack).toHaveBeenCalledTimes(1);
    expect(mocks.ack).toHaveBeenCalledWith(['job-1']);
  });

  it('outbox kind khác được thả lại cho OUTBOX-01 thay vì bị nuốt', async () => {
    mocks.claimBatch.mockResolvedValue([{ id: 'job-publish', kind: 'publish', aggregateId: 'post-1' }]);

    await expect(processMediaBatch()).resolves.toBe(0);

    expect(mocks.markFailed).toHaveBeenCalledWith('job-publish', 'OUTBOX-01 chưa có handler');
    expect(mocks.findById).not.toHaveBeenCalled();
    expect(mocks.ack).not.toHaveBeenCalled();
  });
});
