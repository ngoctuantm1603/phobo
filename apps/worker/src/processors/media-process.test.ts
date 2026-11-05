import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  markReady: vi.fn(),
  markInvalid: vi.fn(),
  streamGet: vi.fn(),
  listActiveIds: vi.fn(),
  appendIdempotentForOrganization: vi.fn(),
}));

vi.mock('@phobo/database', () => ({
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

import { processMediaJob } from './media-process.js';

describe('MEDIA-01 media_process processor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.FFPROBE_PATH = '__phobo_missing_ffprobe__';
    mocks.markReady.mockResolvedValue({});
    mocks.markInvalid.mockResolvedValue({});
    mocks.streamGet.mockResolvedValue(Readable.from(Buffer.from('video')));
  });

  it('kiểm tra state aggregate trước khi xử lý để retry idempotent', async () => {
    mocks.findById.mockResolvedValue({
      id: 'media-1',
      kind: 'video',
      status: 'processing',
      storageKey: 'org/2026/11/video.mp4',
    });

    await expect(processMediaJob('media-1')).resolves.toBe(true);
    expect(mocks.streamGet).toHaveBeenCalledTimes(1);
    expect(mocks.markReady).toHaveBeenCalledTimes(1);
  });

  it('job lặp lại sau khi aggregate đã ready là no-op', async () => {
    mocks.findById.mockResolvedValue({ id: 'media-1', kind: 'video', status: 'ready' });

    await expect(processMediaJob('media-1')).resolves.toBe(false);
    expect(mocks.streamGet).not.toHaveBeenCalled();
  });
});
