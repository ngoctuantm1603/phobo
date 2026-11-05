import { createHash } from 'node:crypto';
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
      { content_type: 'video' },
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

    await expect(verifyMediaIntegrity(payload, storage)).rejects.toMatchObject({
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

    await expect(verifyMediaIntegrity(payload, { get: async () => bytes })).resolves.toBeUndefined();
  });
});
