import { describe, expect, it } from 'vitest';
import { publicationFingerprint } from '@phobo/shared';
import type { PublishedPost } from '@phobo/meta-adapter';
import { matchesPublishedPost } from './reconcile.js';
import { parseRenderedPublication } from './publish.js';

function post(overrides: Partial<PublishedPost> = {}): PublishedPost {
  return {
    id: 'page_1',
    message: 'Approved body',
    createdTime: '2026-11-06T00:00:00.000Z',
    permalinkUrl: 'https://facebook.test/page_1',
    attachments: [],
    ...overrides,
  };
}

describe('publication reconcile fingerprint matching', () => {
  it('matches a unique text candidate from its provider message', () => {
    const payload = parseRenderedPublication({ content_type: 'text', body: 'Approved body' });
    const fingerprint = publicationFingerprint({ pageId: 'page', contentType: 'text', body: payload.body });

    expect(matchesPublishedPost(post(), 'page', payload, fingerprint)).toBe(true);
    expect(matchesPublishedPost(post({ message: 'Different' }), 'page', payload, fingerprint)).toBe(false);
  });

  it('never auto-matches photo candidates because provider data lacks the original media hash', () => {
    const media = [{ media_id: 'm1', storage_key: 'org/m1.jpg', sha256: 'a'.repeat(64) }];
    const payload = parseRenderedPublication({ content_type: 'photo', body: 'Approved body', media });
    const fingerprint = publicationFingerprint({
      pageId: 'page',
      contentType: 'photo',
      body: payload.body,
      media: payload.media,
    });

    expect(
      matchesPublishedPost(
        post({ attachments: [{ type: 'photo', mediaType: 'photo' }] }),
        'page',
        payload,
        fingerprint,
      ),
    ).toBe(false);
    expect(matchesPublishedPost(post(), 'page', payload, fingerprint)).toBe(false);
  });

  it('never auto-matches links because provider data lacks the original target URL', () => {
    const payload = parseRenderedPublication({
      content_type: 'link',
      body: 'Approved body',
      link: 'https://example.test/article',
    });
    const fingerprint = publicationFingerprint({
      pageId: 'page',
      contentType: 'link',
      body: payload.body,
      link: payload.link,
    });

    expect(matchesPublishedPost(post(), 'page', payload, fingerprint)).toBe(false);
    expect(
      matchesPublishedPost(
        post({ attachments: [{ type: 'photo', mediaType: 'photo' }] }),
        'page',
        payload,
        fingerprint,
      ),
    ).toBe(false);
  });
});
