import { describe, expect, it } from 'vitest';
import { validateContentPayload } from '@phobo/shared/content';

const image = { id: 'image-1', kind: 'image' as const, status: 'ready' as const };
const video = { id: 'video-1', kind: 'video' as const, status: 'ready' as const };

describe('content form validation', () => {
  it('requires body for text', () =>
    expect(validateContentPayload('text', { body: ' ' }).some((issue) => issue.field === 'body')).toBe(true));
  it('allows text body', () => expect(validateContentPayload('text', { body: 'Bài viết' })).toEqual([]));
  it('rejects media in text', () =>
    expect(validateContentPayload('text', { body: 'Bài viết', media: [image] }).length).toBeGreaterThan(0));
  it('requires exactly one photo', () =>
    expect(validateContentPayload('photo', { media: [] }).length).toBeGreaterThan(0));
  it('accepts one photo', () => expect(validateContentPayload('photo', { media: [image] })).toEqual([]));
  it('rejects photo with video', () =>
    expect(validateContentPayload('photo', { media: [video] }).length).toBeGreaterThan(0));
  it('requires at least two photos', () =>
    expect(validateContentPayload('multi_photo', { media: [image] }).length).toBeGreaterThan(0));
  it('accepts multiple photos', () =>
    expect(validateContentPayload('multi_photo', { media: [image, { ...image, id: 'image-2' }] })).toEqual(
      [],
    ));
  it('rejects invalid link', () =>
    expect(validateContentPayload('link', { linkUrl: 'javascript:alert(1)' }).length).toBeGreaterThan(0));
  it('accepts https link', () =>
    expect(validateContentPayload('link', { linkUrl: 'https://example.com' })).toEqual([]));
  it('requires video for reel', () =>
    expect(validateContentPayload('reel', { media: [image] }).length).toBeGreaterThan(0));
  it('accepts video for reel', () => expect(validateContentPayload('reel', { media: [video] })).toEqual([]));
  it('rejects more than ten seed comments', () =>
    expect(
      validateContentPayload('text', { body: 'Bài', seedComments: Array(11).fill('Cảm ơn') }).length,
    ).toBeGreaterThan(0));
  it('rejects processing media', () =>
    expect(
      validateContentPayload('photo', { media: [{ ...image, status: 'processing' }] }).length,
    ).toBeGreaterThan(0));
});
