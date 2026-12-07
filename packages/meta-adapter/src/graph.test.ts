import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_META_CONFIG,
  GraphMetaAdapter,
  TokenBucketRateLimiter,
  createMetaAdapter,
  type MetaAdapterConfig,
} from './index.js';

const config: MetaAdapterConfig = {
  ...DEFAULT_META_CONFIG,
  appId: 'app-123',
  appSecret: 'app-secret-456',
};

function response(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function queuedFetch(...responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (init?.body instanceof Readable) {
      for await (const _chunk of init.body) {
        /* consume stream as native fetch does */
      }
    }
    const next = responses.shift();
    if (!next) throw new Error('test fetch queue empty');
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

describe('GraphMetaAdapter', () => {
  it('buildAuthorizeUrl và exchange code → long-lived token + scopes, không log secret/token', async () => {
    const mock = queuedFetch(
      response({ access_token: 'short-user-token', expires_in: 3600 }),
      response({ access_token: 'long-user-token', expires_in: 5_184_000 }),
      response({
        data: [
          { permission: 'pages_show_list', status: 'granted' },
          { permission: 'pages_manage_posts', status: 'granted' },
          { permission: 'email', status: 'declined' },
        ],
      }),
      response({ id: 'provider-user-123' }),
    );
    const logger = { info: vi.fn() };
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch, logger });
    const authorize = new URL(
      adapter.buildAuthorizeUrl('state-1', 'https://app.test/callback', [
        'pages_show_list',
        'pages_manage_posts',
      ]),
    );
    expect(authorize.origin + authorize.pathname).toBe('https://www.facebook.com/v26.0/dialog/oauth');
    expect(authorize.searchParams.get('client_id')).toBe('app-123');
    expect(authorize.searchParams.get('state')).toBe('state-1');
    expect(authorize.searchParams.get('scope')).toBe('pages_show_list,pages_manage_posts');

    const result = await adapter.exchangeCode('oauth-code', 'https://app.test/callback');
    expect(result.userToken).toBe('long-user-token');
    expect(result.providerUserId).toBe('provider-user-123');
    expect(result.expiresAt).toBeTruthy();
    expect(result.scopes).toEqual(['pages_show_list', 'pages_manage_posts']);
    expect(mock.calls).toHaveLength(4);
    expect(mock.calls[0]!.url).toContain('/v26.0/oauth/access_token');
    expect(mock.calls[0]!.init?.method).toBe('POST');
    expect(mock.calls[1]!.url).toContain('/v26.0/oauth/access_token');
    expect(mock.calls[1]!.init?.method).toBe('POST');
    expect(mock.calls[2]!.init?.headers).toBeInstanceOf(Headers);
    expect((mock.calls[2]!.init?.headers as Headers).get('authorization')).toBe('Bearer long-user-token');
    expect(mock.calls[3]!.url).toContain('/v26.0/me?fields=id');
    const logs = JSON.stringify(logger.info.mock.calls);
    expect(logs).not.toContain('app-secret-456');
    expect(logs).not.toContain('short-user-token');
    expect(logs).not.toContain('long-user-token');
    expect(logs).not.toContain('oauth-code');
  });

  it('B2 listManagedPages map fixture + cursor và Authorization header', async () => {
    const mock = queuedFetch(
      response({
        data: [
          {
            id: '101',
            name: 'Pho Bo One',
            category: 'Food',
            access_token: 'page-token-101',
            tasks: ['CREATE_CONTENT', 'MODERATE', 'ANALYZE'],
            picture: { data: { url: 'https://cdn.test/page.jpg' } },
          },
        ],
        paging: { cursors: { after: 'cursor-next' }, next: 'https://graph.facebook.com/next' },
      }),
    );
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch });
    const result = await adapter.listManagedPages('user-token', 'cursor-prev');
    expect(result).toEqual({
      pages: [
        {
          id: '101',
          name: 'Pho Bo One',
          category: 'Food',
          tasks: ['CREATE_CONTENT', 'MODERATE', 'ANALYZE'],
          pageToken: 'page-token-101',
          pictureUrl: 'https://cdn.test/page.jpg',
        },
      ],
      next: 'cursor-next',
    });
    const url = new URL(mock.calls[0]!.url);
    expect(url.pathname).toBe('/v26.0/me/accounts');
    expect(url.searchParams.get('after')).toBe('cursor-prev');
    expect(url.searchParams.get('limit')).toBe('100');
    expect((mock.calls[0]!.init?.headers as Headers).get('authorization')).toBe('Bearer user-token');
  });

  it('B4/B5 map capabilities, snapshot và insights metricMap ngược', async () => {
    const mock = queuedFetch(
      response({
        data: [{ id: '101', name: 'Test', access_token: 'page-token', tasks: ['CREATE_CONTENT', 'ANALYZE'] }],
      }),
      response({ followers_count: 1234 }),
      response({
        data: [
          {
            name: 'page_post_engagements',
            period: 'day',
            values: [{ value: 55, end_time: '2026-11-05T08:00:00+0000' }],
          },
          {
            name: 'page_media_view',
            period: 'day',
            values: [{ value: 99, end_time: '2026-11-05T08:00:00+0000' }],
          },
        ],
      }),
    );
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch });
    await expect(adapter.checkCapabilities('user-token', '101')).resolves.toMatchObject({
      canPublish: true,
      canReadInsights: true,
      canManageEngagement: false,
    });
    expect(new URL(mock.calls[0]!.url).pathname).toBe('/v26.0/me/accounts');
    expect((mock.calls[0]!.init?.headers as Headers).get('authorization')).toBe('Bearer user-token');
    await expect(adapter.getPageSnapshot('page-token', '101')).resolves.toEqual({ followers: 1234 });
    await expect(
      adapter.getPageInsights('page-token', '101', ['post_engagements', 'media_views'], {
        since: '2026-11-05T00:00:00Z',
        until: '2026-11-06T00:00:00Z',
      }),
    ).resolves.toEqual([
      { metric: 'post_engagements', period: 'day', date: '2026-11-05T08:00:00+0000', value: 55 },
      { metric: 'media_views', period: 'day', date: '2026-11-05T08:00:00+0000', value: 99 },
    ]);
    expect(new URL(mock.calls[2]!.url).searchParams.get('metric')).toBe(
      'page_post_engagements,page_media_view',
    );
  });

  it('never sends followers_count to insights, including a followers-only request', async () => {
    const mock = queuedFetch(response({ data: [] }));
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch });
    const range = { since: '2026-11-01', until: '2026-11-02' };
    expect(await adapter.getPageInsights('token', '101', ['followers_count'], range)).toEqual([]);
    await adapter.getPageInsights('token', '101', ['followers_count', 'media_views'], range);
    expect(mock.calls).toHaveLength(1);
    expect(new URL(mock.calls[0]!.url).searchParams.get('metric')).toBe('page_media_view');
  });

  it('isolates invalid metrics, preserves successful data and reports safe rejection metadata', async () => {
    const invalid = () =>
      response(
        {
          error: {
            code: 100,
            message: '(#100) The value must be a valid insights metric',
            fbtrace_id: 'trace_123',
          },
        },
        400,
      );
    const mock = queuedFetch(
      invalid(),
      response({ data: [{ name: 'page_post_engagements', period: 'day', values: [{ value: 7 }] }] }),
      invalid(),
      response({ data: [{ name: 'page_total_media_view_unique', period: 'day', values: [{ value: 12 }] }] }),
    );
    const logger = { info: vi.fn(), warn: vi.fn() };
    const rejected = vi.fn();
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch, logger });
    const range = { since: '2026-11-01', until: '2026-11-02' };
    const result = await adapter.getPageInsights(
      'private-token',
      '101',
      ['post_engagements', 'media_views', 'media_views_unique'],
      range,
      undefined,
      rejected,
    );
    expect(result).toEqual([
      { metric: 'post_engagements', period: 'day', date: range.until, value: 7 },
      { metric: 'media_views_unique', period: 'day', date: range.until, value: 12 },
    ]);
    expect(mock.calls.map(({ url }) => new URL(url).searchParams.get('metric'))).toEqual([
      'page_post_engagements,page_media_view,page_total_media_view_unique',
      'page_post_engagements',
      'page_media_view',
      'page_total_media_view_unique',
    ]);
    expect(rejected).toHaveBeenCalledExactlyOnceWith('media_views');
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith({
      operation: 'getPageInsights',
      metric: 'page_media_view',
      code: 100,
      fbtrace_id: 'trace_123',
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private-token');
  });

  it.each([
    { code: 190, message: 'Expired token' },
    { code: 100, message: 'Invalid date' },
  ])('does not split unrelated error $code $message', async (error) => {
    const mock = queuedFetch(response({ error }, 400));
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch });
    await expect(
      adapter.getPageInsights('token', '101', ['post_engagements', 'media_views'], {
        since: '2026-11-01',
        until: '2026-11-02',
      }),
    ).rejects.toMatchObject({ code: error.code });
    expect(mock.calls).toHaveLength(1);
  });

  it('reports a single rejected metric without retrying it', async () => {
    const mock = queuedFetch(
      response({ error: { code: 100, message: 'The value must be a valid insights metric' } }, 400),
    );
    const rejected = vi.fn();
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch });
    expect(
      await adapter.getPageInsights(
        'token',
        '101',
        ['media_views'],
        { since: '2026-11-01', until: '2026-11-02' },
        undefined,
        rejected,
      ),
    ).toEqual([]);
    expect(mock.calls).toHaveLength(1);
    expect(rejected).toHaveBeenCalledExactlyOnceWith('media_views');
  });

  it('B7/B13 publish text/link; video requires streaming loader', async () => {
    const mock = queuedFetch(response({ id: '101_1' }), response({ id: '101_2' }));
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch });
    await expect(adapter.publish('page-token', '101', { type: 'text', message: 'hello' })).resolves.toEqual({
      providerPostId: '101_1',
    });
    await expect(
      adapter.publish('page-token', '101', {
        type: 'link',
        message: 'share',
        link: 'https://example.com/post',
      }),
    ).resolves.toEqual({ providerPostId: '101_2' });
    expect((mock.calls[0]!.init?.body as FormData).get('message')).toBe('hello');
    expect((mock.calls[1]!.init?.body as FormData).get('link')).toBe('https://example.com/post');
    await expect(
      adapter.publish('page-token', '101', {
        type: 'video',
        message: 'later',
        media: { storageKey: 'media/v.mp4', sha256: 'abc' },
      }),
    ).rejects.toMatchObject({ kind: 'FATAL' });
    expect(mock.calls).toHaveLength(2);
  });

  it('resumable feed video sends start, multiple transfer chunks and finish with per-chunk heartbeat', async () => {
    const mock = queuedFetch(
      response({ upload_session_id: 'session-1', video_id: 'video-1', start_offset: '0', end_offset: '3' }),
      response({ start_offset: '3', end_offset: '6' }),
      response({ start_offset: '6', end_offset: '8' }),
      response({ start_offset: '8', end_offset: '8' }),
      response({ post_id: 'page_1' }),
    );
    const slice = vi.fn(async (start: number, end: number) => Buffer.alloc(end - start, 1));
    const beforeMediaUpload = vi.fn(async () => undefined);
    const adapter = new GraphMetaAdapter(config, {
      fetch: mock.fetch,
      openMedia: async () => ({
        size: 8,
        contentType: 'video/mp4',
        filename: 'video.mp4',
        stream: () => {
          throw Error('unused');
        },
        slice,
      }),
    });
    await expect(
      adapter.publish(
        'secret-token',
        'page',
        {
          type: 'video',
          message: 'My caption',
          media: { storageKey: 'media/1', sha256: 'sha' },
        },
        undefined,
        { beforeMediaUpload },
      ),
    ).resolves.toEqual({ providerPostId: 'page_1' });
    expect(slice.mock.calls).toEqual([
      [0, 3],
      [3, 6],
      [6, 8],
    ]);
    expect(beforeMediaUpload).toHaveBeenCalledTimes(3);
    expect((mock.calls[0]!.init?.body as FormData).get('upload_phase')).toBe('start');
    expect((mock.calls[1]!.init?.body as FormData).get('upload_phase')).toBe('transfer');
    expect((mock.calls[4]!.init?.body as FormData).get('description')).toBe('My caption');
  });

  it('caps pathological feed-video transfer loops even when Meta advances one byte at a time', async () => {
    const mock = queuedFetch(
      response({
        upload_session_id: 'session-loop',
        video_id: 'video-loop',
        start_offset: '0',
        end_offset: '1',
      }),
      response({ start_offset: '1', end_offset: '2' }),
      response({ start_offset: '2', end_offset: '3' }),
      response({ start_offset: '3', end_offset: '4' }),
      response({ start_offset: '4', end_offset: '5' }),
    );
    const adapter = new GraphMetaAdapter(config, {
      fetch: mock.fetch,
      openMedia: async () => ({
        size: 10,
        contentType: 'video/mp4',
        filename: 'loop.mp4',
        stream: () => {
          throw Error('unused');
        },
        slice: async (start, end) => Buffer.alloc(end - start),
      }),
    });

    await expect(
      adapter.publish('token', 'page', {
        type: 'video',
        message: 'loop guard',
        media: { storageKey: 'key', sha256: 'sha' },
      }),
    ).rejects.toMatchObject({ kind: 'FATAL', message: 'Meta upload không tiến triển' });
    expect(mock.calls).toHaveLength(5);
  });

  it.each([
    { failAt: 1, kind: 'NOT_SENT' },
    { failAt: 2, kind: 'SENT_UNKNOWN' },
  ] as const)('feed upload network failure at call $failAt classified $kind', async ({ failAt, kind }) => {
    const responses = [
      response({ upload_session_id: 's', video_id: 'v', start_offset: '0', end_offset: '4' }),
      response({ start_offset: '4', end_offset: '4' }),
      response({ post_id: 'p' }),
    ];
    const mock = queuedFetch(
      ...responses.map((item, i) => (i === failAt ? new Error('network down') : item)),
    );
    const adapter = new GraphMetaAdapter(config, {
      fetch: mock.fetch,
      openMedia: async () => ({
        size: 4,
        contentType: 'video/mp4',
        filename: 'clip.mp4',
        stream: () => {
          throw Error('unused');
        },
        slice: async () => Buffer.alloc(4),
      }),
    });
    await expect(
      adapter.publish('token', 'page', {
        type: 'video',
        message: 'm',
        media: { storageKey: 'key', sha256: 'sha' },
      }),
    ).rejects.toMatchObject({ kind });
  });

  it('reel sends rupload chunks with OAuth and offsets, then publishes; status lookup returns permalink', async () => {
    const mock = queuedFetch(
      response({
        video_id: 'video-1',
        upload_url: 'https://rupload.facebook.com/video-upload/v26.0/video-1',
      }),
      response({ success: true }),
      response({ video_id: 'video-1' }),
      response({ permalink_url: 'https://facebook.com/reel/1', status: { video_status: 'ready' } }),
    );
    const beforeMediaUpload = vi.fn(async () => undefined);
    const size = 4 * 1024 * 1024 + 2;
    const adapter = new GraphMetaAdapter(config, {
      fetch: mock.fetch,
      openMedia: async () => ({
        size,
        contentType: 'video/mp4',
        filename: 'reel.mp4',
        stream: () => Readable.from([Buffer.alloc(size)]),
        slice: async (start, end) => Buffer.alloc(end - start),
      }),
    });
    await expect(
      adapter.publish(
        'private-token',
        'page',
        {
          type: 'reel',
          message: 'reel',
          media: { storageKey: 'key', sha256: 'sha' },
        },
        undefined,
        { beforeMediaUpload },
      ),
    ).resolves.toEqual({ providerPostId: 'video-1' });
    expect(mock.calls[1]!.url).toContain('rupload.facebook.com');
    expect((mock.calls[1]!.init?.headers as Headers).get('authorization')).toBe('OAuth private-token');
    expect((mock.calls[1]!.init?.headers as Headers).get('offset')).toBe('0');
    expect((mock.calls[1]!.init?.headers as Headers).get('file_size')).toBe(String(size));
    expect(beforeMediaUpload).toHaveBeenCalledTimes(2);
    expect(beforeMediaUpload).toHaveBeenNthCalledWith(1, { storageKey: 'key', index: 0, total: 2 });
    expect(beforeMediaUpload).toHaveBeenNthCalledWith(2, { storageKey: 'key', index: 1, total: 2 });
    expect((mock.calls[2]!.init?.body as FormData).get('video_state')).toBe('PUBLISHED');
    await expect(adapter.getPostPermalink('private-token', 'video-1')).resolves.toEqual({
      permalink: 'https://facebook.com/reel/1',
      videoStatus: 'ready',
    });
    expect(new URL(mock.calls[3]!.url).searchParams.get('fields')).toBe('permalink_url,status{video_status}');
  });

  it('rupload timeout is inactivity per emitted chunk, not one deadline for the whole file', async () => {
    const chunkBytes = 4 * 1024 * 1024;
    const mock = queuedFetch(
      response({ video_id: 'video-slow' }),
      response({ success: true }),
      response({ video_id: 'video-slow' }),
    );
    const beforeMediaUpload = vi.fn(async () => undefined);
    const adapter = new GraphMetaAdapter(config, {
      fetch: mock.fetch,
      uploadTimeoutMs: 30,
      openMedia: async () => ({
        size: chunkBytes + 1,
        contentType: 'video/mp4',
        filename: 'slow-reel.mp4',
        stream: () =>
          Readable.from(
            (async function* () {
              await new Promise((resolve) => setTimeout(resolve, 20));
              yield Buffer.alloc(chunkBytes);
              await new Promise((resolve) => setTimeout(resolve, 20));
              yield Buffer.alloc(1);
            })(),
          ),
        slice: async () => Buffer.alloc(0),
      }),
    });

    await expect(
      adapter.publish(
        'token',
        'page',
        { type: 'reel', message: 'slow but active', media: { storageKey: 'slow.mp4', sha256: 'sha' } },
        undefined,
        { beforeMediaUpload },
      ),
    ).resolves.toEqual({ providerPostId: 'video-slow' });
    expect(beforeMediaUpload).toHaveBeenCalledTimes(2);
    expect(mock.calls).toHaveLength(3);
  });

  it('rupload inactivity timeout before the next chunk remains NOT_SENT', async () => {
    const mock = queuedFetch(response({ video_id: 'video-stalled' }), response({ success: true }));
    const adapter = new GraphMetaAdapter(config, {
      fetch: mock.fetch,
      uploadTimeoutMs: 15,
      openMedia: async () => ({
        size: 4,
        contentType: 'video/mp4',
        filename: 'stalled.mp4',
        stream: () =>
          Readable.from(
            (async function* () {
              await new Promise((resolve) => setTimeout(resolve, 30));
              yield Buffer.alloc(4);
            })(),
          ),
        slice: async () => Buffer.alloc(4),
      }),
    });

    await expect(
      adapter.publish('token', 'page', {
        type: 'story',
        message: '',
        media: { storageKey: 'stalled.mp4', sha256: 'sha' },
      }),
    ).rejects.toMatchObject({ kind: 'NOT_SENT' });
    expect(mock.calls).toHaveLength(2);
  });

  it('rupload network error is NOT_SENT; finish network error is SENT_UNKNOWN', async () => {
    const data = { type: 'story' as const, message: '', media: { storageKey: 'story.mp4', sha256: 'sha' } };
    const openMedia = async () => ({
      size: 4,
      contentType: 'video/mp4',
      filename: 'story.mp4',
      stream: () => Readable.from([Buffer.alloc(4)]),
      slice: async () => Buffer.alloc(4),
    });
    const mid = queuedFetch(response({ video_id: 'v' }), new Error('lost connection'));
    await expect(
      new GraphMetaAdapter(config, { fetch: mid.fetch, openMedia }).publish('token', 'page', data),
    ).rejects.toMatchObject({ kind: 'NOT_SENT' });
    const finish = queuedFetch(
      response({ video_id: 'v' }),
      response({ success: true }),
      new Error('lost connection'),
    );
    await expect(
      new GraphMetaAdapter(config, { fetch: finish.fetch, openMedia }).publish('token', 'page', data),
    ).rejects.toMatchObject({ kind: 'SENT_UNKNOWN' });
  });

  it('getPostPermalink maps processing/error status and preserves permission classification', async () => {
    const mock = queuedFetch(
      response({ permalink_url: '/page/videos/video-1/', status: { video_status: 'READY' } }),
      response({ status: { video_status: 'PROCESSING' } }),
      response({ status: { video_status: 'error' } }),
      response({ error: { code: 190, error_subcode: 463 } }, 400),
    );
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch });

    await expect(adapter.getPostPermalink('token', 'video-1')).resolves.toEqual({
      permalink: 'https://www.facebook.com/page/videos/video-1/',
      videoStatus: 'ready',
    });
    await expect(adapter.getPostPermalink('token', 'video-1')).resolves.toEqual({
      permalink: null,
      videoStatus: 'processing',
    });
    await expect(adapter.getPostPermalink('token', 'video-1')).resolves.toEqual({
      permalink: null,
      videoStatus: 'error',
    });
    await expect(adapter.getPostPermalink('token', 'video-1')).rejects.toMatchObject({
      kind: 'PERMISSION',
      code: 190,
      subcode: 463,
    });
  });

  it('image story stages unpublished photo then finishes photo_stories', async () => {
    const mock = queuedFetch(response({ id: 'photo-1' }), response({ id: 'story-1' }));
    const adapter = new GraphMetaAdapter(config, {
      fetch: mock.fetch,
      openMedia: async () => ({
        size: 4,
        contentType: 'image/jpeg',
        filename: 'pic.jpg',
        stream: () => {
          throw Error('unused');
        },
        slice: async () => Buffer.alloc(4),
      }),
      loadMedia: async () => ({ data: Buffer.from('abcd'), contentType: 'image/jpeg', filename: 'pic.jpg' }),
    });
    await expect(
      adapter.publish('token', 'page', {
        type: 'story',
        message: '',
        media: { storageKey: 'pic.jpg', sha256: 'sha' },
      }),
    ).resolves.toEqual({ providerPostId: 'story-1' });
    expect((mock.calls[0]!.init?.body as FormData).get('published')).toBe('false');
    expect(mock.calls[1]!.url).toContain('/photo_stories');
    expect((mock.calls[1]!.init?.body as FormData).get('photo_id')).toBe('photo-1');
  });

  it('B12 photo 1 ảnh upload trực tiếp; nhiều ảnh unpublished rồi attached_media', async () => {
    const mock = queuedFetch(
      response({ id: 'photo-1', post_id: '101_post_1' }),
      response({ id: 'photo-a' }),
      response({ id: 'photo-b' }),
      response({ id: '101_post_2' }),
    );
    const loadMedia = vi.fn(async (key: string) => ({
      data: new TextEncoder().encode(key),
      contentType: 'image/png',
      filename: `${key.split('/').at(-1)}.png`,
    }));
    const beforeMediaUpload = vi.fn(async () => undefined);
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch, loadMedia });
    await expect(
      adapter.publish(
        'page-token',
        '101',
        {
          type: 'photo',
          message: 'single',
          media: [{ storageKey: 'media/one', sha256: '1' }],
        },
        undefined,
        { beforeMediaUpload },
      ),
    ).resolves.toEqual({ providerPostId: '101_post_1' });
    const singleForm = mock.calls[0]!.init?.body as FormData;
    expect(singleForm.get('message')).toBe('single');
    expect(singleForm.get('source')).toBeInstanceOf(Blob);

    await expect(
      adapter.publish(
        'page-token',
        '101',
        {
          type: 'photo',
          message: 'album',
          media: [
            { storageKey: 'media/a', sha256: 'a' },
            { storageKey: 'media/b', sha256: 'b' },
          ],
        },
        undefined,
        { beforeMediaUpload },
      ),
    ).resolves.toEqual({ providerPostId: '101_post_2' });
    expect((mock.calls[1]!.init?.body as FormData).get('published')).toBe('false');
    expect((mock.calls[2]!.init?.body as FormData).get('published')).toBe('false');
    const feed = mock.calls[3]!.init?.body as FormData;
    expect(feed.get('attached_media[0]')).toBe('{"media_fbid":"photo-a"}');
    expect(feed.get('attached_media[1]')).toBe('{"media_fbid":"photo-b"}');
    expect(loadMedia).toHaveBeenCalledTimes(3);
    expect(beforeMediaUpload.mock.calls.map(([input]) => input)).toEqual([
      { storageKey: 'media/one', index: 0, total: 1 },
      { storageKey: 'media/a', index: 0, total: 2 },
      { storageKey: 'media/b', index: 1, total: 2 },
    ]);
  });

  it('multi-photo upload thứ 2 timeout khi published=false → NOT_SENT để retry an toàn', async () => {
    const mock = queuedFetch(response({ id: 'photo-a' }), new Error('upload timeout'));
    const adapter = new GraphMetaAdapter(config, {
      fetch: mock.fetch,
      loadMedia: async (key) => ({
        data: new TextEncoder().encode(key),
        contentType: 'image/png',
        filename: 'photo.png',
      }),
    });

    await expect(
      adapter.publish('page-token', '101', {
        type: 'photo',
        message: 'album',
        media: [
          { storageKey: 'media/a', sha256: 'a' },
          { storageKey: 'media/b', sha256: 'b' },
        ],
      }),
    ).rejects.toMatchObject({ kind: 'NOT_SENT' });
    expect(mock.calls).toHaveLength(2);
    expect((mock.calls[0]!.init?.body as FormData).get('published')).toBe('false');
    expect((mock.calls[1]!.init?.body as FormData).get('published')).toBe('false');
  });

  it('B9 listPublishedPosts map attachments và createComment POST', async () => {
    const mock = queuedFetch(
      response({
        data: [
          {
            id: '101_9',
            message: 'published',
            permalink_url: 'https://www.facebook.com/101/posts/9',
            created_time: '2026-11-05T09:00:00+0000',
            attachments: { data: [{ type: 'photo', media_type: 'photo' }] },
          },
        ],
      }),
      response({ id: 'comment-1' }),
    );
    const adapter = new GraphMetaAdapter(config, { fetch: mock.fetch });
    await expect(
      adapter.listPublishedPosts('page-token', '101', '2026-11-01', '2026-11-06', 10),
    ).resolves.toEqual([
      {
        id: '101_9',
        message: 'published',
        permalinkUrl: 'https://www.facebook.com/101/posts/9',
        createdTime: '2026-11-05T09:00:00+0000',
        attachments: [{ type: 'photo', mediaType: 'photo' }],
      },
    ]);
    await expect(adapter.createComment('page-token', '101_9', 'thanks')).resolves.toEqual({
      providerCommentId: 'comment-1',
    });
    expect((mock.calls[1]!.init?.body as FormData).get('message')).toBe('thanks');
  });

  it('HTTP 429/code 4 → NOT_SENT + retry-after; write network error → SENT_UNKNOWN', async () => {
    const limiter = new TokenBucketRateLimiter();
    const rate = queuedFetch(
      response({ error: { code: 4, error_subcode: 123 } }, 429, { 'retry-after': '2' }),
    );
    const adapter = new GraphMetaAdapter(config, { fetch: rate.fetch, limiter });
    await expect(adapter.getPageSnapshot('page-token', '101')).rejects.toMatchObject({
      kind: 'NOT_SENT',
      code: 4,
      subcode: 123,
      retryAfterMs: 2000,
    });

    const broken = queuedFetch(new Error('socket reset'));
    const writer = new GraphMetaAdapter(config, { fetch: broken.fetch });
    await expect(
      writer.publish('page-token', '101', { type: 'text', message: 'maybe sent' }),
    ).rejects.toMatchObject({
      kind: 'SENT_UNKNOWN',
    });
  });

  it('X-App-Usage >=90 chặn call kế trước fetch và telemetry chỉ log metadata', async () => {
    const mock = queuedFetch(
      response({ followers_count: 1 }, 200, {
        'x-app-usage': '{"call_count":95,"total_time":3,"total_cputime":4}',
      }),
    );
    const logger = { info: vi.fn() };
    const adapter = new GraphMetaAdapter(config, {
      fetch: mock.fetch,
      logger,
      limiter: new TokenBucketRateLimiter({ highUsageRetryAfterMs: 45_000 }),
    });
    await adapter.getPageSnapshot('sensitive-token', '101');
    await expect(adapter.getPageSnapshot('sensitive-token', '101')).rejects.toMatchObject({
      kind: 'NOT_SENT',
      retryAfterMs: expect.any(Number),
    });
    expect(mock.calls).toHaveLength(1);
    expect(logger.info).toHaveBeenLastCalledWith(
      expect.objectContaining({ op: 'getPageSnapshot', pageId: '101', status: 'blocked' }),
    );
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('sensitive-token');
  });

  it('createMetaAdapter đọc env tối thiểu, mặc định v26.0 và không nhận thiếu secret', () => {
    expect(() => createMetaAdapter({ META_APP_ID: 'a' })).toThrow('META_APP_SECRET');
    const adapter = createMetaAdapter(
      { META_APP_ID: 'a', META_APP_SECRET: 'b' },
      { fetch: queuedFetch().fetch },
    );
    expect(adapter).toBeInstanceOf(GraphMetaAdapter);
    expect(new URL(adapter.buildAuthorizeUrl('state', 'https://app.test/callback', [])).pathname).toBe(
      '/v26.0/dialog/oauth',
    );
  });

  it.each(['v26.0', 'v27.0'])(
    'createMetaAdapter dùng META_GRAPH_VERSION=%s cho Graph/OAuth URL',
    async (graphVersion) => {
      const mock = queuedFetch(response({ data: [] }));
      const adapter = createMetaAdapter(
        { META_APP_ID: 'a', META_APP_SECRET: 'b', META_GRAPH_VERSION: graphVersion },
        { fetch: mock.fetch },
      );
      expect(
        new URL(adapter.buildAuthorizeUrl('state', 'https://app.test/callback', ['pages_show_list']))
          .pathname,
      ).toBe(`/${graphVersion}/dialog/oauth`);
      await adapter.listManagedPages('user-token');
      expect(new URL(mock.calls[0]!.url).pathname).toBe(`/${graphVersion}/me/accounts`);
    },
  );
});
