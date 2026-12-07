import { Readable } from 'node:stream';
import {
  DEFAULT_META_CONFIG,
  MetaApiError,
  capabilitiesFromTasks,
  classifyGraphError,
  type FrozenPayload,
  type InternalMetric,
  type LoadedMetaMedia,
  type ManagedPage,
  type MetaAdapter,
  type MetaAdapterConfig,
  type MetaAdapterOptions,
  type MetaOperation,
  type MetaUsageSnapshot,
  type MetricPoint,
  type PageCapabilities,
  type PublishHooks,
  type PublishedPost,
} from './core.js';
import { TokenBucketRateLimiter } from './limiter.js';

const GRAPH_HOST = 'https://graph.facebook.com';
const OAUTH_HOST = 'https://www.facebook.com';
const DEFAULT_READ_TIMEOUT_MS = 8_000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;
const DEFAULT_RATE_LIMIT_RETRY_MS = 1_000;
const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

interface GraphErrorBody {
  error?: {
    code?: number;
    error_subcode?: number;
    type?: string;
    message?: string;
    fbtrace_id?: string;
  };
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  token?: string;
  pageId?: string;
  query?: Record<string, string | number | undefined>;
  body?: FormData | URLSearchParams | Uint8Array | Readable;
  headers?: Record<string, string>;
  /** null disables the request-wide deadline (used by streamed rupload). */
  timeoutMs?: number | null;
  write?: boolean;
  /** Upload staging is safe to restart, despite each request being a write. */
  staging?: boolean;
  signal?: AbortSignal;
}

export interface MetaAdapterEnv {
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_GRAPH_VERSION?: string;
}

export class GraphMetaAdapter implements MetaAdapter {
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly logger: MetaAdapterOptions['logger'];
  private readonly limiter: NonNullable<MetaAdapterOptions['limiter']>;
  private readonly readTimeoutMs: number;
  private readonly uploadTimeoutMs: number;

  constructor(
    private readonly config: MetaAdapterConfig,
    private readonly options: MetaAdapterOptions = {},
  ) {
    if (!options.fetch && typeof globalThis.fetch !== 'function') {
      throw new Error('GraphMetaAdapter cần fetch implementation');
    }
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.logger = options.logger;
    this.limiter = options.limiter ?? new TokenBucketRateLimiter();
    this.readTimeoutMs = options.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    this.uploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  }

  buildAuthorizeUrl(state: string, redirectUri: string, scopes: readonly string[]): string {
    const url = new URL(`${OAUTH_HOST}/${this.config.graphVersion}/dialog/oauth`);
    url.searchParams.set('client_id', this.config.appId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('scope', scopes.join(','));
    return url.toString();
  }

  async exchangeCode(
    code: string,
    redirectUri: string,
    signal?: AbortSignal,
  ): Promise<{
    providerUserId: string;
    userToken: string;
    expiresAt: string | null;
    scopes: string[];
  }> {
    const shortBody = new URLSearchParams();
    shortBody.set('client_id', this.config.appId);
    shortBody.set('client_secret', this.config.appSecret);
    shortBody.set('redirect_uri', redirectUri);
    shortBody.set('code', code);
    const short = await this.requestJson<{ access_token: string; expires_in?: number }>(
      'exchangeCode',
      'oauth/access_token',
      {
        method: 'POST',
        body: shortBody,
        signal,
      },
    );
    const longBody = new URLSearchParams();
    longBody.set('grant_type', 'fb_exchange_token');
    longBody.set('client_id', this.config.appId);
    longBody.set('client_secret', this.config.appSecret);
    longBody.set('fb_exchange_token', short.access_token);
    const long = await this.requestJson<{ access_token: string; expires_in?: number }>(
      'exchangeLongLivedToken',
      'oauth/access_token',
      {
        method: 'POST',
        body: longBody,
        signal,
      },
    );
    const permissions = await this.requestJson<{
      data?: Array<{ permission?: string; status?: string }>;
    }>('listScopes', 'me/permissions', { token: long.access_token, signal });
    const profile = await this.requestJson<{ id?: string }>('getUserProfile', 'me', {
      query: { fields: 'id' },
      token: long.access_token,
      signal,
    });
    const expiresIn = long.expires_in ?? short.expires_in ?? 60 * 24 * 60 * 60;
    return {
      providerUserId: requiredId(profile.id, 'getUserProfile'),
      userToken: long.access_token,
      expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null,
      scopes: (permissions.data ?? [])
        .filter((item) => item.status === 'granted' && typeof item.permission === 'string')
        .map((item) => item.permission as string),
    };
  }

  async listManagedPages(
    userToken: string,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<{ pages: ManagedPage[]; next?: string }> {
    const response = await this.requestJson<{
      data?: Array<{
        id?: string;
        name?: string;
        category?: string;
        access_token?: string;
        tasks?: string[];
        picture?: { data?: { url?: string } };
      }>;
      paging?: { cursors?: { after?: string }; next?: string };
    }>('listManagedPages', 'me/accounts', {
      token: userToken,
      query: {
        fields: 'id,name,category,access_token,tasks,picture.width(80).height(80)',
        limit: 100,
        after: cursor,
      },
      signal,
    });
    const pages = (response.data ?? [])
      .filter((page) => Boolean(page.id && page.name && page.access_token))
      .map((page) => ({
        id: page.id as string,
        name: page.name as string,
        category: page.category ?? null,
        tasks: page.tasks ?? [],
        pageToken: page.access_token as string,
        pictureUrl: page.picture?.data?.url ?? null,
      }));
    const next = response.paging?.next ? response.paging.cursors?.after : undefined;
    return next ? { pages, next } : { pages };
  }

  async checkCapabilities(
    userToken: string,
    pageId: string,
    signal?: AbortSignal,
  ): Promise<PageCapabilities> {
    let cursor: string | undefined;
    for (let index = 0; index < 100; index++) {
      const result = await this.listManagedPages(userToken, cursor, signal);
      const page = result.pages.find((item) => item.id === pageId);
      if (page) return capabilitiesFromTasks(page.tasks);
      if (!result.next) break;
      cursor = result.next;
    }
    throw new MetaApiError('PERMISSION', 'Page không có trong /me/accounts');
  }

  async getPageSnapshot(
    pageToken: string,
    pageId: string,
    signal?: AbortSignal,
  ): Promise<{ followers: number }> {
    const response = await this.requestJson<{ followers_count?: number }>('getPageSnapshot', pageId, {
      token: pageToken,
      pageId,
      query: { fields: 'followers_count' },
      signal,
    });
    return { followers: numberOrZero(response.followers_count) };
  }

  async getPageInsights(
    pageToken: string,
    pageId: string,
    metrics: InternalMetric[],
    range: { since: string; until: string },
    signal?: AbortSignal,
    onMetricRejected?: (metric: InternalMetric) => void,
  ): Promise<MetricPoint[]> {
    // followers_count is a Page field, not an /insights metric.
    const insightMetrics = metrics.filter((metric) => metric !== 'followers_count');
    if (insightMetrics.length === 0) return [];
    const providerMetrics = insightMetrics.map((metric) => this.config.metricMap[metric]);
    const reverse = new Map(
      providerMetrics.map((provider, index) => [provider, insightMetrics[index] as InternalMetric]),
    );
    type InsightsResponse = {
      data?: Array<{
        name?: string;
        period?: string;
        values?: Array<{ value?: unknown; end_time?: string }>;
      }>;
    };
    const request = (names: string[]) =>
      this.requestJson<InsightsResponse>('getPageInsights', `${pageId}/insights`, {
        token: pageToken,
        pageId,
        query: { metric: names.join(','), period: 'day', since: range.since, until: range.until },
        signal,
      });
    const isInvalidMetric = (error: unknown) =>
      error instanceof MetaApiError &&
      error.code === 100 &&
      /valid insights metric/i.test(error.details?.metaMessage ?? error.message);
    let responses: InsightsResponse[];
    try {
      responses = [await request(providerMetrics)];
    } catch (error) {
      if (!isInvalidMetric(error)) throw error;
      responses = [];
      for (const [index, provider] of providerMetrics.entries()) {
        try {
          if (providerMetrics.length === 1) throw error;
          responses.push(await request([provider]));
        } catch (singleError) {
          if (!isInvalidMetric(singleError)) throw singleError;
          const metric = insightMetrics[index]!;
          const graphError = singleError as MetaApiError;
          this.logger?.warn?.({
            operation: 'getPageInsights',
            metric: provider,
            code: 100,
            ...(graphError.details?.fbtrace_id
              ? { fbtrace_id: graphError.details.fbtrace_id.replace(/[^a-zA-Z0-9_-]/g, '') }
              : {}),
          });
          onMetricRejected?.(metric);
        }
      }
    }
    const points: MetricPoint[] = [];
    for (const response of responses)
      for (const series of response.data ?? []) {
        const metric = series.name ? reverse.get(series.name) : undefined;
        if (!metric) continue;
        const period = series.period === 'lifetime' ? 'lifetime' : 'day';
        for (const value of series.values ?? []) {
          if (typeof value.value !== 'number' || !Number.isFinite(value.value)) continue;
          points.push({
            metric,
            period,
            date: value.end_time ?? range.until,
            value: value.value,
          });
        }
      }
    return points;
  }

  async publish(
    pageToken: string,
    pageId: string,
    payload: FrozenPayload,
    signal?: AbortSignal,
    hooks?: PublishHooks,
  ): Promise<{ providerPostId: string; permalink?: string }> {
    if (payload.type === 'video' || payload.type === 'reel' || payload.type === 'story') {
      return this.publishVideoMedia(pageToken, pageId, payload, signal, hooks);
    }
    if (payload.type === 'photo') return this.publishPhotos(pageToken, pageId, payload, signal, hooks);

    const form = new FormData();
    form.set('message', payload.message);
    if (payload.type === 'link') form.set('link', payload.link);
    const response = await this.requestJson<{ id?: string }>('publish', `${pageId}/feed`, {
      method: 'POST',
      token: pageToken,
      pageId,
      body: form,
      write: true,
      signal,
    });
    return { providerPostId: requiredId(response.id, 'publish') };
  }

  async getPostPermalink(
    pageToken: string,
    postId: string,
    signal?: AbortSignal,
  ): Promise<{ permalink: string | null; videoStatus: 'processing' | 'ready' | 'error' | null }> {
    const response = await this.requestJson<{
      permalink_url?: string;
      status?: { video_status?: string } | string;
    }>('getPostPermalink', postId, {
      token: pageToken,
      query: { fields: 'permalink_url,status{video_status}' },
      signal,
    });
    const rawStatus = typeof response.status === 'string' ? response.status : response.status?.video_status;
    const status = rawStatus?.toLowerCase();
    const permalink = response.permalink_url ?? null;
    return {
      permalink: permalink?.startsWith('/') ? `https://www.facebook.com${permalink}` : permalink,
      videoStatus:
        status === 'error' || status === 'failed'
          ? 'error'
          : status === 'ready' || status === 'published' || status === 'complete'
            ? 'ready'
            : status
              ? 'processing'
              : null,
    };
  }

  private async publishVideoMedia(
    pageToken: string,
    pageId: string,
    payload: Extract<FrozenPayload, { type: 'video' | 'reel' | 'story' }>,
    signal?: AbortSignal,
    hooks?: PublishHooks,
  ): Promise<{ providerPostId: string; permalink?: string }> {
    const key = payload.media.storageKey;
    if (!this.options.openMedia) throw new MetaApiError('FATAL', 'Meta media stream chưa được cấu hình');
    const media = await this.options.openMedia(key);
    if (!Number.isSafeInteger(media.size) || media.size <= 0)
      throw new MetaApiError('FATAL', 'Kích thước media không hợp lệ');

    if (payload.type === 'story' && media.contentType.startsWith('image/')) {
      if (!this.options.loadMedia) throw new MetaApiError('FATAL', 'Meta image loader chưa được cấu hình');
      const image = await this.options.loadMedia(key);
      const form = mediaForm(image);
      form.set('published', 'false');
      await hooks?.beforeMediaUpload?.({ storageKey: key, index: 0, total: 1 });
      const staged = await this.requestJson<{ id?: string }>('uploadPhoto', `${pageId}/photos`, {
        method: 'POST',
        token: pageToken,
        pageId,
        body: form,
        write: true,
        staging: true,
        timeoutMs: this.uploadTimeoutMs,
        signal,
      });
      const story = new FormData();
      story.set('photo_id', requiredId(staged.id, 'uploadPhoto'));
      const posted = await this.requestJson<{ id?: string; post_id?: string }>(
        'publish',
        `${pageId}/photo_stories`,
        {
          method: 'POST',
          token: pageToken,
          pageId,
          body: story,
          write: true,
          timeoutMs: this.uploadTimeoutMs,
          signal,
        },
      );
      return { providerPostId: requiredId(posted.post_id ?? posted.id, 'publish') };
    }
    if (!media.contentType.startsWith('video/')) throw new MetaApiError('FATAL', 'Media phải là video');
    if (payload.type === 'video')
      return this.publishFeedVideo(pageToken, pageId, payload.message, key, media, signal, hooks);
    return this.publishRupload(pageToken, pageId, payload, key, media, signal, hooks);
  }

  private async publishFeedVideo(
    token: string,
    pageId: string,
    message: string,
    key: string,
    media: { size: number; slice(start: number, end: number): Promise<Buffer> },
    signal?: AbortSignal,
    hooks?: PublishHooks,
  ): Promise<{ providerPostId: string }> {
    const start = new FormData();
    start.set('upload_phase', 'start');
    start.set('file_size', String(media.size));
    const session = await this.requestJson<{
      upload_session_id?: string;
      video_id?: string;
      start_offset?: string;
      end_offset?: string;
    }>('uploadVideo', `${pageId}/videos`, {
      method: 'POST',
      token,
      pageId,
      body: start,
      write: true,
      staging: true,
      timeoutMs: this.uploadTimeoutMs,
      signal,
    });
    const sessionId = requiredId(session.upload_session_id, 'uploadVideo');
    const videoId = requiredId(session.video_id, 'uploadVideo');
    let offset = parseOffset(session.start_offset, 0);
    let end = parseOffset(session.end_offset, Math.min(media.size, UPLOAD_CHUNK_BYTES));
    let index = 0;
    const estimatedTotal = Math.ceil(media.size / Math.max(1, end - offset));
    while (offset < media.size) {
      if (end <= offset || end > media.size)
        throw new MetaApiError('FATAL', 'Meta upload offset không hợp lệ');
      if (++index > Math.ceil(media.size / UPLOAD_CHUNK_BYTES) * 2 + 2)
        throw new MetaApiError('FATAL', 'Meta upload không tiến triển');
      await hooks?.beforeMediaUpload?.({
        storageKey: key,
        index: index - 1,
        total: Math.max(index, estimatedTotal),
      });
      const bytes = await media.slice(offset, end);
      if (bytes.byteLength !== end - offset) throw new MetaApiError('NOT_SENT', 'Media chunk không đủ byte');
      const form = new FormData();
      form.set('upload_phase', 'transfer');
      form.set('upload_session_id', sessionId);
      form.set('start_offset', String(offset));
      form.set('video_file_chunk', new Blob([new Uint8Array(bytes)]), 'chunk.bin');
      const part = await this.requestJson<{ start_offset?: string; end_offset?: string }>(
        'uploadVideo',
        `${pageId}/videos`,
        {
          method: 'POST',
          token,
          pageId,
          body: form,
          write: true,
          staging: true,
          timeoutMs: this.uploadTimeoutMs,
          signal,
        },
      );
      const next = parseOffset(part.start_offset, end);
      if (next <= offset) throw new MetaApiError('NOT_SENT', 'Meta upload không tiến triển');
      offset = next;
      end = parseOffset(part.end_offset, Math.min(media.size, offset + UPLOAD_CHUNK_BYTES));
    }
    const finish = new FormData();
    finish.set('upload_phase', 'finish');
    finish.set('upload_session_id', sessionId);
    finish.set('description', message);
    const posted = await this.requestJson<{ post_id?: string; video_id?: string; id?: string }>(
      'publish',
      `${pageId}/videos`,
      {
        method: 'POST',
        token,
        pageId,
        body: finish,
        write: true,
        timeoutMs: this.uploadTimeoutMs,
        signal,
      },
    );
    return { providerPostId: posted.post_id ?? posted.video_id ?? posted.id ?? videoId };
  }

  private async publishRupload(
    token: string,
    pageId: string,
    payload: Extract<FrozenPayload, { type: 'video' | 'reel' | 'story' }>,
    key: string,
    media: { size: number; stream(): Readable },
    signal?: AbortSignal,
    hooks?: PublishHooks,
  ): Promise<{ providerPostId: string }> {
    const endpoint = payload.type === 'reel' ? 'video_reels' : 'video_stories';
    const startForm = new FormData();
    startForm.set('upload_phase', 'start');
    const started = await this.requestJson<{ video_id?: string; upload_url?: string }>(
      'uploadVideo',
      `${pageId}/${endpoint}`,
      {
        method: 'POST',
        token,
        pageId,
        body: startForm,
        write: true,
        staging: true,
        timeoutMs: this.uploadTimeoutMs,
        signal,
      },
    );
    const videoId = requiredId(started.video_id, 'uploadVideo');
    const uploadUrl =
      started.upload_url ??
      `https://rupload.facebook.com/video-upload/${this.config.graphVersion}/${videoId}`;
    if (!/^https:\/\/rupload\.facebook\.com\//.test(uploadUrl))
      throw new MetaApiError('FATAL', 'Meta rupload URL không hợp lệ');
    const inactivity = createInactivitySignal(signal, this.uploadTimeoutMs);
    const binary = Readable.from(videoChunkStream(media, key, hooks, inactivity.signal, inactivity.reset));
    try {
      await this.requestJson<Record<string, unknown>>('uploadVideo', uploadUrl, {
        method: 'POST',
        token,
        pageId,
        body: binary,
        write: true,
        staging: true,
        headers: {
          authorization: `OAuth ${token}`,
          offset: '0',
          file_size: String(media.size),
          'content-type': 'application/octet-stream',
        },
        timeoutMs: null,
        signal: inactivity.signal,
      });
    } finally {
      inactivity.cleanup();
      binary.destroy();
    }
    const finish = new FormData();
    finish.set('upload_phase', 'finish');
    finish.set('video_id', videoId);
    if (payload.type === 'reel') {
      finish.set('video_state', 'PUBLISHED');
      finish.set('description', payload.message);
    }
    const posted = await this.requestJson<{ post_id?: string; video_id?: string; id?: string }>(
      'publish',
      `${pageId}/${endpoint}`,
      {
        method: 'POST',
        token,
        pageId,
        body: finish,
        write: true,
        timeoutMs: this.uploadTimeoutMs,
        signal,
      },
    );
    return { providerPostId: posted.post_id ?? posted.video_id ?? posted.id ?? videoId };
  }

  async listPublishedPosts(
    pageToken: string,
    pageId: string,
    since: string,
    until: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<PublishedPost[]> {
    const response = await this.requestJson<{
      data?: Array<{
        id?: string;
        message?: string;
        permalink_url?: string;
        created_time?: string;
        attachments?: { data?: Array<{ type?: string; media_type?: string }> };
      }>;
    }>('listPublishedPosts', `${pageId}/published_posts`, {
      token: pageToken,
      pageId,
      query: {
        fields: 'id,message,permalink_url,created_time,attachments{type,media_type}',
        since,
        until,
        limit,
      },
      signal,
    });
    return (response.data ?? [])
      .filter((post) => Boolean(post.id && post.created_time))
      .map((post) => ({
        id: post.id as string,
        message: post.message ?? null,
        createdTime: post.created_time as string,
        permalinkUrl: post.permalink_url ?? null,
        attachments: (post.attachments?.data ?? []).map((attachment) => ({
          type: attachment.type ?? 'unknown',
          mediaType: attachment.media_type ?? null,
        })),
      }));
  }

  async createComment(
    pageToken: string,
    objectId: string,
    message: string,
    signal?: AbortSignal,
  ): Promise<{ providerCommentId: string }> {
    const form = new FormData();
    form.set('message', message);
    const response = await this.requestJson<{ id?: string }>('createComment', `${objectId}/comments`, {
      method: 'POST',
      token: pageToken,
      body: form,
      write: true,
      signal,
    });
    return { providerCommentId: requiredId(response.id, 'createComment') };
  }

  private async publishPhotos(
    pageToken: string,
    pageId: string,
    payload: Extract<FrozenPayload, { type: 'photo' }>,
    signal?: AbortSignal,
    hooks?: PublishHooks,
  ): Promise<{ providerPostId: string }> {
    if (payload.media.length === 0) throw new MetaApiError('FATAL', 'Bài ảnh không có media');
    if (!this.options.loadMedia) throw new MetaApiError('FATAL', 'Meta media loader chưa được cấu hình');

    if (payload.media.length === 1) {
      const media = await this.options.loadMedia(payload.media[0]!.storageKey);
      const form = mediaForm(media);
      form.set('message', payload.message);
      await hooks?.beforeMediaUpload?.({ storageKey: payload.media[0]!.storageKey, index: 0, total: 1 });
      const response = await this.requestJson<{ id?: string; post_id?: string }>(
        'uploadPhoto',
        `${pageId}/photos`,
        {
          method: 'POST',
          token: pageToken,
          pageId,
          body: form,
          write: true,
          timeoutMs: this.uploadTimeoutMs,
          signal,
        },
      );
      return { providerPostId: requiredId(response.post_id ?? response.id, 'uploadPhoto') };
    }

    const mediaIds: string[] = [];
    for (const [index, item] of payload.media.entries()) {
      const media = await this.options.loadMedia(item.storageKey);
      const form = mediaForm(media);
      form.set('published', 'false');
      await hooks?.beforeMediaUpload?.({ storageKey: item.storageKey, index, total: payload.media.length });
      const response = await this.requestJson<{ id?: string }>('uploadPhoto', `${pageId}/photos`, {
        method: 'POST',
        token: pageToken,
        pageId,
        body: form,
        // Unpublished upload chỉ tạo media staging, chưa tạo post. Retry sau network timeout là an toàn.
        write: false,
        timeoutMs: this.uploadTimeoutMs,
        signal,
      });
      mediaIds.push(requiredId(response.id, 'uploadPhoto'));
    }
    const form = new FormData();
    form.set('message', payload.message);
    mediaIds.forEach((id, index) => form.set(`attached_media[${index}]`, JSON.stringify({ media_fbid: id })));
    const response = await this.requestJson<{ id?: string }>('publish', `${pageId}/feed`, {
      method: 'POST',
      token: pageToken,
      pageId,
      body: form,
      write: true,
      signal,
    });
    return { providerPostId: requiredId(response.id, 'publish') };
  }

  private async requestJson<T>(op: MetaOperation, path: string, options: RequestOptions = {}): Promise<T> {
    const startedAt = Date.now();
    try {
      await this.limiter.acquire(this.config.appId, options.pageId);
    } catch (error) {
      this.logger?.info({ op, pageId: options.pageId, status: 'blocked', latencyMs: Date.now() - startedAt });
      throw error;
    }

    const url = new URL(
      path.startsWith('https://') ? path : `${GRAPH_HOST}/${this.config.graphVersion}/${path}`,
    );
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers = new Headers();
    if (options.token) headers.set('authorization', `Bearer ${options.token}`);
    for (const [key, value] of Object.entries(options.headers ?? {})) headers.set(key, value);
    const timeout =
      options.timeoutMs === null
        ? { signal: options.signal, cleanup: () => undefined }
        : createTimeoutSignal(options.signal, options.timeoutMs ?? this.readTimeoutMs);
    let logged = false;
    try {
      const response = await this.fetchImpl(url, {
        method: options.method ?? 'GET',
        headers,
        body: options.body as RequestInit['body'],
        signal: timeout.signal,
        ...(options.body instanceof Readable ? { duplex: 'half' as const } : {}),
      } as RequestInit & { duplex?: 'half' });
      const usage = this.limiter.observe(this.config.appId, options.pageId, response.headers);
      this.logCall(op, options.pageId, response.status, startedAt, usage);
      logged = true;
      const data = (await safeJson(response)) as T & GraphErrorBody;
      if (!response.ok) {
        const code = data.error?.code;
        const subcode = data.error?.error_subcode;
        const kind = classifyGraphError({
          sent: Boolean(options.write && !options.staging),
          httpStatus: response.status,
          code,
          subcode,
        });
        const retryAfterMs =
          kind === 'NOT_SENT'
            ? (parseRetryAfterMs(response.headers.get('retry-after')) ?? DEFAULT_RATE_LIMIT_RETRY_MS)
            : undefined;
        if (kind === 'NOT_SENT' && retryAfterMs)
          this.limiter.penalize(this.config.appId, options.pageId, retryAfterMs);
        throw new MetaApiError(kind, graphErrorMessage(response.status, code), code, subcode, retryAfterMs, {
          operation: op,
          httpStatus: response.status,
          type: data.error?.type,
          fbtrace_id: data.error?.fbtrace_id,
          metaMessage: data.error?.message,
        });
      }
      return data as T;
    } catch (error) {
      if (error instanceof MetaApiError) throw error;
      if (!logged) this.logCall(op, options.pageId, 'network_error', startedAt);
      const kind = classifyGraphError({
        sent: Boolean(options.write && !options.staging),
        networkError: true,
      });
      throw new MetaApiError(kind, 'Meta Graph request không hoàn tất');
    } finally {
      timeout.cleanup();
    }
  }

  private logCall(
    op: MetaOperation,
    pageId: string | undefined,
    status: number | 'network_error',
    startedAt: number,
    usage?: MetaUsageSnapshot,
  ): void {
    const fields = {
      op,
      pageId,
      status,
      latencyMs: Date.now() - startedAt,
      ...(usage && (usage.app || usage.page) ? { usage } : {}),
    };
    this.logger?.info(fields);
  }
}

function parseOffset(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0)
    throw new MetaApiError('FATAL', 'Meta upload offset không hợp lệ');
  return number;
}

/** Meta rupload accepts one binary POST. Emit bounded buffers and heartbeat as fetch consumes it. */
async function* videoChunkStream(
  media: { size: number; stream(): Readable },
  storageKey: string,
  hooks?: PublishHooks,
  signal?: AbortSignal,
  onChunk?: () => void,
): AsyncGenerator<Buffer> {
  const total = Math.ceil(media.size / UPLOAD_CHUNK_BYTES);
  const source = media.stream();
  let used = 0;
  let emitted = 0;
  let bytesRead = 0;
  let chunk = Buffer.allocUnsafe(Math.min(media.size, UPLOAD_CHUNK_BYTES));
  const onAbort = () => {
    const reason = signal?.reason;
    source.destroy(reason instanceof Error ? reason : new Error('aborted'));
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for await (const value of source) {
      const input = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array);
      let position = 0;
      bytesRead += input.byteLength;
      if (bytesRead > media.size) throw new MetaApiError('NOT_SENT', 'Media stream vượt file_size');
      while (position < input.byteLength) {
        const copied = Math.min(chunk.length - used, input.byteLength - position);
        input.copy(chunk, used, position, position + copied);
        used += copied;
        position += copied;
        if (used === chunk.length) {
          await hooks?.beforeMediaUpload?.({ storageKey, index: emitted++, total });
          onChunk?.();
          yield chunk;
          used = 0;
          chunk = Buffer.allocUnsafe(
            Math.min(UPLOAD_CHUNK_BYTES, media.size - bytesRead + input.byteLength - position),
          );
        }
      }
    }
    if (bytesRead !== media.size) throw new MetaApiError('NOT_SENT', 'Media stream thiếu byte');
    if (used > 0) {
      await hooks?.beforeMediaUpload?.({ storageKey, index: emitted++, total });
      onChunk?.();
      yield chunk.subarray(0, used);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    source.destroy();
  }
}

export function createMetaAdapter(
  env: MetaAdapterEnv = process.env,
  options: MetaAdapterOptions = {},
): MetaAdapter {
  if (!env.META_APP_ID) throw new Error('META_APP_ID bắt buộc');
  if (!env.META_APP_SECRET) throw new Error('META_APP_SECRET bắt buộc');
  return new GraphMetaAdapter(
    {
      ...DEFAULT_META_CONFIG,
      graphVersion: env.META_GRAPH_VERSION ?? DEFAULT_META_CONFIG.graphVersion,
      appId: env.META_APP_ID,
      appSecret: env.META_APP_SECRET,
    },
    options,
  );
}

function mediaForm(media: LoadedMetaMedia): FormData {
  const form = new FormData();
  const bytes = new Uint8Array(media.data);
  const blob = new Blob([bytes], { type: media.contentType ?? 'application/octet-stream' });
  form.set('source', blob, media.filename ?? 'upload.bin');
  return form;
}

function createTimeoutSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

function createInactivitySignal(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; reset: () => void; cleanup: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener('abort', onAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    if (controller.signal.aborted) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  };
  reset();
  return {
    signal: controller.signal,
    reset,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function parseRetryAfterMs(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
  return undefined;
}

function graphErrorMessage(status: number, code?: number): string {
  return code === undefined ? `Meta Graph HTTP ${status}` : `Meta Graph lỗi code ${code}`;
}

function requiredId(value: string | undefined, op: MetaOperation): string {
  if (!value) throw new MetaApiError('FATAL', `Meta Graph ${op} thiếu id trong response`);
  return value;
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
