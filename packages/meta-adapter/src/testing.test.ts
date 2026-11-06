import { describe, expect, it } from 'vitest';
import { MetaApiError } from './core.js';
import { FakeMetaAdapter } from '@phobo/meta-adapter/testing';

describe('FakeMetaAdapter', () => {
  it('tạo page giả, paginate cursor, capability/snapshot/insights', async () => {
    const fake = new FakeMetaAdapter({ pageSize: 2, now: () => new Date('2026-11-05T12:00:00Z') });
    fake.addPage({
      id: 'p1',
      name: 'Page 1',
      followers: 10,
      insights: [{ metric: 'media_views', period: 'day', date: '2026-11-05T08:00:00Z', value: 42 }],
    });
    fake.addPage({ id: 'p2', name: 'Page 2' });
    fake.addPage({ id: 'p3', name: 'Page 3' });

    const first = await fake.listManagedPages('user-token');
    expect(first.pages.map((page) => page.id)).toEqual(['p1', 'p2']);
    expect(first.next).toBe('fake:2');
    const second = await fake.listManagedPages('user-token', first.next);
    expect(second.pages.map((page) => page.id)).toEqual(['p3']);
    expect(second.next).toBeUndefined();
    await expect(fake.getPageSnapshot('ignored', 'p1')).resolves.toEqual({ followers: 10 });
    await expect(fake.checkCapabilities('fake-page-token-p1')).resolves.toMatchObject({
      canPublish: true,
      canReadInsights: true,
      canManageEngagement: true,
    });
    await expect(
      fake.getPageInsights('ignored', 'p1', ['media_views'], {
        since: '2026-11-05T00:00:00Z',
        until: '2026-11-06T00:00:00Z',
      }),
    ).resolves.toHaveLength(1);
    expect(fake.callCount('listManagedPages')).toBe(2);
  });

  it('failNext chỉ fail đúng 1 call, đếm call, publish/comment/list posts in-memory', async () => {
    const fake = new FakeMetaAdapter({ now: () => new Date('2026-11-05T12:00:00Z') });
    fake.addPage({ id: 'p1', name: 'Page 1' });
    fake.failNext('publish', 'PERMISSION');
    await expect(fake.publish('token', 'p1', { type: 'text', message: 'first' })).rejects.toBeInstanceOf(
      MetaApiError,
    );
    const published = await fake.publish('token', 'p1', { type: 'text', message: 'second' });
    expect(published.providerPostId).toBe('p1_1');
    expect(fake.callCount('publish')).toBe(2);
    const posts = await fake.listPublishedPosts(
      'token',
      'p1',
      '2026-11-05T00:00:00Z',
      '2026-11-06T00:00:00Z',
      10,
    );
    expect(posts).toHaveLength(1);
    await expect(fake.createComment('token', published.providerPostId, 'ok')).resolves.toEqual({
      providerCommentId: 'p1_1_comment_1',
    });
  });

  it('exchangeCode cho phép cấu hình provider user/scopes để test OAuth', async () => {
    const fake = new FakeMetaAdapter({
      providerUserId: 'provider-user-test',
      scopes: ['pages_show_list', 'read_insights'],
      expiresAt: null,
    });
    await expect(fake.exchangeCode('code', 'https://app.test/callback')).resolves.toEqual({
      providerUserId: 'provider-user-test',
      userToken: 'fake-user-token',
      expiresAt: null,
      scopes: ['pages_show_list', 'read_insights'],
    });
  });

  it('fake video and image story expose chunk hooks, upload records and processing state', async () => {
    const fake = new FakeMetaAdapter({ uploadChunkBytes: 4 });
    fake.addPage({ id: 'page', name: 'Page' });
    const hooks: Array<{ index: number; total: number }> = [];
    const video = await fake.publish(
      'token',
      'page',
      {
        type: 'video',
        message: 'test',
        media: { storageKey: 'video.mp4', sha256: 'fake-size:10' },
      },
      undefined,
      {
        beforeMediaUpload: async ({ index, total }) => {
          hooks.push({ index, total });
        },
      },
    );
    expect(hooks).toEqual([
      { index: 0, total: 3 },
      { index: 1, total: 3 },
      { index: 2, total: 3 },
    ]);
    expect(fake.uploads[0]).toMatchObject({ type: 'video', chunks: 3 });
    expect(await fake.getPostPermalink('token', video.providerPostId)).toEqual({
      permalink: null,
      videoStatus: 'processing',
    });
    fake.setPostStatus(video.providerPostId, {
      permalink: 'https://facebook.com/video/1',
      videoStatus: 'ready',
    });
    expect((await fake.getPostPermalink('token', video.providerPostId)).permalink).toBe(
      'https://facebook.com/video/1',
    );
    await fake.publish('token', 'page', {
      type: 'story',
      message: '',
      media: { storageKey: 'photo.jpg', sha256: 'sha' },
    });
    expect(fake.uploads[1]).toMatchObject({ type: 'story', phase: 'photo_stories', chunks: 1 });
  });
});
