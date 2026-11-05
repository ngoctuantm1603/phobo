import { describe, expect, it } from 'vitest';
import { MetaApiError } from '@phobo/meta-adapter';
import { parseRenderedPublication, toMetaPayload } from './publish.js';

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
});
