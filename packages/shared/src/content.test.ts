import { describe, expect, it } from 'vitest';
import { validateContentPayload } from './content.js';

const image = { id: 'i', kind: 'image' as const, status: 'ready' as const };
const video = { id: 'v', kind: 'video' as const, status: 'ready' as const };

describe('CONTENT-01 content validation', () => {
  it('text cần body và không media', () => {
    expect(validateContentPayload('text', { body: 'hello', media: [] })).toEqual([]);
    expect(validateContentPayload('text', { body: '', media: [image] }).map((x) => x.field)).toEqual([
      'body',
      'media_ids',
    ]);
  });

  it('photo/multi/video đúng count + kind + ready', () => {
    expect(validateContentPayload('photo', { media: [image] })).toEqual([]);
    expect(validateContentPayload('multi_photo', { media: [image, image] })).toEqual([]);
    expect(validateContentPayload('video', { media: [video] })).toEqual([]);
    expect(validateContentPayload('story', { media: [image] })).toEqual([]);
    expect(validateContentPayload('story', { media: [video] })).toEqual([]);
    expect(validateContentPayload('story', { media: [image, video] })).toEqual([
      { field: 'media_ids', message: 'Cần đúng 1 media' },
    ]);
    expect(validateContentPayload('reel', { media: [image] })).toEqual([
      { field: 'media_ids', message: 'Sai loại media cho content_type' },
    ]);
    expect(
      validateContentPayload('story', {
        media: [{ ...video, status: 'processing' }],
      }).some((x) => x.message.includes('ready')),
    ).toBe(true);
  });

  it('link chỉ nhận http/https và seed comments có giới hạn', () => {
    expect(validateContentPayload('link', { linkUrl: 'https://example.com' })).toEqual([]);
    expect(validateContentPayload('link', { linkUrl: 'javascript:alert(1)' })[0]?.field).toBe('link_url');
    expect(
      validateContentPayload('text', {
        body: 'x',
        seedComments: Array.from({ length: 11 }, () => 'ok'),
      })[0]?.field,
    ).toBe('seed_comments');
  });
});
