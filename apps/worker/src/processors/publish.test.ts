import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { MetaApiError } from '@phobo/meta-adapter';
import { parseRenderedPublication, toMetaPayload, verifyMediaIntegrity } from './publish.js';

describe('frozen publication payload', () => {
  it('converts the immutable image payload to the Meta adapter contract', () => {
    const mediaHash = 'a'.repeat(64);
    const payload = parseRenderedPublication({
      content_type: 'photo',
      body: 'approved version',
      media: [{ media_id: 'media-1', storage_key: 'org/asset.png', sha256: mediaHash }],
      seed_comments: ['first'],
    });
    expect(toMetaPayload(payload)).toEqual({
      type: 'photo',
      message: 'approved version',
      media: [{ storageKey: 'org/asset.png', sha256: mediaHash }],
    });
  });
  it('rejects unsupported types, invalid hashes and excessive seed comments', () => {
    for (const input of [
      { content_type: 'audio' },
      { content_type: 'photo', media: [{ storage_key: 'a', sha256: 'bad' }] },
      { content_type: 'text', seed_comments: Array(11).fill('too many') },
    ]) {
      expect(() => parseRenderedPublication(input)).toThrow(MetaApiError);
    }
  });

  it('fails fatally with MEDIA_CHANGED before provider upload when stored bytes differ', async () => {
    const expected = createHash('sha256').update('approved').digest('hex');
    const payload = parseRenderedPublication({
      content_type: 'photo',
      media: [{ media_id: 'media-1', storage_key: 'org/asset.png', sha256: expected }],
    });
    const storage = { get: vi.fn(async () => Buffer.from('changed')) };

    await expect(
      verifyMediaIntegrity(payload, { ...storage, streamGet: vi.fn(async () => Readable.from([])) }),
    ).rejects.toMatchObject({
      name: 'MetaApiError',
      kind: 'FATAL',
      message: 'MEDIA_CHANGED',
    });
  });

  it('accepts media whose bytes still match the frozen sha256', async () => {
    const bytes = Buffer.from('approved');
    const expected = createHash('sha256').update(bytes).digest('hex');
    const payload = parseRenderedPublication({
      content_type: 'photo',
      media: [{ media_id: 'media-1', storage_key: 'org/asset.png', sha256: expected }],
    });

    await expect(
      verifyMediaIntegrity(payload, { get: async () => bytes, streamGet: async () => Readable.from([]) }),
    ).resolves.toEqual({ fileSize: null });
  });

  it('maps video/reel/story to exactly one streamed media object', () => {
    const mediaHash = 'b'.repeat(64);
    for (const contentType of ['video', 'reel', 'story'] as const) {
      const payload = parseRenderedPublication({
        content_type: contentType,
        body: 'video caption',
        media: [{ media_id: 'media-1', storage_key: 'org/video.mp4', sha256: mediaHash }],
      });
      expect(toMetaPayload(payload)).toEqual({
        type: contentType,
        message: 'video caption',
        media: { storageKey: 'org/video.mp4', sha256: mediaHash },
      });
    }

    const bad = parseRenderedPublication({
      content_type: 'video',
      media: [
        { media_id: 'media-1', storage_key: 'org/a.mp4', sha256: mediaHash },
        { media_id: 'media-2', storage_key: 'org/b.mp4', sha256: mediaHash },
      ],
    });
    expect(() => toMetaPayload(bad)).toThrowError(expect.objectContaining({ message: 'MEDIA_SHAPE' }));
  });

  it('verifies video sha256 through streamGet without reading the complete file through get', async () => {
    const chunks = [Buffer.from('video-'), Buffer.from('bytes')];
    const bytes = Buffer.concat(chunks);
    const expected = createHash('sha256').update(bytes).digest('hex');
    const payload = parseRenderedPublication({
      content_type: 'video',
      media: [{ media_id: 'media-1', storage_key: 'org/video.mp4', sha256: expected }],
    });
    const get = vi.fn(async () => bytes);
    const streamGet = vi.fn(async () => Readable.from(chunks));

    await expect(verifyMediaIntegrity(payload, { get, streamGet })).resolves.toEqual({
      fileSize: bytes.length,
    });
    expect(streamGet).toHaveBeenCalledWith('org/video.mp4');
    expect(get).not.toHaveBeenCalled();
  });
});
